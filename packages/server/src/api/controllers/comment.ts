import type {
  CpeakRequest as Request,
  CpeakResponse as Response,
} from "cpeak";
import { DB } from "../../database/index.js";
import { IComment } from "../../database/types.js";
import { timeSince, isPositiveIntString } from "../../lib/util.js";
import { PAGE_STATUS } from "../../database/types.js";
import { USER_PLACEHOLDER_IMAGE, API, ApiMessages } from "@pagser/common";

const MAX_COMMENT_LENGTH = 5000;

// Returns the trimmed comment text, or throws a 400 if it's empty, too long, or not text
const cleanCommentText = (text: unknown): string => {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (trimmed.length === 0 || trimmed.length > MAX_COMMENT_LENGTH) {
    throw { status: 400, message: ApiMessages.INVALID_COMMENT };
  }
  return trimmed;
};

// Add a comment to a page
const addComment = async (req: Request<API.Comment.AddCommentBody>, res: Response<API.Comment.AddCommentResponse>) => {
  const userId = req.user.id;
  const pageId = req.params.pageId;
  const { text, inReplyTo, inReplyToCommentReply } = req.body ?? ({} as API.Comment.AddCommentBody);

  if (!isPositiveIntString(pageId)) throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };
  const cleanText = cleanCommentText(text);

  // Only published pages with comments enabled accept comments
  const page = await DB.find<{ status_id: number; comments_disabled: boolean }>(
    `SELECT status_id, comments_disabled FROM pages WHERE id = $1`,
    [pageId],
  );
  if (!page || page.status_id !== PAGE_STATUS.publishedId) {
    throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };
  }
  if (page.comments_disabled) throw { status: 403, message: ApiMessages.COMMENTS_DISABLED };

  // A reply must point at a top-level comment on this same page, and a reply-to-a-reply
  // must point at a reply inside that same thread
  if (inReplyTo) {
    if (!isPositiveIntString(inReplyTo)) throw { status: 400, message: ApiMessages.COMMENT_NOT_FOUND };
    const parent = await DB.find(
      `SELECT id FROM comments WHERE id = $1 AND page_id = $2 AND in_reply_to IS NULL`,
      [inReplyTo, pageId],
    );
    if (!parent) throw { status: 400, message: ApiMessages.COMMENT_NOT_FOUND };
  }
  if (inReplyToCommentReply) {
    if (!inReplyTo || !isPositiveIntString(inReplyToCommentReply)) {
      throw { status: 400, message: ApiMessages.COMMENT_NOT_FOUND };
    }
    const reply = await DB.find(
      `SELECT id FROM comments WHERE id = $1 AND in_reply_to = $2`,
      [inReplyToCommentReply, inReplyTo],
    );
    if (!reply) throw { status: 400, message: ApiMessages.COMMENT_NOT_FOUND };
  }

  const comment = await DB.insert<IComment>(`comments`, {
    text: cleanText,
    page_id: parseInt(pageId),
    user_id: parseInt(userId),
    in_reply_to: inReplyTo ? parseInt(inReplyTo) : undefined,
    in_reply_to_comment_reply: inReplyToCommentReply
      ? parseInt(inReplyToCommentReply)
      : undefined,
  });

  const fullComment = await DB.find<any>(
    `
    SELECT
      comments.id,
      comments.text,
      comments.user_id,
      comments.in_reply_to,
      comments.in_reply_to_comment_reply,
      comments.created_at,
      users.name,
      users.username,
      users.photo_url
    FROM comments
    JOIN users ON comments.user_id = users.id
    WHERE comments.id = $1
    `,
    [comment.id],
  );

  const parentId = fullComment.in_reply_to
    ? String(fullComment.in_reply_to)
    : null;

  const body: API.Comment.AddCommentResponse = {
    comment: {
      id: String(fullComment.id),
      text: fullComment.text,
      author: {
        id: String(fullComment.user_id),
        name: fullComment.name,
        username: fullComment.username,
        photo: fullComment.photo_url || USER_PLACEHOLDER_IMAGE,
      },
      date: timeSince(fullComment.created_at),
      likes: 0,
      status: "normal",
      replies: [],
      showReplies: false,
      highlightedReplies: [],
      viewer: "owner",
      readByPageOwner: false,
      lovedByPageOwner: false,
      inReplyTo: parentId,
    },
    inReplyTo: parentId,
  };
  res.status(201).json(body);
};

