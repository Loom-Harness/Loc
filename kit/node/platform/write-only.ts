// A schema component that a request and a response share, with a member only the
// request holds.  OpenAPI says so with `writeOnly`; zod's types cannot: they
// require the member on both sides.  `writeOnly()` marks it, and a route
// declares its answer as `answers(schema)`, whose type leaves the marked members
// out and keeps every other one checked.
import type { z } from "@hono/zod-openapi";

// A private member, as in `wire.ts`: nothing else has this type by accident.
declare class NeverAnswered {
  private readonly neverAnswered: true;
}

/** `T`, sent by a client and never answered. */
export type WriteOnly<T> = T & NeverAnswered;

/** The schema of a member requests send and no response holds. */
export function writeOnly<S extends z.ZodType>(
  schema: S,
): S & z.ZodType<WriteOnly<z.output<S>>, WriteOnly<z.input<S>>> {
  return schema.openapi({ writeOnly: true }) as never;
}

/** Whether a member of type `T`, present or not, is write-only. */
type Marked<T> = [NonNullable<T>] extends [never]
  ? false
  : NonNullable<T> extends NeverAnswered
    ? true
    : false;

/** `T` without its write-only members, at any depth, and each `bigint` a request
 *  reads as the digits a response holds.  A class that spells its own
 *  JSON (`Decimal`, `Date`) is one value, not an object of members. */
export type Answered<T> = T extends readonly (infer E)[]
  ? Answered<E>[]
  : T extends bigint
    ? string
  : T extends { toJSON(): unknown }
    ? T
    : T extends object
    ? { [K in keyof T as Marked<T[K]> extends true ? never : K]: Answered<T[K]> }
    : T;

/** `schema`, declared as what a response holds.  It is the same schema at run
 *  time, so the document keeps one component; the assertion is here because a
 *  type cannot be told from a `writeOnly` mark in the document. */
export function answers<S extends z.ZodType>(
  schema: S,
): z.ZodType<Answered<z.output<S>>, Answered<z.input<S>>> {
  return schema as never;
}
