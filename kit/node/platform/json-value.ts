// The schema of a `json` field in a request.  Its value is stored as sent, so the
// one thing it can be too much of is depth: writing it out recurses once per level,
// in `JSON.stringify` and again in the database, and fails far below the size a body
// may have.
import { z } from "@hono/zod-openapi";

/** The objects and lists that may stand inside one another in a `json` value. */
export const MAX_JSON_DEPTH = 100;

const holds = (value: unknown): value is object => value !== null && typeof value === "object";

/** Whether at most `limit` objects and lists stand inside one another in `value`.  It
 *  walks level by level, so the depth it measures cannot exhaust its own stack. */
export function nestsWithin(value: unknown, limit: number): boolean {
  let level = [value].filter(holds);
  for (let depth = 1; level.length > 0; depth++) {
    if (depth > limit) return false;
    const next: object[] = [];
    for (const held of level) for (const v of Object.values(held)) if (holds(v)) next.push(v);
    level = next;
  }
  return true;
}

/** Any JSON value.  `z.unknown()` alone accepts `undefined`, so a request that omits
 *  the field would pass, and the served document would call it optional. */
export const JsonValue = z
  .unknown()
  .nonoptional()
  .refine((value) => nestsWithin(value, MAX_JSON_DEPTH), {
    message: `Must be nested at most ${MAX_JSON_DEPTH} levels deep`,
  });
