// Auto-generated.
// Calls to the identity provider.
//
// A provider that cannot be reached is not the caller's fault and not a refusal
// of their token: the request is answered 503, and the log names the host and
// the reason.  Otherwise an outage reads as everyone being signed out.
import type { Context } from "hono";
import { requestLog } from "~/platform/obs/als";

/** How long a call waits before the provider counts as unreachable. */
const TIMEOUT_MS = 5000;
const DETAIL = "The identity provider cannot be reached.";

export class ProviderUnavailable extends Error {
  constructor() {
    super(DETAIL);
    this.name = "ProviderUnavailable";
  }

  answer(c: Context): Response {
    return c.body(
      JSON.stringify({
        type: "about:blank",
        title: "Service Unavailable",
        status: 503,
        detail: DETAIL,
        instance: c.req.path,
        code: "problem.unavailable",
      }),
      503,
      { "content-type": "application/problem+json", "retry-after": "5" },
    );
  }
}

/** The innermost error says why: `fetch` itself only says that it failed. */
function reasonOf(err: unknown): string {
  let at = err;
  while (at instanceof Error && at.cause instanceof Error) at = at.cause;
  if (!(at instanceof Error)) return String(at);
  const code = (at as { code?: unknown }).code;
  return typeof code === "string" && !at.message.includes(code) ? `${code}: ${at.message}` : at.message;
}

/** Logs why a call to `url` failed, and gives the error the request ends with. */
export function providerUnavailable(url: string, err: unknown): ProviderUnavailable {
  const { host, pathname } = new URL(url);
  requestLog().error({
    event: "identity_provider_unavailable",
    host,
    path: pathname,
    reason: reasonOf(err),
  });
  return new ProviderUnavailable();
}

/** `fetch` for the provider's endpoints.  No answer, a late one or a 5xx is
 *  `ProviderUnavailable`; any other answer is the caller's to read. */
export async function askProvider(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    const signal = init.signal ?? globalThis.AbortSignal.timeout(TIMEOUT_MS);
    const res = await fetch(url, { ...init, signal });
    if (res.status < 500) return res;
    throw new Error(`it answered ${res.status}`);
  } catch (err) {
    throw providerUnavailable(url, err);
  }
}

/** The provider's discovery document. */
export async function discover<T>(issuer: string): Promise<T> {
  const url = `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
  const res = await askProvider(url);
  if (!res.ok) throw providerUnavailable(url, new Error(`it answered ${res.status}`));
  try {
    return (await res.json()) as T;
  } catch (err) {
    throw providerUnavailable(url, err);
  }
}
