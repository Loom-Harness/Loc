// The DOMAIN-side naming rule for a provenanced field's lineage sibling on the
// Hono/TS backend.
//
// In memory and in storage the pair stays SPLIT — a typed value property plus a
// `<field>Provenance` row key / `ProvLineage | null` getter (see
// `emit/aggregate.ts`, `emit/schema.ts`).  Only the WIRE folds them into the
// `Provenanced<T>` carrier, and the serializer that does the folding
// (`repository-wire-builder.ts`) has to name the sibling the declarer named it.
// One rule, one file, so the getter and its reader cannot drift.

import { nestedKey } from "../../util/naming.js";

/** `total` → `totalProvenance`.  Works on a bare field name and on a member
 *  expression alike (`o.total` → `o.totalProvenance`). */
export function tsProvSibling(valueNameOrExpr: string): string {
  // A name whose joined form would snake-case to another column keeps them apart.
  const at = valueNameOrExpr.lastIndexOf(".") + 1;
  return valueNameOrExpr.slice(0, at) + nestedKey(valueNameOrExpr.slice(at), "provenance");
}
