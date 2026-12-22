// The one door a value leaves a route through.
import type { Context, TypedResponse } from "hono";
import type { JSONParsed } from "hono/utils/types";

/** The brand is a private member, not a symbol key: object spread keeps a symbol
 *  key, so `{ ...wire, salary: raw }` would still pass as serialized. */
declare class Serialized {
  private readonly serialized: true;
}

/** `T` as the aggregate's serializer made it: only `asWire` sets the brand. */
export type Wire<T> = T & Serialized;

export type Scalar = string | number | boolean | null;

/** Mark a serializer's result.  Called by generated serializers only. */
export function asWire<const T>(value: T): Wire<T> {
  return value as Wire<T>;
}

/** Nothing to add for a serialized value or a scalar; unassignable otherwise, so
 *  a raw value fails at the exit that answers it and keeps its own type there. */
type Door<B> = [B] extends [Wire<unknown> | Scalar] ? unknown : "not serialized";

/** Answer a serialized value, or a scalar, at `status`. */
export function answer<B, S extends 200 | 201>(
  c: Context,
  body: B & Door<B>,
  status: S,
): TypedResponse<JSONParsed<B>, S, "json"> {
  return c.json(body as never, status) as never;
}

/** A list of serialized rows. */
export function wireList<T>(rows: readonly Wire<T>[]): Wire<T[]> {
  return rows as unknown as Wire<T[]>;
}

/** One page: the items through `row`, the counts beside them. */
export function wirePage<R, T, P extends { items: readonly R[] }>(
  page: P,
  row: (item: P["items"][number]) => Wire<T>,
): Wire<Omit<P, "items"> & { items: T[] }> {
  return { ...page, items: page.items.map(row) } as unknown as Wire<Omit<P, "items"> & { items: T[] }>;
}

/** A serialized union arm under its discriminator. */
export function wireArm<const K extends string, T>(type: K, body: Wire<T>): Wire<{ type: K } & T> {
  return { type, ...body } as unknown as Wire<{ type: K } & T>;
}

/** The arm of a tagged result that no serializer made: a payload or a scalar. */
export function rawArm<const K extends string, T>(type: K, body: T): { type: K } & Omit<T, "type"> {
  return { type, ...body } as unknown as { type: K } & Omit<T, "type">;
}

/** The type of the arm `wireArm(K, serializer(...))` makes. */
export type ArmOf<K extends string, F extends (...args: never[]) => unknown> =
  ReturnType<F> extends Wire<infer T> ? Wire<{ type: K } & T> : never;

/** What a by-id cache stored: a serialized value going in, the same coming out. */
export function toCache<T>(body: Wire<T>): string {
  return JSON.stringify(body);
}
export function fromCache<T>(stored: unknown): Wire<T> {
  return stored as Wire<T>;
}

/** The `{ id }` answer of a create. */
export function wireId(id: string): Wire<{ id: string }> {
  return asWire({ id });
}

/** The `{ allowed }` answer of a `can` route. */
export function wireAllowed(allowed: boolean): Wire<{ allowed: boolean }> {
  return asWire({ allowed });
}

/** The record a `reply { … }` route lays on the response. */
export function wireRecord<T extends object>(body: Wire<T>): Record<string, unknown> {
  return body as Record<string, unknown>;
}
