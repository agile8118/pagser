import type { CpeakRequest as Request, CpeakResponse as Response } from "cpeak";
import crypto from "crypto";
import {
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} from "@aws-sdk/client-s3";
import { util, API, ApiMessages } from "@pagser/common";
import { cleanHTML, timeSince, isPositiveIntString } from "../../lib/util.js";
import {
  checkDraftContents,
  checkDraftFinalStep,
  checkPublishablePage,
  normalizeTags,
} from "../../lib/pageValidation.js";
import { DB } from "../../database/index.js";
import {
  IPage,
  IPageType,
  IPageStatus,
  PAGE_STATUS,
  PAGE_TYPE,
  IAttachFile,
  ITag,
} from "../../database/types.js";
import {
  storageClient as s3Client,
  storageBucket,
} from "../services/storage.js";

// What non-owners see as the author of a page published anonymously
const ANONYMOUS_AUTHOR: API.Pages.PageAuthor = {
  id: "",
  name: "Anonymous",
  username: "",
  biography: "",
  photoUrl: null,
  subscribersCount: 0,
};

// Starts the "time on page" clock used by POST /api/views/:id. The page id is part of the
// value so a cookie from one page can't be used to count a view on another.
const setViewStartCookie = (res: Response<any>, pageId: number | string) => {
  res.cookie("viewStart", `${pageId}:${Date.now()}`, {
    signed: true,
    httpOnly: true,
    maxAge: 5 * 60 * 1000,
  });
};

// Create a new draft page
const newDraftPage = async (req: Request<API.Pages.NewDraftPageBody>, res: Response<API.Pages.NewDraftPageResponse>) => {
  const page = req.body?.page;
  const STATUS = "draft";

  if (!page || (page.type !== "public" && page.type !== "private")) {
    throw { status: 400, message: ApiMessages.INVALID_PAGE_TYPE };
  }

  // grab the page type id from the database
  const pageType = await DB.find<IPageType>(
    "SELECT id, type FROM page_types WHERE type = $1",
    [page.type],
  );

  // grab the page status id from the database
  const pageStatus = await DB.find<IPageStatus>(
    "SELECT id, status FROM page_statuses WHERE status = $1",
    [STATUS],
  );

  if (!pageType) throw { status: 400, message: "Invalid page type." };
  if (!pageStatus) throw { status: 500, message: "Page status not found." };

  // create a page as a draft page
  const newPage = await DB.insert<IPage>("pages", {
    type_id: pageType.id,
    status_id: pageStatus.id, // would be draft
    // @ts-ignore
    user_id: parseInt(req.user.id),
  });

  const body: API.Pages.NewDraftPageResponse = {
    id: newPage.id,
    message: "created",
  };
  res.status(201).json(body);
};

// Get the info of a draft page
const fetchDraftPageData = async (req: Request, res: Response<API.Pages.FetchDraftInitialStepResponse | API.Pages.FetchDraftPageContentsResponse | API.Pages.FetchDraftPageThumbnailResponse | API.Pages.FetchDraftFinalStepResponse>) => {
  const pageId = req.params.id;
  const stage = req.params.stage;

  // Grabbing page type
  if (stage === "initial-step") {
    const page = await DB.find<IPageType>(
      `SELECT pages.id as id, page_types.type as type FROM pages
        JOIN page_types ON pages.type_id = page_types.id
        WHERE pages.id = $1`,
      [pageId],
    );

    if (!page) throw { status: 404, message: "Page not found" };

    const r: API.Pages.FetchDraftInitialStepResponse = { type: page.type };
    res.json(r);
    return;
  }

  // Grabbing page contents
  if (stage === "page-contents") {
    const page = await DB.find<any>(
      `SELECT pages.id, page_types.type as type, title, brief_description, targets, body
        FROM pages
        JOIN page_types ON pages.type_id = page_types.id WHERE pages.id = $1`,
      [pageId],
    );

    if (!page) throw { status: 404, message: "Page not found" };

    const r: API.Pages.FetchDraftPageContentsResponse = { page };
    res.json(r);
    return;
  }

  // Grabbing page thumbnail photo
  if (stage === "page-thumbnail") {
    const page = await DB.find<any>(
      "SELECT id, cropped_photo_key, cropped_photo_url, photo_key, photo_url FROM pages WHERE id = $1",
      [pageId],
    );

    if (!page) throw { status: 404, message: "Page not found" };

    const r: API.Pages.FetchDraftPageThumbnailResponse = { page };
    res.json(r);
    return;
  }

  // Grabbing configurations and url if applicable
  if (stage === "final-step") {
    const page = await DB.find<any>(
      `SELECT pages.id,
              page_types.type as type,
              anonymously,
              comments_disabled,
              ratings_disabled,
              links_disabled,
              url,
              user_id,
              users.username as user_username
              FROM pages
              JOIN page_types ON pages.type_id = page_types.id
              JOIN users ON pages.user_id = users.id
              WHERE pages.id = $1`,
      [pageId],
    );

    const urls = await DB.findMany<IPage>(
      `SELECT url from pages WHERE user_id = $1 AND status_id = $2 AND type_id = $3`,
      [page.user_id, PAGE_STATUS.publishedId, PAGE_TYPE.privateId],
    );

    const tags = await DB.findMany<ITag>(
      `SELECT id, name from tags WHERE page_id = $1`,
      [pageId],
    );

    const r: API.Pages.FetchDraftFinalStepResponse = { page, urls, tags };
    res.json(r);
  }
};

