import type {
  CpeakRequest as Request,
  CpeakResponse as Response,
} from "cpeak";
import { DB } from "../../database/index.js";
import { API, ApiMessages } from "@pagser/common";
import { PAGE_STATUS } from "../../database/types.js";
import { isPositiveIntString } from "../../lib/util.js";

const MIN_VIEW_MS = 10_000;

// Track page view
const trackView = async (req: Request, res: Response<API.Analytics.TrackViewResponse>) => {
  const pageId = req.params.id;
  const userId = req.user?.id;
  const forwarded = req.headers["x-forwarded-for"];
  const rawIp = (Array.isArray(forwarded) ? forwarded[0] : forwarded) || req.socket.remoteAddress || "";
  // Store and look up the same (truncated) value, otherwise long values never match
  const ip = String(rawIp).substring(0, 100);

  if (!isPositiveIntString(pageId)) throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };

  // The cookie is set when the page is fetched ("<pageId>:<timestamp>"). A view only counts if
  // it was started for this very page at least MIN_VIEW_MS ago; no cookie means no view.
  const raw = req.signedCookies?.viewStart;
  const [cookiePageId, startedAt] = typeof raw === "string" ? raw.split(":") : [];
  const viewStartTime = Number(startedAt);
  if (cookiePageId !== String(pageId) || !Number.isFinite(viewStartTime) || Date.now() - viewStartTime < MIN_VIEW_MS) {
    const early: API.Analytics.TrackViewResponse = { message: "View too recent" };
    return res.json(early);
  }

  const page = await DB.find(`SELECT id FROM pages WHERE id = $1 AND status_id = $2`, [
    pageId,
    PAGE_STATUS.publishedId,
  ]);
  if (!page) throw { status: 404, message: ApiMessages.PAGE_NOT_FOUND };

  if (userId) {
    // Authenticated user - upsert by (user_id, page_id)
    const existing = await DB.find<any>(
      `SELECT id FROM views WHERE user_id = $1 AND page_id = $2`,
      [userId, pageId],
    );

    if (existing) {
      await DB.update(
        `views`,
        { updated_at: new Date() },
        `user_id = $2 AND page_id = $3`,
        [userId, pageId],
      );
    } else {
      await DB.insert(`views`, {
        user_id: parseInt(userId),
        page_id: parseInt(pageId),
      });
    }
  } else {
    // Anonymous user - upsert by (ip, page_id)
    const existing = await DB.find<any>(
      `SELECT id FROM views WHERE ip = $1 AND page_id = $2`,
      [ip, pageId],
    );

    if (existing) {
      await DB.update(
        `views`,
        { updated_at: new Date() },
        `ip = $2 AND page_id = $3`,
        [ip, pageId],
      );
    } else {
      await DB.insert(`views`, {
        ip,
        page_id: parseInt(pageId),
      });
    }
  }

  const body: API.Analytics.TrackViewResponse = { message: "success" };
  res.json(body);
};

const controller = {
  trackView,
};

export default controller;
