// `bytes(max: N)` read off a type — the one reader of the primitive's maximum.
//
// A `bytes` stands only as a field of a `command` / `query` record, optional or
// not (`loom.bytes-position`), so the type is the primitive itself or its
// optional.  Every consumer — the route checks, the frozen-target refusal, the
// OpenAPI contract and the reference backend's request door — asks here, so
// they agree on which fields are byte strings and on each one's maximum.

import type { TypeIR } from "../types/loom-ir.js";

export interface BytesType {
  /** The declared maximum size in bytes; 0 when the validator refused a
   *  `bytes` with none (`loom.bytes-max`). */
  readonly max: number;
  readonly optional: boolean;
}

/** The byte string `t` is, or undefined when it is not one. */
export function bytesType(t: TypeIR): BytesType | undefined {
  const optional = t.kind === "optional";
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind !== "primitive" || inner.name !== "bytes") return undefined;
  return { max: inner.max ?? 0, optional };
}
