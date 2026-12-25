// The door a value leaves a route through.  A serializer marks its result with
// `wire()`, and `answer()` takes nothing else but a scalar, so a route that
// answers a domain object, or a projection no mask was applied to, does not
// compile.  Every refusal goes out through `answerProblem()`.
//
// The marks are types only: at run time `wire()` and `snapshot()` return the
// value they are given.
import type {
  Context,
  TypedResponse,
} from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { JSONParsed } from "hono/utils/types";

// Each mark is a PRIVATE class member, not a symbol key: object spread keeps a
// symbol key, so `{ ...row, salary: raw }` would still pass as serialized.
declare class Serialized {
  private readonly serialized: true;
}
declare class Unredacted {
  private readonly unredacted: true;
}

/** `T` as a serializer made it for the caller it answers. */
export type Wire<T> = T & Serialized;

/** `T` in full, masked fields included: for the audit trail, never an answer. */
export type Snapshot<T> = T & Unredacted;

declare class ReleasedMark {
  private readonly released: true;
}
/** A stored object as the file store holds it: its bytes, and the media type
 *  recorded when it was uploaded. */
export interface StoredObject {
  readonly body: Uint8Array;
  readonly contentType: string;
}
/** A stored object its store released to the caller it answers. */
export type Released = StoredObject & ReleasedMark;

/** Mark a stored object the caller may read.  Only the files store calls it. */
export function release(object: StoredObject): Released {
  return object as Released;
}

export type Scalar = string | number | boolean | null;

/** Mark a serializer's result.  Only generated serializers call it. */
export function wire<const T>(value: T): Wire<T> {
  return value as Wire<T>;
}

/** Mark an unredacted projection. */
export function snapshot<const T>(value: T): Snapshot<T> {
  return value as Snapshot<T>;
}

/** What an answer needs of a route's context, whatever the route's path and
 *  inputs.  It has no `json` or `body`, so it also fits the context `serve()`
 *  hands a handler (`route.ts`). */
export interface AnswerContext {
  readonly req: { readonly path: string };
  readonly header: Context["header"];
}
const sender = (c: AnswerContext): Context => c as unknown as Context;

/** Adds nothing for a serialized value or a scalar.  Any other value fails at
 *  the exit that answers it, and keeps its own type in the error. */
type Door<B> = [B] extends [Wire<unknown> | Scalar] ? unknown : "not serialized";

/** Answer a serialized value, or a scalar.  The response keeps the value's type,
 *  so hono checks it against the schema the route declares. */
export function answer<B, S extends 200 | 201>(
  c: AnswerContext,
  body: B & Door<B>,
  status: S,
): TypedResponse<JSONParsed<B>, S, "json"> {
  return sender(c).json(body as never, status) as never;
}

/** Answer with no body: a command that returns nothing (204), a create that
 *  answers only that it happened (201), work accepted for later (202). */
export function answerEmpty<S extends 201 | 202 | 204>(c: AnswerContext, status: S) {
  return sender(c).body(null, status);
}

/** A list of serialized rows, or of scalars. */
export function wireList<B>(rows: readonly B[] & Door<B>): Wire<B[]> {
  return rows as unknown as Wire<B[]>;
}

/** One page: each item through `row`, the counts beside them. */
export function wirePage<I, T, P extends { readonly items: readonly I[] }>(
  page: P & { readonly items: readonly I[] },
  row: (item: I) => Wire<T>,
): Wire<Omit<P, "items"> & { items: T[] }> {
  return wire({ ...page, items: page.items.map((i) => row(i)) }) as never;
}

/** One arm of a tagged union: a serialized record under its discriminator. */
export function wireArm<const K extends string, T>(type: K, body: Wire<T>): Wire<{ type: K } & T> {
  return wire({ type, ...body }) as never;
}

/** One arm of a tagged union whose variant is a scalar or a list. */
export function wireValueArm<const K extends string, B>(
  type: K,
  value: B & Door<B>,
): Wire<{ type: K; value: B }> {
  return wire({ type, value }) as never;
}

/** The arm of a tagged union that carries nothing. */
export function wireUnit<const K extends string>(type: K): Wire<{ type: K }> {
  return wire({ type });
}

/** What a create answers: the new row's id. */
export function wireId(id: string): Wire<{ id: string }> {
  return wire({ id });
}

/** Refuse to serialize a row that holds no value where the answer declares one:
 *  the response has no way to say so, and a guess would be a wrong answer. */
export function noValue(member: string): never {
  throw new Error(`cannot answer '${member}': it is required, and the stored row holds no value`);
}

/** What a problem body may carry: scalars, and plain records and lists of them.
 *  A class instance (an aggregate, a `Decimal`, a `Date`) is none of these. */
export type ProblemValue =
  | Scalar
  | undefined
  | readonly ProblemValue[]
  | { readonly [key: string]: ProblemValue };

export type ProblemParams = { readonly [name: string]: ProblemValue };