// Fetch comments for a page (with pagination)
const fetchComments = async (req: Request, res: Response<API.Comment.FetchCommentsResponse>) => {
  const pageId = req.params.pageId;
  if (!isPositiveIntString(pageId)) throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };
  // portion is 1-based; anything missing, zero, negative, or non-numeric means the first one
  const requested = parseInt((req.query.portion as string) || "1", 10);
  const portion = Number.isFinite(requested) && requested >= 1 ? Math.min(requested, 100000) : 1;
  const limit = 10;
  const offset = (portion - 1) * limit;

  const userId = req.user?.id;

  const comments = await DB.findMany<any>(
    `
    SELECT
      c.id,
      c.text,
      c.user_id,
      c.in_reply_to,
      c.in_reply_to_comment_reply,
      c.read_by_page_owner,
      c.loved_by_page_owner,
      c.created_at,
      users.name,
      users.username,
      users.photo_url,
      (SELECT COUNT(*) FROM comments WHERE in_reply_to = c.id) as reply_count,
      (SELECT COUNT(*) FROM ratings WHERE comment_id = c.id AND liked = true) as like_count
    FROM comments c
    JOIN users ON c.user_id = users.id
    WHERE c.page_id = $1 AND c.in_reply_to IS NULL
    ORDER BY c.created_at DESC
    LIMIT $2 OFFSET $3
    `,
    [pageId, limit, offset],
  );

  const totalCount = await DB.find<{ count: string }>(
    `SELECT COUNT(*) as count FROM comments WHERE page_id = $1 AND in_reply_to IS NULL`,
    [pageId],
  );

  const formattedComments = (comments || []).map((c: any): API.Comment.CommentItem => ({
    id: String(c.id),
    text: c.text,
    author: {
      id: String(c.user_id),
      name: c.name,
      username: c.username,
      photo: c.photo_url || USER_PLACEHOLDER_IMAGE,
    },
    date: timeSince(c.created_at),
    likes: parseInt(c.like_count || "0"),
    replies: parseInt(c.reply_count || "0"),
    status: "normal",
    showReplies: false,
    highlightedReplies: [],
    viewer: (userId && String(userId) === String(c.user_id) ? "owner" : "spectator") as "owner" | "spectator",
    readByPageOwner: c.read_by_page_owner,
    lovedByPageOwner: c.loved_by_page_owner,
    inReplyTo: c.in_reply_to,
  }));

  const body: API.Comment.FetchCommentsResponse = {
    comments: formattedComments,
    userId,
    length: parseInt(totalCount?.count || "0"),
  };
  res.json(body);
};

// Fetch replies to a comment
const fetchReplies = async (req: Request, res: Response<API.Comment.FetchRepliesResponse>) => {
  const commentId = req.params.id;
  const userId = req.user?.id;

  if (!isPositiveIntString(commentId)) throw { status: 404, message: ApiMessages.COMMENT_NOT_FOUND };

  const replies = await DB.findMany<any>(
    `
    SELECT
      c.id,
      c.text,
      c.user_id,
      c.in_reply_to_comment_reply,
      c.read_by_page_owner,
      c.loved_by_page_owner,
      c.created_at,
      users.name,
      users.username,
      users.photo_url,
      ru.name AS in_reply_to_user_name,
      (SELECT COUNT(*) FROM ratings WHERE comment_id = c.id AND liked = true) as like_count
    FROM comments c
    JOIN users ON c.user_id = users.id
    LEFT JOIN comments rc ON c.in_reply_to_comment_reply = rc.id
    LEFT JOIN users ru ON rc.user_id = ru.id
    WHERE c.in_reply_to = $1
    ORDER BY c.created_at ASC
    `,
    [commentId],
  );

  const formattedReplies = (replies || []).map((r: any): API.Comment.ReplyItem => ({
    id: String(r.id),
    text: r.text,
    author: {
      id: String(r.user_id),
      name: r.name,
      username: r.username,
      photo: r.photo_url || USER_PLACEHOLDER_IMAGE,
    },
    date: timeSince(r.created_at),
    likes: parseInt(r.like_count || "0"),
    status: "normal",
    viewer: (userId && String(userId) === String(r.user_id) ? "owner" : "spectator") as "owner" | "spectator",
    toName: "",
    inReplyTo: String(commentId),
    inReplyToCommentReply: r.in_reply_to_comment_reply,
    inReplyToUser: r.in_reply_to_user_name || undefined,
    readByPageOwner: r.read_by_page_owner,
    lovedByPageOwner: r.loved_by_page_owner,
  }));

  const body: API.Comment.FetchRepliesResponse = { replies: formattedReplies, commentId: String(commentId) };
  res.json(body);
};

