// Auto-generated.
// Which pages may change something with the caller's session cookie.
//
// A browser adds the cookie to a request whichever page sent it.  SameSite=Lax
// keeps it off a POST from another site, but a sibling subdomain or another
// port is the same site, and CORS only decides who may read the answer.  So a
// request that can change something and is signed in by cookie has to come from
// one of the app's own pages.
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { requestLog } from "~/platform/obs/als";

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);
const LOOPBACK: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parsed(url: string | undefined): URL | null {
  try {
    return url ? new URL(url) : null;
  } catch {
    return null;
  }
}

/** The origins the deployment names: its frontends (`CORS_ORIGIN`) and its own
 *  public address (`OIDC_REDIRECT_URI`, which the identity provider also
 *  checks).  No forwarded header is read: a client can write one. */
function namedOrigins(env: Readonly<Record<string, string | undefined>>): ReadonlySet<string> {
  const named = (env.CORS_ORIGIN ?? "").split(",").map((o) => o.trim());
  const own = parsed(env.OIDC_REDIRECT_URI);
  return new Set([...named.filter((o) => o !== ""), ...(own ? [own.origin] : [])]);
}

/** Is `origin` the address the request itself was sent to?  Over plain http that
 *  counts only where the app is served that way, or on this machine: anyone on
 *  the network can put a page on an http address. */
function isRequestOrigin(c: Context, origin: URL, secureTransport: boolean): boolean {
  return (
    origin.host === new URL(c.req.url).host &&
    (origin.protocol === "https:" || !secureTransport || LOOPBACK.has(origin.hostname))
  );
}

function fromOwnPage(c: Context, named: ReadonlySet<string>, secureTransport: boolean): boolean {
  // A page cannot set `Sec-Fetch-Site` or `Origin`; the browser does.
  const site = c.req.header("sec-fetch-site");
  if (site === "same-origin" || site === "none") return true;
  const origin = c.req.header("origin");
  // Neither header: not a browser, so no page is using someone's cookie.
  if (origin === undefined) return site === undefined;
  if (named.has(origin)) return true;
  const from = parsed(origin);
  return from !== null && isRequestOrigin(c, from, secureTransport);
}

/** Refuses (403) a request that can change something, is signed in by the
 *  `session` or `refresh` cookie, and comes from a page of another origin.  A
 *  bearer token is not checked: only the caller's own code can add one. */
export function cookieOriginGuard(env: Readonly<Record<string, string | undefined>> = process.env) {
  const named = namedOrigins(env);
  const secureTransport = !["false", "0", "off", "no"].includes(
    (env.SECURE_TRANSPORT ?? "").trim().toLowerCase(),
  );
  return createMiddleware(async (c, next) => {
    const byCookie =
      !/^Bearer\s+\S/i.test(c.req.header("authorization") ?? "") &&
      (getCookie(c, "session") !== undefined || getCookie(c, "refresh") !== undefined);
    if (!SAFE_METHODS.has(c.req.method) && byCookie && !fromOwnPage(c, named, secureTransport)) {
      requestLog().warn({ event: "forbidden", message: "cookie request from another origin", status: 403 });
      return c.body(
        JSON.stringify({
          type: "about:blank",
          title: "Forbidden",
          status: 403,
          detail: "this origin may not use the session cookie",
          instance: c.req.path,
          code: "problem.forbidden",
        }),
        403,
        { "content-type": "application/problem+json" },
      );
    }
    await next();
  });
}