// Update a draft page. The wizard autosaves half-written drafts, so only database-safety
// limits are enforced here; the full rules are applied when the page is published.
const updateDraftPageData = async (req: Request<API.Pages.UpdateDraftPageBody>, res: Response<API.Pages.UpdateDraftPageResponse>) => {
  const pageId = req.params.id;
  const stage = req.params.stage;

  const current = await DB.find<{ id: number; status_id: number; type: "public" | "private" }>(
    `SELECT pages.id, pages.status_id, page_types.type
       FROM pages JOIN page_types ON pages.type_id = page_types.id
      WHERE pages.id = $1`,
    [pageId],
  );
  if (!current) throw { status: 404, message: "Page not found." };
  if (current.status_id !== PAGE_STATUS.draftId) {
    throw { status: 400, message: ApiMessages.PAGE_ALREADY_PUBLISHED };
  }

  const ok = (): void => {
    const r: API.Pages.UpdateDraftPageResponse = { id: String(pageId), message: "updated" };
    res.status(200).json(r);
  };

  // The body depends on the stage (isStage has already checked it)
  switch (stage) {
    case "initial-step": {
      const { page } = req.body as API.Pages.UpdateDraftInitialStepBody;

      const pageType = await DB.find<IPageType>(
        "SELECT id, type FROM page_types WHERE type = $1",
        [page.type],
      );
      if (!pageType) throw { status: 400, message: "Invalid page type." };

      if (pageType.type !== current.type) {
        // A URL chosen for the other page type doesn't carry over (and could collide)
        await DB.update<IPage>("pages", { type_id: pageType.id, url: null as any }, "id = $3", [
          pageId,
        ]);
      }
      return ok();
    }
    case "page-contents": {
      const contents = (req.body as API.Pages.UpdateDraftPageContentsBody)?.page?.contents;
      const err = checkDraftContents(contents);
      if (err) throw { status: 400, message: err };

      await DB.update(
        "pages",
        {
          title: contents.title ?? null,
          brief_description: contents.briefDes ?? null,
          body: cleanHTML(contents.body ?? ""),
          targets: contents.targets || "",
        },
        "id = $5",
        [pageId],
      );
      return ok();
    }
    case "final-step": {
      const { page } = req.body as API.Pages.UpdateDraftFinalStepBody;
      const err = checkDraftFinalStep({ ...page, type: current.type });
      if (err) throw { status: 400, message: err };

      // tags are for public pages only; the stored page type is authoritative
      if (current.type === "public") {
        await DB.delete("tags", "page_id = $1", [pageId]);

        const tags = normalizeTags((page as API.Pages.UpdateDraftFinalStepPublicBody["page"]).tags);
        if (tags.length) {
          await DB.query(
            "INSERT INTO tags(page_id, name) VALUES ($1, unnest($2::text[]))",
            [pageId, tags],
          );
        }
      }

      const updateFields: Partial<IPage> = {
        anonymously: page.anonymously ?? false,
        comments_disabled: page.comments_disabled ?? false,
        ratings_disabled: page.ratings_disabled ?? false,
        // links_disabled is for public pages only; private pages keep it NULL
        links_disabled:
          current.type === "public"
            ? ((page as API.Pages.UpdateDraftFinalStepPublicBody["page"]).links_disabled ?? false)
            : undefined,
      };
      const draftUrl = (page as API.Pages.UpdateDraftFinalStepPrivateBody["page"]).url;
      if (current.type === "private" && draftUrl !== undefined) {
        updateFields.url = draftUrl;
      }

      const paramCount = Object.keys(updateFields).length + 1;
      await DB.update<IPage>("pages", updateFields, `id = $${paramCount}`, [
        pageId,
      ]);
      return ok();
    }
    default:
      throw { status: 404, message: "draft page not found" };
  }
};

