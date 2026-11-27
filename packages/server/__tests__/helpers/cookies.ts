import { createHmac } from "node:crypto";
import keys from "../../src/config/keys.js";

// Builds a "name=value" Cookie header entry signed the same way cpeak's cookieParser does
export function signedCookie(name: string, value: string): string {
  const sig = createHmac("sha256", keys.cookieSecret as string).update(value).digest("base64url");
  return `${name}=${encodeURIComponent(`s:${value}.${sig}`)}`;
}

// A viewStart cookie for `pageId`, started `msAgo` milliseconds ago
export function viewStartCookie(pageId: number | string, msAgo = 11_000): string {
  return signedCookie("viewStart", `${pageId}:${Date.now() - msAgo}`);
}
