// The generated drizzle read-scope helpers — `db/read-scopes.ts`.
//
// Drizzle has no global query filter and no discriminator mapping, so without
// a helper every statement over an aggregate's rows spells its `kind` scope and
// its capability / tenancy / deny predicates by hand (the same predicate at
// ~8 sites per repository, and a site that forgets one serves the rows the
// others hide).  Each aggregate with any read restriction gets ONE function
// here, rendered from the read-scope fact (`src/ir/enrich/read-scope.ts`):
//
//   export function forkliftScope(use: ScopeUse = {}): SQL | undefined {
//     if (use.write) return eq(schema.equipments.kind, "Forklift");
//     return and(
//       eq(schema.equipments.kind, "Forklift"),
//       drops(use, "archivable") ? undefined : not(eq(schema.equipments.archived, true)),
//     );
//   }
//
// and every repository read AND write site, the polymorphic base readers and
// the query-time projection routes call it (`repository-find-predicate.ts`
// decides which call a site makes).  `ignoring` is the read's `ignoring`
// clause — only a capability-contributed restriction is droppable; the `kind`
// scope, a `deny` carve-out and a bare `filter` never are.  `write` is a
// write site: the `kind` scope alone, because a write is scoped by the type
// mapping, not by a read restriction.  A scope that compares with the user is
// called with `by`, the caller whose rows are read; its type asks for it, so a
// read that names nobody does not compile.
//
// A tenant-scoped event stream (`stream-tenancy.ts`) gets a `<agg>StreamScope`
// helper too: its tenancy restrictions over the context event log's tenant
// metadata columns, called by every stream load of its repository.
//
// A TPH ROOT (the abstract base of a `sharedTable` hierarchy) gets one too: its
// own restrictions plus each concrete's own, hosted on the root and guarded by
// the concrete's discriminator, which is what a polymorphic read of the
// hierarchy applies.

import { polymorphicReadFor } from "../../ir/enrich/read-scope.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { lines } from "../../util/code-builder.js";
import { tsImportSlot } from "../_imports/ts.js";
import { barrel } from "./layout.js";
import {
  aggregateHasReadScope,
  type DrizzleScopeConjunct,
  drizzleScopeConjuncts,
  drizzleScopeFnName,
  drizzleStreamScopeConjuncts,
  drizzleStreamScopeFnName,
  SCOPE_USER,
} from "./repository-find-predicate.js";
import { T, TT } from "./ts-symbols.js";

/** One aggregate whose repository (or base reader) calls a scope helper.
 *  `stream` marks a tenant-scoped event stream: its helper is
 *  `<agg>StreamScope`, over the context's event log. */
export interface ReadScopeSpec {
  agg: EnrichedAggregateIR;
  ctx: EnrichedBoundedContextIR;
  stream?: boolean;
}

/** Whether `agg` gets a helper: a drizzle SQL read home (the caller filters out
 *  the shapes that evaluate in-process) with at least one restriction. */
export function wantsReadScope(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): boolean {
  if (agg.isAbstract) {
    const read = polymorphicReadFor(agg, ctx.aggregates);
    return read?.layout === "sharedTable" && aggregateHasReadScope(agg, ctx);
  }
  return aggregateHasReadScope(agg, ctx);
}

/** Whether a conjunct reads the site's `use`. */
const readsUse = (term: string): boolean =>
  term.includes("drops(use,") || term.includes(SCOPE_USER);

/** `drops(use, "<cap>") ? undefined : <expr>` for a droppable conjunct, else `<expr>`. */
function guard(c: DrizzleScopeConjunct): string {
  return c.capability !== undefined
    ? `drops(use, ${JSON.stringify(c.capability)}) ? undefined : ${c.expr}`
    : c.expr;
}

/** The parameter of a scope helper whose conjuncts are `terms`.  One that compares with
 *  the user requires its caller, except of a write, which takes the `kind` scope alone. */