// Remove page photo from a published or draft page
const removePagePhoto = async (req: Request, res: Response<API.Pages.RemovePagePhotoResponse>) => {
  const pageId = req.params.id;

  const page = await DB.find<IPage>(
    "SELECT photo_key, cropped_photo_key FROM pages WHERE id = $1",
    [pageId],
  );

  if (!page) throw { status: 404, message: "page was not found" };

  // Remove photos from S3
  await Promise.all([
    page.photo_key
      ? s3Client
          .send(
            new DeleteObjectCommand({
              Bucket: storageBucket,
              Key: page.photo_key,
            }),
          )
          .catch(() => {})
      : Promise.resolve(),
    page.cropped_photo_key
      ? s3Client
          .send(
            new DeleteObjectCommand({
              Bucket: storageBucket,
              Key: page.cropped_photo_key,
            }),
          )
          .catch(() => {})
      : Promise.resolve(),
  ]);

  // Remove photo urls from database
  await DB.update<IPage>(
    "pages",
    {
      photo_key: "",
      photo_url: "",
      cropped_photo_url: "",
      cropped_photo_key: "",
    },
    "id = $5",
    [pageId],
  );

  const body: API.Pages.RemovePagePhotoResponse = { message: "photo removed" };
  res.json(body);
};

// Get a list of attach file for a page
const getAttachFiles = async (req: Request, res: Response<API.Pages.GetAttachFilesResponse>) => {
  const pageId = req.params.id;

  const attachFiles = await DB.findMany<IAttachFile>(
    `SELECT id, key as key, name, url FROM attach_files WHERE page_id = $1`,
    [pageId],
  );

  const body: API.Pages.GetAttachFilesResponse = { attachFiles };
  res.json(body);
};

// Download only one attach file for a page.
// Owners can always download. Everyone else needs the page to be published, and for a
// private page they must also present its URL (?u=), the same secret needed to view it.
const getAttachFile = async (req: Request, res: Response) => {
  const pageId = req.params.id;
  const fileName = req.params.name;
  const userId = req.user?.id;

  if (!isPositiveIntString(pageId)) throw { status: 404, message: ApiMessages.FILE_NOT_FOUND };

  const page = await DB.find<{ user_id: number; status_id: number; type_id: number; url: string | null }>(
    "SELECT user_id, status_id, type_id, url FROM pages WHERE id = $1",
    [pageId],
  );
  const isOwner = !!page && !!userId && String(page.user_id) === String(userId);
  const canRead =
    !!page &&
    (isOwner ||
      (page.status_id === PAGE_STATUS.publishedId &&
        (page.type_id === PAGE_TYPE.publicId || (!!page.url && req.query.u === page.url))));
  if (!canRead) throw { status: 404, message: ApiMessages.FILE_NOT_FOUND };

  const file = await DB.find<IAttachFile>(
    "SELECT key, name FROM attach_files WHERE page_id = $1 AND name = $2",
    [pageId, fileName],
  );
  if (!file) throw { status: 404, message: ApiMessages.FILE_NOT_FOUND };

  let response;
  try {
    response = await s3Client.send(
      new GetObjectCommand({
        Bucket: storageBucket,
        Key: file.key,
      }),
    );
  } catch (e: any) {
    if (e?.name === "NoSuchKey" || e?.$metadata?.httpStatusCode === 404) {
      throw { status: 404, message: ApiMessages.FILE_NOT_FOUND };
    }
    throw e;
  }

  res.attachment(file.name);
  (response.Body as any).pipe(res);
};

