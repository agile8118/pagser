import type {
  CpeakRequest as Request,
  CpeakResponse as Response,
} from "cpeak";
import { DB } from "../../database/index.js";
import { PAGE_TYPE, PAGE_STATUS } from "../../database/types.js";
import { API, ApiMessages } from "@pagser/common";
import { isPositiveIntString } from "../../lib/util.js";

// Rate a page (like/dislike toggle)
const ratePage = async (req: Request<API.Rating.RatePageBody>, res: Response<API.Rating.RatePageResponse>) => {
  const userId = req.user.id;
  const pageId = req.params.id;
  const rate = req.body?.rate;

  if (!rate || !["like", "dislike"].includes(rate)) {
    throw { status: 400, message: "Invalid rate value" };
  }
  if (!isPositiveIntString(pageId)) throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };

  // Only published pages with ratings enabled can be rated
  const page = await DB.find<{ status_id: number; ratings_disabled: boolean }>(
    `SELECT status_id, ratings_disabled FROM pages WHERE id = $1`,
    [pageId],
  );
  if (!page || page.status_id !== PAGE_STATUS.publishedId) {
    throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };
  }
  if (page.ratings_disabled) throw { status: 403, message: ApiMessages.RATINGS_DISABLED };

  const liked = rate === "like";

  const existing = await DB.find<any>(
    `SELECT id, liked FROM ratings WHERE user_id = $1 AND page_id = $2`,
    [userId, pageId],
  );

  if (existing) {
    if (existing.liked === liked) {
      await DB.delete(`ratings`, `user_id = $1 AND page_id = $2`, [
        userId,
        pageId,
      ]);
    } else {
      await DB.update(`ratings`, { liked }, `user_id = $2 AND page_id = $3`, [
        userId,
        pageId,
      ]);
    }
  } else {
    // The unique index on (user_id, page_id) makes concurrent double-clicks harmless
    await DB.query(
      `INSERT INTO ratings (user_id, page_id, liked) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, page_id) WHERE page_id IS NOT NULL DO NOTHING`,
      [userId, pageId, liked],
    );
  }

  const likes = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM ratings WHERE page_id = $1 AND liked = true`,
    [pageId],
  );

  const dislikes = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM ratings WHERE page_id = $1 AND liked = false`,
    [pageId],
  );

  const body: API.Rating.RatePageResponse = {
    likes: parseInt(likes?.count || "0"),
    dislikes: parseInt(dislikes?.count || "0"),
  };
  res.json(body);
};

// Rate a comment (like only)
const rateComment = async (req: Request, res: Response<API.Rating.RateCommentResponse>) => {
  const userId = req.user.id;
  const commentId = req.params.id;

  if (!isPositiveIntString(commentId)) throw { status: 404, message: ApiMessages.COMMENT_NOT_FOUND };
  const comment = await DB.find(`SELECT id FROM comments WHERE id = $1`, [commentId]);
  if (!comment) throw { status: 404, message: ApiMessages.COMMENT_NOT_FOUND };

  const existing = await DB.find<any>(
    `SELECT id FROM ratings WHERE user_id = $1 AND comment_id = $2 AND liked = true`,
    [userId, commentId],
  );

  if (existing) {
    await DB.delete(`ratings`, `user_id = $1 AND comment_id = $2`, [
      userId,
      commentId,
    ]);
  } else {
    const dislike = await DB.find<any>(
      `SELECT id FROM ratings WHERE user_id = $1 AND comment_id = $2 AND liked = false`,
      [userId, commentId],
    );

    if (dislike) {
      await DB.update(
        `ratings`,
        { liked: true },
        `user_id = $2 AND comment_id = $3`,
        [userId, commentId],
      );
    } else {
      await DB.query(
        `INSERT INTO ratings (user_id, comment_id, liked) VALUES ($1, $2, true)
         ON CONFLICT (user_id, comment_id) WHERE comment_id IS NOT NULL DO NOTHING`,
        [userId, commentId],
      );
    }
  }

  const likes = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM ratings WHERE comment_id = $1 AND liked = true`,
    [commentId],
  );

  const body: API.Rating.RateCommentResponse = { likes: parseInt(likes?.count || "0") };
  res.json(body);
};

// Fetch pages liked by the current user
const fetchLikedPages = async (req: Request, res: Response<API.Rating.FetchLikedPagesResponse>) => {
  const userId = req.user.id;
  const filterBy = (req.query.filterBy || "all") as string;

  let query = `
    SELECT
      pages.id,
      pages.url,
      page_types.type,
      pages.title,
      pages.brief_description,
      pages.cropped_photo_url,
      json_build_object(
        'title', pages.title,
        'briefDes', pages.brief_description
      ) as contents,
      CASE WHEN pages.anonymously AND page_types.type = 'public' THEN '' ELSE users.username END AS username,
      ratings.created_at as date_liked
    FROM ratings
    JOIN pages ON ratings.page_id = pages.id
    JOIN users ON pages.user_id = users.id
    JOIN page_types ON pages.type_id = page_types.id
    WHERE ratings.user_id = $1 AND ratings.page_id IS NOT NULL AND ratings.liked = true
  `;

  const queryParams: any[] = [userId];

  if (filterBy === "public") {
    query += ` AND pages.type_id = $2`;
    queryParams.push(PAGE_TYPE.publicId);
  } else if (filterBy === "private") {
    query += ` AND pages.type_id = $2`;
    queryParams.push(PAGE_TYPE.privateId);
  }

  query += ` ORDER BY ratings.created_at DESC`;

  const pages = await DB.findMany<any>(query, queryParams);

  const formattedPages = (pages || []).map((page: any) => ({
    id: page.id,
    url: page.url,
    type: page.type,
    contents: page.contents,
    photo_url: page.cropped_photo_url || null,
    author: {
      username: page.username,
    },
  }));

  const body: API.Rating.FetchLikedPagesResponse = { results: formattedPages, filterBy };
  res.json(body);
};

// Remove pages from the liked-pages list (bulk unlike)
const removeLikedPages = async (req: Request<API.Rating.RemoveLikedPagesBody>, res: Response<API.Rating.RemoveLikedPagesResponse>) => {
  const userId = req.user.id;
  const { ids } = req.body!;

  if (!ids || !Array.isArray(ids) || ids.length === 0) {
    throw { status: 400, message: "Invalid ids array" };
  }

  const placeholders = ids.map((_, i) => `$${i + 1}`).join(",");
  const query = `
    DELETE FROM ratings
    WHERE user_id = $${ids.length + 1} AND page_id IN (${placeholders}) AND liked = true
  `;

  await DB.query(query, [...ids, userId]);

  const body: API.Rating.RemoveLikedPagesResponse = { message: "success" };
  res.json(body);
};

const controller = {
  ratePage,
  rateComment,
  fetchLikedPages,
  removeLikedPages,
};

export default controller;
