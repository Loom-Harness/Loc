// Auto-generated.
// The access token as the browser's session cookie.
//
// A browser drops a cookie longer than 4096 bytes without a word, and a token
// that lists many groups or permissions is longer.  So the token is split:
// `session`, then `session.1`, `session.2`.
import type { Context } from "hono";
import {
  deleteCookie,
  setCookie,
} from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";

/** Bytes of the token one cookie carries; the rest of the 4096 is its name. */
const PART_BYTES = 4000;
/** Node refuses a request whose headers pass 16 KB, so more would not help. */
const MAX_PARTS = 3;

const partName = (i: number): string => (i === 0 ? "session" : `session.${i}`);

function cookieValue(header: string | null | undefined, name: string): string | null {
  for (const pair of (header ?? "").split(";")) {
    const eq = pair.indexOf("=");
    if (eq >= 0 && pair.slice(0, eq).trim() === name) {
      return decodeURIComponent(pair.slice(eq + 1).trim());
    }
  }
  return null;
}

/** The access token a request's `Cookie` header carries, or null. */
export function sessionToken(cookieHeader: string | null | undefined): string | null {
  let token = "";
  for (let i = 0; i < MAX_PARTS; i++) {
    const part = cookieValue(cookieHeader, partName(i));
    if (!part) break;
    token += part;
  }
  return token === "" ? null : token;
}

/** Can the browser hold this token? */
export function fitsSessionCookie(token: string): boolean {
  return token.length <= PART_BYTES * MAX_PARTS;
}

/** Store the token, and drop the parts a longer one left behind. */
export function setSessionCookie(c: Context, token: string, options: CookieOptions): void {
  for (let i = 0; i < MAX_PARTS; i++) {
    const part = token.slice(i * PART_BYTES, (i + 1) * PART_BYTES);
    if (part !== "") setCookie(c, partName(i), part, options);
    else dropPart(c, i);
  }
}

export function clearSessionCookie(c: Context): void {
  for (let i = 0; i < MAX_PARTS; i++) dropPart(c, i);
}

function dropPart(c: Context, i: number): void {
  if (i === 0 || cookieValue(c.req.header("cookie"), partName(i)) !== null) {
    deleteCookie(c, partName(i), { path: "/" });
  }
}