// Delete only one attach file from a page (ownership of :id is checked by the route)
const deleteAttachFile = async (req: Request, res: Response<API.Pages.DeleteAttachFileResponse>) => {
  const pageId = req.params.id;
  const fileId = req.params.fileId;

  if (!isPositiveIntString(fileId)) throw { status: 400, message: ApiMessages.INVALID_ID };

  // Scope the delete to this page so an owner can't remove another page's files
  const result = await DB.delete<IAttachFile>(
    "attach_files",
    "id = $1 AND page_id = $2",
    [fileId, pageId],
  );

  if (!result) throw { status: 404, message: "Attach file not found." };

  await s3Client
    .send(
      new DeleteObjectCommand({
        Bucket: storageBucket,
        Key: result.key,
      }),
    )
    .catch(() => {});

  const body: API.Pages.DeleteAttachFileResponse = { message: "file deleted" };
  res.json(body);
};

// Publish a draft page
const publish = async (req: Request, res: Response<API.Pages.PublishPageResponse>) => {
  const pageId = req.params.id;
  let resObj;

  const draftPage = await DB.find<any>(
    `SELECT pages.id,
      page_types.type as type,
      status_id,
      user_id,
      url,
      title,
      brief_description,
      targets,
      body,
      users.username as author_username
      FROM pages
      JOIN users ON users.id = pages.user_id
      JOIN page_types ON pages.type_id = page_types.id
      WHERE pages.id = $1`,
    [pageId],
  );

  if (!draftPage) throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };

  // Publishing twice would regenerate the public URL and break existing links
  if (draftPage.status_id !== PAGE_STATUS.draftId) {
    throw { status: 400, message: ApiMessages.PAGE_ALREADY_PUBLISHED };
  }

  const tags =
    draftPage.type === PAGE_TYPE.public
      ? (await DB.findMany<{ name: string }>("SELECT name FROM tags WHERE page_id = $1", [pageId])).map((t) => t.name)
      : [];
  const usedUrls =
    draftPage.type === PAGE_TYPE.private
      ? (
          await DB.findMany<{ url: string }>(
            `SELECT url FROM pages WHERE user_id = $1 AND status_id = $2 AND type_id = $3 AND id != $4 AND url IS NOT NULL`,
            [draftPage.user_id, PAGE_STATUS.publishedId, PAGE_TYPE.privateId, pageId],
          )
        ).map((p) => p.url)
      : [];

  const validationError = checkPublishablePage(
    draftPage.type,
    {
      title: draftPage.title,
      briefDes: draftPage.brief_description,
      targets: draftPage.targets,
      body: draftPage.body,
      url: draftPage.url,
    },
    { tags, usedUrls },
  );
  if (validationError) throw { status: 400, message: validationError };

  // If the page is private
  if (draftPage.type === PAGE_TYPE.private) {
    try {
      await DB.update<IPage>(
        "pages",
        { status_id: PAGE_STATUS.publishedId },
        "id = $2",
        [pageId],
      );
    } catch (e: any) {
      // unique_violation: the author published another page with this URL in the meantime
      if (e?.code === "23505") throw { status: 400, message: ApiMessages.INVALID_PAGE_URL };
      throw e;
    }

    await DB.delete<ITag>("tags", "page_id = $1", [pageId]);

    resObj = { url: draftPage.url, username: draftPage.author_username };
  }

  // If the page is public
  if (draftPage.type === PAGE_TYPE.public) {
    const baseUrl = util.convertToUrl(draftPage.title);

    for (let attempt = 0; attempt < 10 && !resObj; attempt++) {
      const newUrl =
        attempt === 0 ? baseUrl : `${baseUrl}_${crypto.randomBytes(3).toString("hex")}`;
      const existingPage = await DB.find<IPage>(
        "SELECT id FROM pages WHERE url = $1 AND type_id = $2",
        [newUrl, PAGE_TYPE.publicId],
      );
      if (existingPage) continue;

      try {
        await DB.update<IPage>(
          "pages",
          { url: newUrl, status_id: PAGE_STATUS.publishedId },
          "id = $3",
          [pageId],
        );
        resObj = { url: newUrl, username: draftPage.author_username };
      } catch (e: any) {
        // another page grabbed this URL between the check and the update; try another one
        if (e?.code !== "23505") throw e;
      }
    }
  }

  if (!resObj) {
    throw draftPage.type === PAGE_TYPE.public
      ? { status: 409, message: "Could not generate a unique URL for this page. Please try again." }
      : { status: 400, message: ApiMessages.INVALID_PAGE_TYPE };
  }
  const body: API.Pages.PublishPageResponse = resObj;
  res.status(200).json(body);
};

