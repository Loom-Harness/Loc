// ---------------------------------------------------------------------------
// What a create factory puts in a field nothing has written yet.
//
// The factory names every field in its all-fields state literal, also one whose
// value arrives later: a `stamped` field takes the save's `stamp onCreate`, and
// a `protected` / `internal` field the assignment in the `create` body.  Those
// slots hold the placeholder below until then.  It is never an author's value:
// `loom.unconstructible-server-field` refuses a field nothing writes, except a
// collection, whose absent value is the empty collection.
//
// The kinds are NEUTRAL (`"now"`, not `new Date()`): each backend spells them
// in its own language, and no backend may add a kind of its own — a type
// absent from this table is a refusal, not an emitter's private default.
// ---------------------------------------------------------------------------

import type { TypeIR } from "../types/loom-ir.js";

/** The placeholder for an unwritten server-owned field; `empty-collection` is
 *  also a value, the one a collection starts with. */
export type ServerInitSeed = "now" | "zero" | "false" | "empty-string" | "empty-collection";

/** The placeholder for `t`, or `null` when the type has none — `money` (no
 *  `Decimal` zero anyone agreed on), `json`, an enum (no member is privileged), a value object, an `X id` (there is no null id), a
 *  `guid` (no uuid is "absent": `""` is not one, and the nil uuid is a real
 *  value a client could be told).
 *
 *  An OPTIONAL type never reaches here: `T?` already says absent is `null`, and
 *  the constructibility gate exempts it before asking. */
export function serverInitSeed(t: TypeIR): ServerInitSeed | null {
  const base = t.kind === "optional" ? t.inner : t;
  // An absent collection is the empty collection — every backend already lands
  // `[]` there, and `protected party: Pokemon id[]` built up by later operations
  // is ordinary modelling.
  if (base.kind === "array") return "empty-collection";
  if (base.kind !== "primitive") return null;
  switch (base.name) {
    case "datetime":
      return "now";
    case "int":
    case "long":
    case "decimal":
      return "zero";
    case "bool":
      return "false";
    case "string":
      return "empty-string";
    default:
      // `money`, `json`, and anything the primitive vocabulary grows later.
      // Defaulting to a seed would be the fabrication this module exists to
      // avoid, so a new primitive has no placeholder until someone
      // decides what it is.
      return null;
  }
}
