// The answer of a route with a `reply { … }` block: the handler's serialized record
// laid on the response.  A field is a response header, the attachment's file name,
// the whole body, or, left unbound, a member of the JSON body.  A header field that
// is absent sends no header.
import type {
  Context,
  TypedResponse,
} from "hono";
import type { JSONParsed } from "hono/utils/types";
import {
  type AnswerContext,
  answerProblem,
  type Wire,
} from "./wire";

type Field<B> = keyof B & string;

/** The record's fields that are response headers: `["total", "x-total-count"]`. */
type HeaderFields<B> = readonly (readonly [field: Field<B>, header: string])[];

interface Laid<B> {
  readonly headers: HeaderFields<B>;
  /** The field naming the download. */
  readonly attachment?: Field<B>;
}

const sender = (c: AnswerContext): Context => c as unknown as Context;

/** The headers `spec` takes from the record.  The file name is quoted with the
 *  characters a quoted string cannot carry replaced, and also sent percent-encoded
 *  (RFC 6266).  A line break in any other header's value never leaves: the platform's
 *  `Headers` throws on it, and the request answers 500. */
function headersOf<B>(body: B, spec: Laid<B>): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [field, header] of spec.headers) {
    const value = body[field];
    if (value != null) headers[header] = String(value);
  }
  if (spec.attachment !== undefined) {
    const name = String(body[spec.attachment] ?? "");
    headers["content-disposition"] =
      `attachment; filename="${name.replace(/["\\\r\n]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;
  }
  return headers;
}

/** The fields the block leaves unbound answer as the JSON body, which hono checks
 *  against the schema the route declares. */
export function answerReply<
  B extends Wire<object>,
  S extends 200 | 201,
  const L extends Laid<B>,
>(
  c: AnswerContext,
  body: B,
  status: S,
  spec: L,
): TypedResponse<
  JSONParsed<Omit<B, L["headers"][number][0] | Extract<L["attachment"], string>>>,
  S,
  "json"
> {
  const rest: Partial<B> = { ...body };
  for (const [field] of spec.headers) delete rest[field];
  if (spec.attachment !== undefined) delete rest[spec.attachment];
  return sender(c).json(rest as never, status, headersOf(body, spec)) as never;
}

/** One field is the whole body.  `bytes`: it holds base64.  The media type is the
 *  model's (`content: raw body "text/csv"`), never a value of the request. */
export function answerReplyBody<B extends Wire<object>>(
  c: AnswerContext,
  body: B,
  status: 200 | 201,
  spec: Laid<B> & {
    readonly field: Field<B>;
    readonly mediaType: string;
    readonly bytes: boolean;
  },
): Response {
  const text = String(body[spec.field] ?? "");
  return spec.bytes
    ? sender(c).body(Uint8Array.from(Buffer.from(text, "base64")), status, {
        ...headersOf(body, spec),
        "content-type": spec.mediaType,
      })
    : sender(c).body(text, status, {
        ...headersOf(body, spec),
        "content-type": `${spec.mediaType}; charset=utf-8`,
      });
}

/** A same-origin path, or an absolute URL on the request's origin or a declared one.
 *  A scheme-relative `//host` is another origin. */
function redirectAllowed(c: Context, target: string, origins: readonly string[]): boolean {
  if (target.startsWith("/") && !target.startsWith("//") && !target.startsWith("/\\")) return true;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return false;
  }
  return url.origin === new URL(c.req.url).origin || origins.includes(url.origin);
}

/** A redirect: every field is a header, `location` among them.  A Location outside
 *  the allowed origins would be an open redirect, so it is refused. */
export function answerReplyRedirect<B extends Wire<object>>(
  c: AnswerContext,
  body: B,
  status: 301 | 302 | 303 | 307 | 308,
  spec: Laid<B> & {
    /** The origins a Location may name beyond the request's own. */
    readonly origins: readonly string[];
  },
): Response {
  const headers = headersOf(body, spec);
  if (!redirectAllowed(sender(c), headers.location ?? "", spec.origins)) {
    sender(c).get("log")?.error({ event: "redirect_not_allowed", status: 500 });
    return answerProblem(c, 500, {
      title: "Internal Server Error",
      detail: "internal",
      code: "problem.redirect-not-allowed",
    });
  }
  return sender(c).body(null, status, headers);
}