// Fetch public page data (for public page viewing)
const fetchPublicPageData = async (req: Request, res: Response<API.Pages.FetchPublicPageResponse>) => {
  const url = req.params.url;
  const userId = req.user?.id;

  const page = await DB.find<any>(
    `
    SELECT
      pages.id,
      pages.title,
      pages.brief_description,
      pages.targets,
      pages.body,
      pages.url,
      COALESCE(pages.photo_url, pages.cropped_photo_url) as page_photo_url,
      pages.anonymously,
      pages.comments_disabled,
      pages.ratings_disabled,
      pages.links_disabled,
      pages.created_at,
      pages.user_id,
      users.id as author_id,
      users.username,
      users.name,
      users.biography,
      users.photo_url
    FROM pages
    JOIN users ON pages.user_id = users.id
    WHERE pages.url = $1 AND pages.type_id = $2 AND pages.status_id = $3
    `,
    [url, PAGE_TYPE.publicId, PAGE_STATUS.publishedId],
  );

  if (!page) throw { status: 404, message: "Page not found" };
  setViewStartCookie(res, page.id);

  // Get subscription count
  const subCount = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM subscriptions WHERE author_id = $1`,
    [page.user_id],
  );

  const likes = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM ratings WHERE page_id = $1 AND liked = true`,
    [page.id],
  );

  const dislikes = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM ratings WHERE page_id = $1 AND liked = false`,
    [page.id],
  );

  const attachFiles = await DB.findMany<any>(
    `SELECT id, name, url FROM attach_files WHERE page_id = $1`,
    [page.id],
  );

  let viewer: any = { status: "spectator", id: userId };

  if (userId) {
    viewer = { status: "authenticated", id: userId };

    if (page.user_id === parseInt(userId)) {
      viewer = { status: "owner", id: userId };
    } else {
      const readLater = await DB.find<any>(
        `SELECT id FROM read_later WHERE user_id = $1 AND page_id = $2`,
        [userId, page.id],
      );
      if (readLater) viewer.readLater = true;

      if (!page.anonymously) {
        const subscribed = await DB.find<any>(
          `SELECT id FROM subscriptions WHERE subscriber_id = $1 AND author_id = $2`,
          [userId, page.user_id],
        );
        if (subscribed) viewer.subscribed = true;
      }
    }

    const existing = await DB.find<any>(
      `SELECT id FROM history WHERE user_id = $1 AND page_id = $2`,
      [userId, page.id],
    );

    if (existing) {
      await DB.update(
        `history`,
        { updated_at: new Date() },
        `user_id = $2 AND page_id = $3`,
        [userId, page.id],
      );
    } else {
      await DB.insert(`history`, {
        user_id: parseInt(userId),
        page_id: page.id,
      });
    }
  }

  const hideAuthor = !!page.anonymously && viewer.status !== "owner";
  const body: API.Pages.FetchPublicPageResponse = {
    page: {
      id: page.id,
      contents: {
        title: page.title,
        briefDescription: page.brief_description,
        targets: page.targets,
        body: page.body,
      },
      photoUrl: page.page_photo_url || null,
      anonymously: page.anonymously,
      comments_disabled: page.comments_disabled,
      ratings_disabled: page.ratings_disabled,
      links_disabled: page.links_disabled,
      date: timeSince(page.created_at),
      likes: parseInt(likes?.count || "0"),
      dislikes: parseInt(dislikes?.count || "0"),
      attachFiles,
      author: hideAuthor
        ? ANONYMOUS_AUTHOR
        : {
            id: String(page.author_id), // comment authors are strings too (see comment.ts)
            photoUrl: page.photo_url || null,
            name: page.name,
            username: page.username,
            biography: page.biography,
            subscribersCount: parseInt(subCount?.count || "0"),
          },
    },
    viewer,
  };
  res.json(body);
};

// Fetch private page data (for private page viewing)
const fetchPrivatePageData = async (req: Request, res: Response<API.Pages.FetchPrivatePageResponse>) => {
  const username = req.params.username;
  const url = req.params.url;
  const userId = req.user?.id;

  const author = await DB.find<{ id: number }>(
    `SELECT id FROM users WHERE LOWER(username) = LOWER($1)`,
    [username],
  );

  if (!author) throw { status: 404, message: "User not found" };

  const page = await DB.find<any>(
    `
    SELECT
      pages.id,
      pages.title,
      pages.brief_description,
      pages.targets,
      pages.body,
      pages.url,
      COALESCE(pages.photo_url, pages.cropped_photo_url) as page_photo_url,
      pages.anonymously,
      pages.comments_disabled,
      pages.ratings_disabled,
      pages.links_disabled,
      pages.created_at,
      pages.user_id,
      users.id as author_id,
      users.username,
      users.name,
      users.biography,
      users.photo_url
    FROM pages
    JOIN users ON pages.user_id = users.id
    WHERE pages.url = $1 AND pages.user_id = $2 AND pages.type_id = $3 AND pages.status_id = $4
    `,
    [url, author.id, PAGE_TYPE.privateId, PAGE_STATUS.publishedId],
  );

  if (!page) throw { status: 404, message: "Page not found" };
  setViewStartCookie(res, page.id);

  const subCount = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM subscriptions WHERE author_id = $1`,
    [page.user_id],
  );

  const likes = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM ratings WHERE page_id = $1 AND liked = true`,
    [page.id],
  );

  const dislikes = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM ratings WHERE page_id = $1 AND liked = false`,
    [page.id],
  );

  const attachFiles = await DB.findMany<any>(
    `SELECT id, name, url FROM attach_files WHERE page_id = $1`,
    [page.id],
  );

  const isOwner = userId && page.user_id === parseInt(userId);
  let viewer: API.Pages.Viewer = isOwner
    ? { status: "owner", id: userId }
    : userId
      ? { status: "authenticated", id: userId }
      : { status: "spectator", id: undefined };

  if (userId && !isOwner) {
    const readLater = await DB.find<any>(
      `SELECT id FROM read_later WHERE user_id = $1 AND page_id = $2`,
      [userId, page.id],
    );
    if (readLater) (viewer as any).readLater = true;

    if (!page.anonymously) {
      const subscribed = await DB.find<any>(
        `SELECT id FROM subscriptions WHERE subscriber_id = $1 AND author_id = $2`,
        [userId, page.user_id],
      );
      if (subscribed) (viewer as any).subscribed = true;
    }
  }

  if (userId) {
    const existing = await DB.find<any>(
      `SELECT id FROM history WHERE user_id = $1 AND page_id = $2`,
      [userId, page.id],
    );

    if (existing) {
      await DB.update(
        `history`,
        { updated_at: new Date() },
        `user_id = $2 AND page_id = $3`,
        [userId, page.id],
      );
    } else {
      await DB.insert(`history`, {
        user_id: parseInt(userId),
        page_id: page.id,
      });
    }
  }

  const hideAuthor = !!page.anonymously && viewer.status !== "owner";
  const body: API.Pages.FetchPrivatePageResponse = {
    page: {
      id: page.id,
      contents: {
        title: page.title,
        briefDescription: page.brief_description,
        targets: page.targets,
        body: page.body,
      },
      photoUrl: page.page_photo_url || null,
      anonymously: page.anonymously,
      comments_disabled: page.comments_disabled,
      ratings_disabled: page.ratings_disabled,
      links_disabled: page.links_disabled,
      date: timeSince(page.created_at),
      likes: parseInt(likes?.count || "0"),
      dislikes: parseInt(dislikes?.count || "0"),
      attachFiles,
      author: hideAuthor
        ? ANONYMOUS_AUTHOR
        : {
            id: String(page.author_id), // comment authors are strings too (see comment.ts)
            photoUrl: page.photo_url || null,
            biography: page.biography,
            username: page.username,
            name: page.name,
            subscribersCount: parseInt(subCount?.count || "0"),
          },
    },
    viewer,
  };
  res.json(body);
};

