import { validate } from "@pagser/common";
import { htmlToText } from "./util.js";

type PageType = "public" | "private";

const isOptionalString = (v: unknown) => v === undefined || v === null || typeof v === "string";
const isOptionalBool = (v: unknown) => v === undefined || v === null || typeof v === "boolean";

// Hard limits that protect the database columns. They are deliberately looser than the
// publish rules so that autosaving a half-written draft never fails.
export const DRAFT_LIMITS = {
  title: 200,
  briefDes: 1000,
  targets: 1000,
  body: 200000,
  url: 199,
  tag: 200,
  tagCount: 50,
};

// Validates the body of PATCH /api/new-page/page-contents/:id. Returns an error message or null.
export function checkDraftContents(contents: any): string | null {
  if (!contents || typeof contents !== "object") return "Page contents are missing.";
  const { title, briefDes, targets, body } = contents;
  if (![title, briefDes, targets, body].every(isOptionalString)) return "Page contents must be text.";
  if ((title ?? "").length > DRAFT_LIMITS.title) return "Title is too long.";
  if ((briefDes ?? "").length > DRAFT_LIMITS.briefDes) return "Brief description is too long.";
  if ((targets ?? "").length > DRAFT_LIMITS.targets) return "Targets description is too long.";
  if ((body ?? "").length > DRAFT_LIMITS.body) return "Page body is too long.";
  return null;
}

// Validates the body of PATCH /api/new-page/final-step/:id. Returns an error message or null.
export function checkDraftFinalStep(page: any): string | null {
  if (!page || typeof page !== "object") return "Page configuration is missing.";
  for (const key of ["anonymously", "comments_disabled", "ratings_disabled", "links_disabled"]) {
    if (!isOptionalBool(page[key])) return "Page configuration is invalid.";
  }
  if (page.type === "public" && page.tags !== undefined) {
    if (!Array.isArray(page.tags) || page.tags.length > DRAFT_LIMITS.tagCount) return "Page tags are invalid.";
    if (page.tags.some((t: unknown) => typeof t !== "string" || t.length > DRAFT_LIMITS.tag)) {
      return "Page tags are invalid.";
    }
  }
  if (page.type === "private" && page.url !== undefined && page.url !== null) {
    if (typeof page.url !== "string" || page.url.length > DRAFT_LIMITS.url) return "Page URL is invalid.";
  }
  return null;
}

// Normalizes a list of tag names: trims, drops empties and duplicates
export function normalizeTags(tags: unknown): string[] {
  const list = Array.isArray(tags) ? tags : typeof tags === "string" ? tags.split(",") : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of list) {
    if (typeof t !== "string") continue;
    const trimmed = t.trim();
    if (trimmed && !seen.has(trimmed.toLowerCase())) {
      seen.add(trimmed.toLowerCase());
      out.push(trimmed);
    }
  }
  return out;
}

// Full validation applied when a page is published or a published page is edited.
// `usedUrls` are the author's other published private page URLs.
export function checkPublishablePage(
  type: PageType,
  page: { title?: string | null; briefDes?: string | null; targets?: string | null; body?: string | null; url?: string | null },
  extra: { tags?: string[]; usedUrls?: string[] } = {},
): string | null {
  const rules = validate.page(type);
  const err =
    rules.title(page.title ?? "") ||
    rules.briefDes(page.briefDes ?? "") ||
    rules.targets(page.targets ?? "");
  if (err) return err;

  if (htmlToText(page.body ?? "").trim().length === 0) return "Page body cannot be empty.";
  if ((page.body ?? "").length > DRAFT_LIMITS.body) return "Page body is too long.";

  if (type === "public") {
    const tagErr = rules.tags(extra.tags ?? []);
    if (tagErr) return tagErr;
    if ((extra.tags ?? []).some((t) => t.length > 50)) return "Each tag must be 50 characters or less.";
  } else {
    const urlErr = rules.url(page.url ?? "", extra.usedUrls ?? []);
    if (urlErr) return urlErr;
  }
  return null;
}
