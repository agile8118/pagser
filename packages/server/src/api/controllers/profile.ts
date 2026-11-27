import type {
  CpeakRequest as Request,
  CpeakResponse as Response,
} from "cpeak";
import { DB } from "../../database/index.js";
import { IUser } from "../../database/types.js";
import { API, ApiMessages, validate } from "@pagser/common";
import { safeHttpUrl } from "../../lib/util.js";

const bad = (message: string) => ({ status: 400, message });

// "example.com" -> "https://example.com"; rejects other schemes such as javascript:
const normalizeWebsite = (value: unknown): string => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > 100) throw bad("Please enter a valid website address.");
  const trimmed = value.trim();
  if (!trimmed) return "";
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  // Validate with the URL parser but store what the user typed (href would add a trailing "/")
  if (!safeHttpUrl(candidate) || /[\s"'<>]/.test(candidate)) {
    throw bad("Please enter a valid website address starting with http:// or https://.");
  }
  return candidate;
};

// Social profile handles are appended to the site's base URL, so keep them to path-safe characters
const normalizeHandle = (value: unknown, site: string): string => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > 100) throw bad(`Please enter a valid ${site} profile.`);
  const trimmed = value.trim().replace(/^\/+/, "");
  if (trimmed && (!/^[A-Za-z0-9_.@\-\/]+$/.test(trimmed) || trimmed.includes(".."))) {
    throw bad(`Please enter a valid ${site} profile (letters, numbers, and . _ - @ / only).`);
  }
  return trimmed;
};

const optionalText = (value: unknown, max: number, label: string): string => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.length > max) {
    throw bad(`${label} must be ${max} characters or less.`);
  }
  return value;
};

// Fetch user's profile data
const fetchUserData = async (req: Request, res: Response<API.Profile.GetProfileResponse>) => {
  const userId = req.user.id;

  const user = await DB.find<IUser>(
    `SELECT id, name, username, email, biography, headline,
            links_website, links_facebook, links_youtube, links_twitter, links_linkedin,
            photo_key, photo_url, verified, created_at
     FROM users WHERE id = $1`,
    [userId],
  );

  if (!user) throw { status: 404, message: "User not found" };

  const body: API.Profile.GetProfileResponse = {
    user: {
      ...user,
      links: {
        website: user.links_website || "",
        facebook: user.links_facebook || "",
        youtube: user.links_youtube || "",
        twitter: user.links_twitter || "",
        linkedin: user.links_linkedin || "",
      },
    },
  };
  res.json(body);
};

// Update user's profile data
const updateUserData = async (req: Request<API.Profile.UpdateProfileBody>, res: Response<API.Profile.UpdateProfileResponse>) => {
  const userId = req.user.id;
  const { name, headline, biography, links } = req.body ?? ({} as API.Profile.UpdateProfileBody);

  // Same name rules as at signup
  if (typeof name !== "string" || !validate.isAlpha(name) || !validate.len(name, 3, 30)) {
    throw bad(ApiMessages.INVALID_NAME);
  }
  if (links !== undefined && links !== null && typeof links !== "object") {
    throw bad(ApiMessages.INVALID_PROFILE);
  }

  await DB.update(
    `users`,
    {
      name,
      headline: optionalText(headline, 50, "Headline"),
      biography: optionalText(biography, 250, "Biography"),
      links_website: normalizeWebsite(links?.website),
      links_facebook: normalizeHandle(links?.facebook, "Facebook"),
      links_youtube: normalizeHandle(links?.youtube, "YouTube"),
      links_twitter: normalizeHandle(links?.twitter, "Twitter"),
      links_linkedin: normalizeHandle(links?.linkedin, "LinkedIn"),
    },
    `id = $9`,
    [userId],
  );

  const user = await DB.find<IUser>(
    `SELECT id, name, username, email, biography, headline,
            links_website, links_facebook, links_youtube, links_twitter, links_linkedin,
            photo_key, photo_url, verified, created_at
     FROM users WHERE id = $1`,
    [userId],
  );

  if (!user) throw { status: 404, message: "User not found." };

  const body: API.Profile.UpdateProfileResponse = {
    user: {
      ...user,
      links: {
        website: user.links_website || "",
        facebook: user.links_facebook || "",
        youtube: user.links_youtube || "",
        twitter: user.links_twitter || "",
        linkedin: user.links_linkedin || "",
      },
    },
  };
  res.json(body);
};

const controller = {
  fetchUserData,
  updateUserData,
};

export default controller;