// Fetch page data for editing
const fetchEditPageData = async (req: Request, res: Response<API.Pages.FetchEditPageResponse>) => {
  const userId = req.user.id;
  let page: any;

  if (req.params.username && req.params.url) {
    const username = req.params.username;
    const urlSlug = req.params.url;

    if (username === "public-pages") {
      page = await DB.find<any>(
        `SELECT pages.*, page_types.type
         FROM pages
         JOIN page_types ON pages.type_id = page_types.id
         WHERE pages.url = $1 AND pages.type_id = $2 AND pages.user_id = $3 AND pages.status_id = $4`,
        [urlSlug, PAGE_TYPE.publicId, userId, PAGE_STATUS.publishedId],
      );
    } else {
      const author = await DB.find<{ id: number }>(
        `SELECT id FROM users WHERE LOWER(username) = LOWER($1)`,
        [username],
      );

      if (!author) throw { status: 404, message: "User not found" };
      if (author.id !== parseInt(userId))
        throw { status: 403, message: "Unauthorized" };

      page = await DB.find<any>(
        `SELECT pages.*, page_types.type
         FROM pages
         JOIN page_types ON pages.type_id = page_types.id
         WHERE pages.url = $1 AND pages.user_id = $2 AND pages.type_id = $3 AND pages.status_id = $4`,
        [urlSlug, userId, PAGE_TYPE.privateId, PAGE_STATUS.publishedId],
      );
    }
  } else {
    const pageId = req.params.id || req.query.id;
    page = await DB.find<any>(
      `SELECT pages.*, page_types.type
       FROM pages
       JOIN page_types ON pages.type_id = page_types.id
       WHERE pages.id = $1 AND pages.user_id = $2 AND pages.status_id = $3`,
      [pageId, userId, PAGE_STATUS.publishedId],
    );
  }

  if (!page) throw { status: 404, message: "Page not found" };

  if (page.user_id !== parseInt(userId)) {
    throw { status: 403, message: "Unauthorized" };
  }

  let tags: string[] = [];
  if (page.type === "public") {
    const tagResults = await DB.findMany<any>(
      `SELECT name FROM tags WHERE page_id = $1`,
      [page.id],
    );
    tags = tagResults.map((t: any) => t.name);
  }

  let usedUrls: string[] = [];
  if (page.type === "private") {
    const urlResults = await DB.findMany<any>(
      `SELECT url FROM pages WHERE user_id = $1 AND status_id = $2 AND type_id = $3 AND id != $4`,
      [userId, PAGE_STATUS.publishedId, PAGE_TYPE.privateId, page.id],
    );
    usedUrls = urlResults.map((p: any) => p.url).filter(Boolean);
  }

  const body: API.Pages.FetchEditPageResponse = {
    page: { ...page, tags },
    usedUrls,
  };
  res.json(body);
};

