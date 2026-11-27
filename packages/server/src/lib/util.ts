import sanitizeHtml from "sanitize-html";

export const timeSince = (date: string | Date): string => {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000);
  const units: [number, string][] = [
    [31536000, "year"],
    [2592000, "month"],
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    const count = Math.floor(seconds / size);
    if (count >= 1) return `${count} ${name}${count === 1 ? "" : "s"} ago`;
  }
  return "Just now";
};

export const cleanHTML = (html: string) => {
  const result = sanitizeHtml(html, {
    allowedTags: [
      "b",
      "i",
      "br",
      "p",
      "em",
      "strong",
      "a",
      "img",
      "pre",
      "code",
      "ol",
      "ul",
      "li",
      "span",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      img: ["src", "alt", "style"],
      "*": ["style"],
    },
    transformTags: {
      h1: "h2",
      h4: "h3",
      h5: "h3",
      h6: "h3",
    },
    allowedStyles: {
      "*": {
        "text-align": [/^left$/, /^right$/, /^center$/],
        "list-style-type": [/^/],
        "text-decoration": [/^/],
        "padding-left": [/^/],
      },
      img: {
        float: [/^left$/, /^right$/],
        margin: [/^/],
        display: [/^block$/],
        "max-width": [/^/],
      },
    },
    // data: URIs are only allowed for inline images, never for links
    allowedSchemes: ["http", "https", "ftp", "mailto"],
    allowedSchemesByTag: { img: ["http", "https", "data"] },
  });
  return result;
};

// Escape a value for safe interpolation into HTML text or a quoted attribute
export const escapeHtml = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Returns the URL if it is an absolute http(s) URL, otherwise null
export const safeHttpUrl = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length === 0) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

// Plain-text version of sanitized page body HTML, used for "is the body empty?" checks
export const htmlToText = (html: string): string =>
  sanitizeHtml(html || "", { allowedTags: [], allowedAttributes: {} });

// True for ids that fit a Postgres INT column (1 .. 2147483647)
export const isPositiveIntString = (value: unknown): boolean =>
  (typeof value === "string" || typeof value === "number") &&
  /^[1-9]\d{0,9}$/.test(String(value)) &&
  Number(value) <= 2147483647;