// Update a comment
const updateComment = async (req: Request<API.Comment.UpdateCommentBody>, res: Response<API.Comment.UpdateCommentResponse>) => {
  const userId = req.user.id;
  const commentId = req.params.id;
  const text = cleanCommentText(req.body?.text);

  if (!isPositiveIntString(commentId)) throw { status: 403, message: "Unauthorized" };

  const comment = await DB.find<IComment>(
    `SELECT user_id, in_reply_to FROM comments WHERE id = $1`,
    [commentId],
  );

  if (!comment || comment.user_id !== parseInt(userId)) {
    throw { status: 403, message: "Unauthorized" };
  }

  await DB.update(
    `comments`,
    { text, edited: true },
    `id = $3`,
    [commentId],
  );

  const updatedComment = await DB.find<any>(
    `
    SELECT
      comments.id,
      comments.text,
      comments.in_reply_to
    FROM comments
    WHERE comments.id = $1
    `,
    [commentId],
  );

  const body: API.Comment.UpdateCommentResponse = {
    commentId,
    newComment: updatedComment.text,
    inReplyTo: updatedComment.in_reply_to,
  };
  res.json(body);
};

// Delete a comment
const deleteComment = async (req: Request, res: Response<API.Comment.DeleteCommentResponse>) => {
  const userId = req.user.id;
  const commentId = req.params.id;

  if (!isPositiveIntString(commentId)) throw { status: 403, message: "Unauthorized" };

  const comment = await DB.find<IComment>(
    `SELECT user_id, in_reply_to FROM comments WHERE id = $1`,
    [commentId],
  );

  if (!comment || comment.user_id !== parseInt(userId)) {
    throw { status: 403, message: "Unauthorized" };
  }

  await DB.delete(`comments`, `in_reply_to_comment_reply = $1`, [commentId]);
  await DB.delete(`comments`, `in_reply_to = $1`, [commentId]);
  await DB.delete(`comments`, `id = $1`, [commentId]);

  const body: API.Comment.DeleteCommentResponse = {
    commentId,
    parent: comment.in_reply_to ?? null,
  };
  res.json(body);
};

// Fetch comment history for the logged-in user
const commentsHistory = async (req: Request, res: Response<API.Comment.CommentsHistoryResponse>) => {
  const userId = req.user.id;

  const rows = await DB.findMany<any>(
    `
    SELECT
      c.id,
      c.text,
      c.created_at as date,
      c.in_reply_to,
      p.url,
      p.title,
      pt.type,
      CASE WHEN p.anonymously AND pt.type = 'public' THEN '' ELSE pu.username END as page_author_username,
      cu.username as current_username,
      rc.user_id as replied_user_id,
      ru.name as replied_name,
      ru.username as replied_username
    FROM comments c
    JOIN pages p ON c.page_id = p.id
    JOIN page_types pt ON p.type_id = pt.id
    JOIN users pu ON p.user_id = pu.id
    JOIN users cu ON cu.id = $1
    LEFT JOIN comments rc ON c.in_reply_to = rc.id
    LEFT JOIN users ru ON rc.user_id = ru.id
    WHERE c.user_id = $1
    ORDER BY c.created_at DESC
    `,
    [userId],
  );

  const comments = (rows || []).map((c: any) => {
    let reply: { name: string | null; username: string | null } = {
      name: null,
      username: null,
    };

    if (c.in_reply_to !== null) {
      if (String(c.replied_user_id) === String(userId)) {
        reply = { name: "yourself", username: c.current_username };
      } else {
        reply = { name: c.replied_name, username: c.replied_username };
      }
    }

    return {
      id: String(c.id),
      text: c.text,
      date: timeSince(c.date),
      reply,
      page: {
        type: c.type,
        title: c.title,
        url: c.url,
        author: { username: c.page_author_username },
      },
    };
  });

  const body: API.Comment.CommentsHistoryResponse = { comments };
  res.json(body);
};

const controller = {
  addComment,
  fetchComments,
  fetchReplies,
  updateComment,
  deleteComment,
  commentsHistory,
};

export default controller;