// Update published page
const updatePage = async (req: Request<API.Pages.UpdatePageBody>, res: Response<API.Pages.UpdatePageResponse>) => {
  const pageId = req.params.id;
  const userId = req.user.id;
  const pageData = req.body?.page;

  if (!isPositiveIntString(pageId)) throw { status: 400, message: ApiMessages.INVALID_ID };
  if (!pageData || typeof pageData !== "object") {
    throw { status: 400, message: ApiMessages.INVALID_PAGE_CONTENTS };
  }

  const page = await DB.find<any>(
    `SELECT pages.user_id, pages.status_id, page_types.type, pages.url as current_url
     FROM pages
     JOIN page_types ON pages.type_id = page_types.id
     WHERE pages.id = $1`,
    [pageId],
  );

  if (!page || String(page.user_id) !== String(userId)) {
    throw { status: 403, message: "Unauthorized" };
  }
  // Drafts are edited through the new-page wizard
  if (page.status_id !== PAGE_STATUS.publishedId) {
    throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };
  }

  const strings = [pageData.title, pageData.briefDes, pageData.body, pageData.targets, pageData.url];
  if (strings.some((v) => v !== undefined && v !== null && typeof v !== "string")) {
    throw { status: 400, message: ApiMessages.INVALID_PAGE_CONTENTS };
  }

  const tags =
    page.type === "public"
      ? pageData.tags !== undefined
        ? normalizeTags(pageData.tags)
        : (await DB.findMany<{ name: string }>("SELECT name FROM tags WHERE page_id = $1", [pageId])).map((t) => t.name)
      : [];
  const newUrl = page.type === "private" ? (pageData.url ?? page.current_url) : page.current_url;
  const usedUrls =
    page.type === "private"
      ? (
          await DB.findMany<{ url: string }>(
            `SELECT url FROM pages WHERE user_id = $1 AND status_id = $2 AND type_id = $3 AND id != $4 AND url IS NOT NULL`,
            [userId, PAGE_STATUS.publishedId, PAGE_TYPE.privateId, pageId],
          )
        ).map((p) => p.url)
      : [];

  const body = cleanHTML(pageData.body ?? "");
  const validationError = checkPublishablePage(
    page.type,
    {
      title: pageData.title,
      briefDes: pageData.briefDes,
      targets: pageData.targets ?? "",
      body,
      url: newUrl,
    },
    { tags, usedUrls },
  );
  if (validationError) throw { status: 400, message: validationError };

  const updateData: Record<string, any> = {
    title: pageData.title,
    brief_description: pageData.briefDes,
    body,
    targets: pageData.targets || "",
    anonymously: pageData.anonymously ?? false,
    comments_disabled: pageData.comments_disabled ?? false,
    ratings_disabled: pageData.ratings_disabled ?? false,
    // links_disabled only applies to public pages; private pages keep it NULL
    links_disabled: page.type === "public" ? (pageData.links_disabled ?? false) : null,
  };
  if (page.type === "private") updateData.url = newUrl;

  const fieldCount = Object.keys(updateData).length;
  try {
    await DB.update("pages", updateData, `id = $${fieldCount + 1}`, [pageId]);
  } catch (e: any) {
    if (e?.code === "23505") throw { status: 400, message: ApiMessages.INVALID_PAGE_URL };
    throw e;
  }

  if (page.type === "public" && pageData.tags !== undefined) {
    await DB.delete("tags", `page_id = $1`, [pageId]);
    if (tags.length) {
      await DB.query(
        "INSERT INTO tags(page_id, name) VALUES ($1, unnest($2::text[]))",
        [pageId, tags],
      );
    }
  }

  const user = await DB.find<any>(`SELECT username FROM users WHERE id = $1`, [
    userId,
  ]);

  const responseBody: API.Pages.UpdatePageResponse = {
    url: page.type === "private" ? newUrl : page.current_url,
    type: page.type,
    username: user?.username,
  };
  res.json(responseBody);
};