function scopeParam(terms: readonly string[], kind: string | null): string {
  if (terms.some((t) => t.includes(SCOPE_USER)))
    return `use: ${kind !== null ? "{ write: true } | " : ""}ReadBy`;
  return `${kind !== null || terms.some(readsUse) ? "use" : "_use"}: ScopeUse = {}`;
}

/** The stream scope of a tenant-scoped event stream: its tenancy
 *  restrictions over the event log's metadata columns. */
function renderStreamScopeFn(spec: ReadScopeSpec): string {
  const { agg, ctx } = spec;
  const terms = drizzleStreamScopeConjuncts(agg, ctx).map(guard);
  return lines(
    `/** The stream scope of ${agg.name}: its tenancy restrictions over the stream's tenant metadata. */`,
    `export function ${drizzleStreamScopeFnName(agg)}(${scopeParam(terms, null)}): ${TT.SQL} | undefined {`,
    `  return ${T.and}(`,
    ...terms.map((t) => `    ${t},`),
    `  );`,
    `}`,
  );
}

function renderScopeFn(spec: ReadScopeSpec): string {
  if (spec.stream) return renderStreamScopeFn(spec);
  const { agg, ctx } = spec;
  const { kind, filters, guarded } = drizzleScopeConjuncts(agg, ctx);
  const terms = [...(kind ? [kind] : []), ...filters.map(guard), ...guarded.map(guard)];
  const who = agg.isAbstract
    ? `the polymorphic read of ${agg.name}: its own restrictions and each subtype's, kind-guarded`
    : `a read of ${agg.name}`;
  const body = lines(
    `export function ${drizzleScopeFnName(agg)}(${scopeParam(terms, kind)}): ${TT.SQL} | undefined {`,
    ...(kind ? [`  if (use.write) return ${kind};`] : []),
    `  return ${T.and}(`,
    ...terms.map((t) => `    ${t},`),
    `  );`,
    `}`,
  );
  return lines(`/** The read scope of ${who}. */`, body);
}

/** One context's read-scope helpers, or null when none of its aggregates has
 *  a scope. */
export function renderReadScopesFile(specs: readonly ReadScopeSpec[]): string | null {
  if (specs.length === 0) return null;
  const fns = specs.map(renderScopeFn);
  const asksUser = fns.some((f) => f.includes(SCOPE_USER));
  const typeDecl = lines(
    "/** How a site uses a scope helper: a read's `ignoring` clause, or a write site",
    " *  (the `kind` scope alone — a write is scoped by the type mapping, not by a read",
    " *  restriction). */",
    `export type ScopeUse = { ignoring?: "*" | readonly string[]; write?: boolean };`,
  );
  const readByDecl = lines(
    "/** A read through a scope that compares with the user: `by` is the caller whose rows it reads. */",
    `type ReadBy = { ignoring?: "*" | readonly string[]; write?: false; by: Parameters<typeof ${T.userOf}>[0] };`,
  );
  const whoseDecl = lines(
    "/** The user a scope compares with: the one of the caller it is given. */",
    `const whose = (use: ReadBy): ${TT.User} => ${T.userOf}(use.by);`,
  );
  const dropsDecl = lines(
    "/** True when the read's `ignoring` clause drops the restriction a capability contributed. */",
    `const drops = (use: ScopeUse, capability: string): boolean =>`,
    `  use.ignoring === "*" || (use.ignoring?.includes(capability) ?? false);`,
  );
  const usesDrops = fns.some((f) => f.includes("drops(use,"));
  const used = [
    typeDecl,
    ...(asksUser ? [readByDecl] : []),
    ...(usesDrops ? [dropsDecl] : []),
    ...(asksUser ? [whoseDecl] : []),
    ...fns,
  ].join("\n\n");
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    tsImportSlot("drizzle-orm"),
    tsImportSlot(barrel("schema")),
    "",
    used,
    "",
  );
}