export interface Problem<F extends ProblemParams = ProblemParams> {
  /** The problem type; `about:blank` when the refusal declares none. */
  readonly type?: string;
  readonly title: string;
  readonly detail: string;
  readonly code: string;
  /** The values the refusal's message names. */
  readonly params?: ProblemParams | undefined;
  /** A declared error's own fields, sent beside the standard members. */
  readonly fields?: F;
  readonly errors?: readonly {
    readonly pointer: string;
    readonly message: string;
    readonly code?: string | undefined;
    readonly params?: ProblemParams | undefined;
  }[];
}

/** The members every problem body carries, as a route's schema declares them. */
interface ProblemMembers {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  code: string;
}

/** Answer a refusal as `application/problem+json` (RFC 9457).  A standard member
 *  wins over a declared field of the same name.  The response keeps the declared
 *  fields' types, so hono checks them against the schema the route declares. */
export function answerProblem<S extends ContentfulStatusCode, F extends ProblemParams = {}>(
  c: AnswerContext,
  status: S,
  problem: Problem<F>,
  headers: Readonly<Record<string, string>> = {},
): Response & TypedResponse<Omit<F, keyof ProblemMembers> & ProblemMembers, S, "json"> {
  const { type = "about:blank", title, detail, code, params, fields, errors } = problem;
  const body = {
    ...fields,
    type,
    title,
    status: status as number,
    detail,
    instance: c.req.path,
    code,
    ...(params ? { params } : {}),
    ...(errors ? { errors } : {}),
  };
  return sender(c).json(body, status, {
    ...headers,
    "content-type": "application/problem+json",
  }) as never;
}

declare class Stored {
  private readonly stored: true;
}

interface AnswerRow {
  readonly status: number;
  readonly content_type: string | null;
  readonly body: string | null;
}

/** A finished answer as the request-key store read it. */
export type StoredAnswer = AnswerRow & Stored;

/** Mark a row the request-key store read.  Only that store calls it. */
export function storedAnswer(row: AnswerRow): StoredAnswer {
  return row as StoredAnswer;
}

/** Answer a stored answer again, byte for byte: it left through this door when
 *  it was first given, and the store finds it for that caller alone. */
export function answerReplay(stored: StoredAnswer): Response {
  return new Response(stored.body, {
    status: stored.status,
    headers: stored.content_type ? { "content-type": stored.content_type } : {},
  });
}

/** Send the caller to another address. */
export function answerRedirect(c: AnswerContext, location: string) {
  return sender(c).redirect(location);
}

/** Refuse a sign-in step: the OAuth error body (RFC 6749 §5.2), not a problem. */
export function answerAuthError<S extends 400 | 401>(
  c: AnswerContext,
  body: { readonly error: string; readonly error_description?: string },
  status: S,
) {
  return sender(c).json(body, status);
}

/** Refuse a probe or a test hook: `{ status }` with a sentence, not a problem.
 *  The sentence is `detail` from a test hook and `error` from `/ready`: the wire
 *  serves both. */
export function answerProbeRefusal<S extends 400 | 403 | 503>(
  c: AnswerContext,
  body: {
    readonly status: "forbidden" | "bad-request" | "not_ready";
    readonly detail?: string;
    readonly error?: string;
  },
  status: S,
) {
  return sender(c).json(body, status);
}

/** Answer text in the given media type: the metrics exposition. */
export function answerText(c: AnswerContext, text: string, contentType: string) {
  if (/json/i.test(contentType)) throw new Error("JSON is answered through answer()");
  return sender(c).text(text, 200, { "Content-Type": contentType });
}

const MEDIA_TYPE = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+(?:\s*;[\x20-\x7e]*)?$/;
/** What a browser shows without running anything in it.  An SVG runs scripts. */
const SHOWN = /^(?:image\/(?!svg)[^;]+|audio\/[^;]+|video\/[^;]+|application\/pdf|text\/plain)\s*(?:;|$)/i;

/** Answer a stored object the file store released.  Every header a file needs is
 *  decided here:
 *
 *   - its type is the recorded one, and no browser guesses another;
 *   - a type that can run scripts is saved, not opened: the uploader chose it, and
 *     opened here it would run as this app;
 *   - nothing keeps a copy: the next caller at the same address may not read it,
 *     nor may this one once the row that holds it changes.
 *
 *  No recorded answer holds these headers.  The `answer:` checks of
 *  `test/behavioral/file-access.mjs` do, and for `nosniff`, which the app sets on
 *  every response as well, `test/kit/node-wire.test.ts`. */
export function answerBytes(c: AnswerContext, file: Released): Response {
  const contentType = MEDIA_TYPE.test(file.contentType)
    ? file.contentType
    : "application/octet-stream";
  return sender(c).body(file.body as Uint8Array<ArrayBuffer>, 200, {
    "content-type": contentType,
    "content-disposition": SHOWN.test(contentType) ? "inline" : "attachment",
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  });
}

/** Push one serialized value onto a server-sent event stream. */
export function sseEvent(
  stream: { writeSSE(message: { data: string; event: string }): Promise<void> },
  event: string,
  data: Wire<object>,
): Promise<void> {
  return stream.writeSSE({ data: JSON.stringify(data), event });
}
