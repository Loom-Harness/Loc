// ---------------------------------------------------------------------------
// Provenance identity + presence helpers.
//
// Pure, dependency-free (no `node:crypto`) so the browser playground
// (`web/`) can import the lowering pipeline.  `snapshotId` is a stable,
// commit-independent hash of a write-site's source location + target;
// the git commit is stamped once into the provenance snapshot envelope at
// artefact-build time, never per node.
// ---------------------------------------------------------------------------

import type { DeclaredSystemIR, ProvSite, StmtIR } from "../types/loom-ir.js";
import { walkBranchStmts } from "./if-normal-form.js";
import { type CreateBodyHost, createBodyStatements } from "./op-gates.js";

/** FNV-1a 32-bit, rendered as 8 lowercase hex chars.  Deterministic and
 *  pure — adequate for content-addressing source spans, not for crypto. */
function fnv1a(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Content-addressed id for one write-site rule snapshot: a hash of the
 *  target field, the operator and the canonical form of the rule: the assigned
 *  expression and every formula it reaches by name (`ruleClosure`,
 *  `src/language/rule-closure.ts`).  A rule that changes gets a new id; one that
 *  is only written differently keeps it, across builds and captures.  Rows store
 *  the id, so how it is computed may not change. */
export function snapshotIdFor(args: {
  type: string;
  field: string;
  op: ProvSite["op"];
  canonical: string;
}): string {
  return fnv1a(`${args.type}.${args.field} ${args.op} ${args.canonical}`);
}

/** An instrumented write-site: an assign/add/remove statement carrying a
 *  resolved provenance snapshot. */
export type ProvStmt = Extract<StmtIR, { kind: "assign" | "add" | "remove" }> & {
  prov: ProvSite;
};

/** A statement carries provenance iff it is an instrumented write-site. */
export function stmtHasProv(s: StmtIR): s is ProvStmt {
  return (s.kind === "assign" || s.kind === "add" || s.kind === "remove") && s.prov !== undefined;
}

/** The instrumented write-sites of an operation, a write in an `if` branch or a
 *  `match` arm included: a write that runs only on some paths captures its
 *  lineage on those paths.  The save's flush and the captured snapshot both read
 *  this list, so no write stamps an id the capture does not hold. */
function opProvWrites(op: { statements: readonly StmtIR[] }): ProvStmt[] {
  const writes: ProvStmt[] = [];
  for (const s of op.statements)
    walkBranchStmts(s, (n) => {
      if (stmtHasProv(n)) writes.push(n);
    });
  return writes;
}

/** Whether an operation carries provenance.  Drives the per-aggregate "needs a
 *  save + provenance-flush transaction" decision in the routes layer. */
export function opHasProvSite(op: { statements: readonly StmtIR[] }): boolean {
  return opProvWrites(op).length > 0;
}

/** The canonical create carries provenance iff its body writes a provenanced
 *  field; a field the factory fills from the input has no lineage. */
export function createHasProvSite(agg: CreateBodyHost): boolean {
  return opHasProvSite({ statements: createBodyStatements(agg) });
}

/** The instrumented write-sites of an aggregate: its operations' and its create
 *  body's. */
export function aggregateProvWrites(
  agg: CreateBodyHost & { readonly operations: readonly { statements: readonly StmtIR[] }[] },
): ProvStmt[] {
  return [...agg.operations, { statements: createBodyStatements(agg) }].flatMap(opProvWrites);
}

/** Whether an aggregate has lineage to drain. */
export function aggregateHasProvSite(agg: Parameters<typeof aggregateProvWrites>[0]): boolean {
  return aggregateProvWrites(agg).length > 0;
}

/** True iff any aggregate in the system contains an
 *  instrumented provenanced write-site.  Drives emission of the runtime
 *  SDK + the `provenance/*.json` snapshot. */
export function hasAnyProvSite(sys: DeclaredSystemIR): boolean {
  for (const mod of sys.subdomains) {
    for (const ctx of mod.contexts) {
      for (const agg of ctx.aggregates) {
        if (aggregateHasProvSite(agg)) return true;
      }
    }
  }
  return false;
}

/** True iff any aggregate (root or part) declares a `provenanced` field.
 *  Drives the persistence *machinery* — the lineage types, co-located
 *  `<field>_provenance` columns, repo projections, and wire DTO — which
 *  follows the field's existence, not whether it is ever written.  (The
 *  per-write *instrumentation* — the trace buffer, history flush, and
 *  snapshot capture — stays keyed on write-sites; see `stmtHasProv`.) */
export function contextsHaveProvenancedField(
  contexts: {
    aggregates: {
      fields: { provenanced?: boolean }[];
      parts: { fields: { provenanced?: boolean }[] }[];
    }[];
  }[],
): boolean {
  for (const ctx of contexts) {
    for (const agg of ctx.aggregates) {
      if (agg.fields.some((f) => f.provenanced)) return true;
      if (agg.parts.some((p) => p.fields.some((f) => f.provenanced))) return true;
    }
  }
  return false;
}
