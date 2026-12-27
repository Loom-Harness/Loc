// A request may carry only what its route reads.  zod drops a key the schema does
// not declare, so `?status=Open` on a list that has no such parameter would answer
// the unfiltered list.  `refuseUnknown` answers 422 instead and names the key and
// the accepted ones.  A field the record has and the route does not write is
// refused as such, when the route names it (`KnownBeside.readOnly`).
//
// Only a generated route runs it (`route.ts`).  Events and stored JSON are read
// elsewhere and keep accepting a key that another version of the app wrote.
import type { MiddlewareHandler } from "hono";

/** The part of a zod schema this file reads. */
export interface InputSchema {
  readonly def: {
    readonly type: string;
    readonly shape?: Readonly<Record<string, InputSchema>>;
    readonly catchall?: InputSchema;
    readonly element?: InputSchema;
    readonly innerType?: InputSchema;
    readonly in?: InputSchema;
    readonly out?: InputSchema;
    readonly options?: readonly InputSchema[];
    readonly values?: readonly unknown[];
  };
  safeParseAsync(value: unknown): Promise<{ readonly error?: { readonly issues: readonly object[] } }>;
}

/** One key the schema does not declare, in the shape of a zod issue. */
export interface UnknownKey {
  readonly path: readonly (string | number)[];
  readonly code: "custom";
  readonly message: string;
  readonly params: {
    readonly code: "field.unknown" | "field.read-only";
    readonly values: { readonly field: string; readonly accepted: readonly string[] };
  };
}

/** The keys a route knows beside the ones its request declares. */
export interface KnownBeside {
  /** The query keys the runtime itself reads on this route. */
  readonly query?: readonly string[];
  /** The top-level body fields the refusal may say exist and cannot be set
   *  here.  Every caller is told, so a hidden or masked field is not among them. */
  readonly readOnly?: readonly string[];
}

/** An answer lists at most this many unknown keys. */
const MOST = 20;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** `schema` without the wrappers that change no key: optional, nullable, a
 *  default, a transform. */
function bare(schema: InputSchema): InputSchema {
  const { innerType, in: input, out } = schema.def;
  if (innerType) return bare(innerType);
  if (input && out) return bare(input.def.type === "transform" ? out : input);
  return schema;
}

/** Whether `value`'s tag is the one the union arm `arm` declares. */
function takes(arm: InputSchema, value: Record<string, unknown>): boolean {
  const tag = arm.def.shape?.type;
  return tag?.def.values?.includes(value.type) ?? false;
}

/** The keys of `value`, at any depth, that `schema` does not declare. */
export function unknownKeys(
  schema: InputSchema,
  value: unknown,
  alsoAccepted: readonly string[] = [],
  readOnly: readonly string[] = [],
): UnknownKey[] {
  const found: UnknownKey[] = [];
  const visit = (at: InputSchema, v: unknown, path: readonly (string | number)[]): void => {
    if (found.length >= MOST) return;
    const { shape, catchall, element, options } = bare(at).def;
    if (element && Array.isArray(v)) {
      for (const [i, item] of v.entries()) visit(element, item, [...path, i]);
      return;
    }
    if (!isObject(v)) return;
    if (options) {
      const arm = options.map(bare).find((o) => takes(o, v));
      if (arm) visit(arm, v, path);
      return;
    }
    if (!shape) return;
    const accepted = [...Object.keys(shape), ...(path.length === 0 ? alsoAccepted : [])];
    for (const [key, member] of Object.entries(v)) {
      const declared = Object.hasOwn(shape, key) ? shape[key] : undefined;
      if (declared) visit(declared, member, [...path, key]);
      else if (!catchall && !accepted.includes(key) && found.length < MOST)
        found.push(
          refusedKey([...path, key], key, accepted, path.length === 0 && readOnly.includes(key)),
        );
    }
  };
  visit(schema, value, []);
  return found;
}

function refusedKey(
  path: readonly (string | number)[],
  field: string,
  accepted: readonly string[],
  readOnly: boolean,
): UnknownKey {
  const rest = accepted.length === 0 ? "nothing is accepted here" : `accepted: ${accepted.join(", ")}`;
  return {
    path,
    code: "custom",
    message: `${field} ${readOnly ? "cannot be set here" : "is unknown"}; ${rest}`,
    params: { code: readOnly ? "field.read-only" : "field.unknown", values: { field, accepted } },
  };
}

/** Every key of the query string, a repeated one with the list of its values.
 *  Hono's `queries()` loses the empty key and `__proto__`. */
export function sentQuery(url: string): Record<string, string | string[]> {
  const { searchParams } = new URL(url);
  return Object.fromEntries(
    [...new Set(searchParams.keys())].map((k) => {
      const values = searchParams.getAll(k);
      return [k, values.length === 1 ? values[0]! : values];
    }),
  );
}

/** What a route reads, as `createRoute` declares it. */
export interface DeclaredRequest {
  readonly query?: unknown;
  readonly body?: { readonly content?: object };
}

const JSON_BODY = "application/json";
const JSON_TYPE = /^application\/([a-z-.]+\+)?json\s*(;|$)/i;
const NOTHING: InputSchema = { def: { type: "object", shape: {} }, safeParseAsync: async () => ({}) };

/** Refuse a query key and a JSON field that `request` does not declare.  The other
 *  faults of the same input are answered with it, through `refuse`, the app's hook
 *  for a request that does not validate.
 *
 *  A route whose body is bytes or a form is called by a foreign client, whose
 *  request format is not the model's: what it adds is left alone. */
export function refuseUnknown(
  request: DeclaredRequest | undefined,
  refuse: (result: never, c: never) => unknown,
  beside: KnownBeside,
): MiddlewareHandler | undefined {
  const content = (request?.body?.content ?? {}) as Record<string, { schema?: InputSchema }>;
  const json = content[JSON_BODY]?.schema;
  if (!json && Object.keys(content).length > 0) return undefined;
  const query = (request?.query ?? NOTHING) as InputSchema;
  return async (c, next) => {
    const answer = async (
      schema: InputSchema,
      data: unknown,
      also?: readonly string[],
      readOnly?: readonly string[],
    ): Promise<Response | undefined> => {
      const unknown = unknownKeys(schema, data, also, readOnly);
      if (unknown.length === 0) return undefined;
      const others = (await schema.safeParseAsync(data)).error?.issues ?? [];
      const result = { success: false, data, error: { issues: [...others, ...unknown] } };
      return refuse(result as never, c as never) as Response;
    };
    const sent = sentQuery(c.req.url);
    const refusedQuery = await answer(query, sent, beside.query);
    if (refusedQuery) return refusedQuery;
    if (json && JSON_TYPE.test(c.req.header("content-type") ?? "")) {
      // A body that does not parse is the validator's to refuse.
      const body = await c.req.json().catch(() => undefined);
      const refusedBody = await answer(json, body, [], beside.readOnly);
      if (refusedBody) return refusedBody;
    }
    await next();
  };
}
