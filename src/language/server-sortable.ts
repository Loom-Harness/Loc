import type { Property } from "./generated/ast.js";

/** The AST-side twin of `sortableFields` (src/ir/util/sortable-fields.ts) —
 *  the server's `?sort=` whitelist, which nothing that runs on the AST can import (it
 *  reads the enriched IR wire shape).  A declared property is
 *  sortable iff it is a single orderable root column the read surface shows:
 *  a required, non-array primitive or enum, not `provenanced` (the wire carries
 *  a `{ value, lineage }` object), not the `token` access (`rowVersion`), not
 *  `secret`/`internal`, and not `mask unless` (ordering would leak the hidden
 *  value).  `test/macro/scaffold-sortable-allowlist.test.ts` pins the two lists
 *  equal over one aggregate exercising every exclusion. */
export function serverSortable(p: Property): boolean {
  if (p.access === "token" || p.access === "secret" || p.access === "internal") return false;
  if (p.maskUnless || p.provenanced) return false;
  const t = p.type;
  if (t.array || t.optional || t.alternatives.length > 0 || t.ctors.length > 0) return false;
  if (t.base.$type === "PrimitiveType") return true;
  return t.base.$type === "NamedType" && t.base.target.ref?.$type === "EnumDecl";
}