// Delete a published page
const deletePage = async (req: Request, res: Response<API.Pages.DeletePageResponse>) => {
  const pageId = req.params.id;
  const userId = req.user.id;

  const page = await DB.find<IPage>(
    `SELECT user_id, photo_key, cropped_photo_key FROM pages WHERE id = $1`,
    [pageId],
  );

  if (!page || page.user_id !== parseInt(userId)) {
    throw { status: 403, message: "Unauthorized" };
  }

  const attachFiles = await DB.findMany<IAttachFile>(
    `SELECT key FROM attach_files WHERE page_id = $1`,
    [pageId],
  );

  const listed = await s3Client
    .send(
      new ListObjectsV2Command({
        Bucket: storageBucket,
        Prefix: `images/body/${pageId}/`,
      }),
    )
    .catch(() => null);

  await Promise.all([
    page.photo_key
      ? s3Client
          .send(
            new DeleteObjectCommand({
              Bucket: storageBucket,
              Key: page.photo_key,
            }),
          )
          .catch(() => {})
      : Promise.resolve(),
    page.cropped_photo_key
      ? s3Client
          .send(
            new DeleteObjectCommand({
              Bucket: storageBucket,
              Key: page.cropped_photo_key,
            }),
          )
          .catch(() => {})
      : Promise.resolve(),
    listed?.Contents?.length
      ? s3Client
          .send(
            new DeleteObjectsCommand({
              Bucket: storageBucket,
              Delete: {
                Objects: listed.Contents.map((obj) => ({ Key: obj.Key! })),
              },
            }),
          )
          .catch(() => {})
      : Promise.resolve(),
    attachFiles.length
      ? s3Client
          .send(
            new DeleteObjectsCommand({
              Bucket: storageBucket,
              Delete: {
                Objects: attachFiles.map((f) => ({ Key: f.key })),
              },
            }),
          )
          .catch(() => {})
      : Promise.resolve(),
  ]);

  await DB.delete(`attach_files`, `page_id = $1`, [pageId]);
  await DB.delete(`tags`, `page_id = $1`, [pageId]);
  await DB.delete(`pages`, `id = $1`, [pageId]);

  const body: API.Pages.DeletePageResponse = { message: "success" };
  res.json(body);
};

const controller = {
  newDraftPage,
  fetchDraftPageData,
  updateDraftPageData,
  removePagePhoto,
  getAttachFile,
  getAttachFiles,
  deleteAttachFile,
  publish,
  fetchPublicPageData,
  fetchPrivatePageData,
  fetchEditPageData,
  updatePage,
  deletePage,
};

export default controller;
