// ---------------------------------------------------------------------------
// Shared provenance leaf-collection for the statement renderers.
//
// A `provenanced` field write (provenance.md) snapshots the leaf inputs of
// its RHS *before* the write fires, so the recorded `ProvLineage` captures the
// values that produced the result.  `collectLeaves` walks the RHS expression
// tree and returns the `{ path, value }` pairs to snapshot; `leafPath` renders
// the dotted source-side path of a member-access chain.
//
// Both were hand-copied verbatim across the four imperative backends'
// `render-stmt.ts` (`typescript` / `dotnet` / `java` / `python`) — `leafPath`
// byte-identical, `collectLeaves` identical apart from the inner
// expression-render call.  That call is the only per-backend divergence, so it
// is lifted to a `render` parameter: each backend passes its own
// `renderXExpr` (closing over its render context where one is threaded).  Which
// inputs are recorded is `lineageInputs`' (`src/ir/util/lineage-inputs.ts`),
// which the check on what a lineage may show asks too.
//
// Elixir's `collectVanillaLeaves` is a thin wrapper over the same function, so
// all five backends record the same leaf paths.
//
// `provTempNames` + `wrapProvCapture` below are the second half of the same
// convergence: the four backends' provenance wraps agree on the `__prov_<i>` /
// `__lin_<i>` temp names and on the ORDER — snapshot the leaf inputs BEFORE the
// write, build the lineage and route it to both sinks AFTER — and diverge only
// in the four rendered lines and in their entry guards.  The order is the
// load-bearing part (a self-referential `x := x + n` must record the PRE-write
// value), so it lives here rather than being restated four times.
// ---------------------------------------------------------------------------

import type { ExprIR, FunctionIR, TypeIR } from "../../ir/types/loom-ir.js";
import { lineageInputs } from "../../ir/util/lineage-inputs.js";

/** One snapshotted leaf input of a provenanced write's RHS. */
export interface ProvLeaf {
  /** Dotted source-side path (`line.price`) recorded in the lineage. */
  path: string;
  /** The leaf value rendered as target-language source. */
  value: string;
  /** The leaf's declared type, so a backend can write it in the lineage
   *  encoding the `Codec` fact names (`lineageUsesWire`). */
  type?: TypeIR;
}

/** Dotted source-side path for a member-access chain (e.g. `line.price`). */
function leafPath(e: ExprIR): string {
  if (e.kind === "ref") return e.name;
  if (e.kind === "this") return "this";
  if (e.kind === "member") return `${leafPath(e.receiver)}.${e.member}`;
  return "<expr>";
}

/** The `{ path, value }` pairs a provenanced write snapshots before it fires:
 *  one per recorded input (`lineageInputs`).  `render` renders an input as
 *  target-language source, the sole per-backend divergence. */
export function collectLeaves(
  e: ExprIR,
  render: (e: ExprIR) => string,
  out: ProvLeaf[] = [],
  functionOf?: (name: string) => FunctionIR | undefined,
): ProvLeaf[] {
  // Without a lookup the record lists what the rule names and follows no call.
  for (const x of lineageInputs(e, functionOf ?? (() => undefined))) {
    const type = x.kind === "ref" ? x.type : x.kind === "member" ? x.memberType : undefined;
    out.push({ path: leafPath(x), value: render(x), type });
  }
  return out;
}

/** The temp names a provenanced write binds at statement index `i` — the
 *  snapshot array (`__prov_<i>`) and the built lineage (`__lin_<i>`).  Shared so
 *  the convention has one home; the `<i>` itself comes from the backend's
 *  `StmtIndex.prov` (see `StmtIndexing` — node/.NET/java number positionally,
 *  python per-kind). */
export function provTempNames(index: number): { tmp: string; lin: string } {
  return { tmp: `__prov_${index}`, lin: `__lin_${index}` };
}

/** The four backend-rendered lines a provenance wrap splices around the write. */
export interface ProvCaptureLines {
  /** Binds `__prov_<i>` to the snapshotted leaf inputs — emitted BEFORE the write. */
  snapshot: string;
  /** Binds `__lin_<i>` to the built `ProvLineage` — AFTER the write, so
   *  `computedValue` reads the post-write value. */
  lineage: string;
  /** Writes `__lin_<i>` to the co-located per-field lineage slot on the root. */
  colocated: string;
  /** Pushes `__lin_<i>` onto the per-instance / per-request history buffer. */
  sink: string;
}

/** Splice a provenance capture around an already-rendered write statement.
 *  Owns only the ORDER (snapshot → write → lineage → both sinks); the entry
 *  guards stay per-backend because they genuinely differ — see the
 *  `withTrace` / `withProvCapture` / `withProv` call sites. */
export function wrapProvCapture(base: string, l: ProvCaptureLines): string {
  return [l.snapshot, base, l.lineage, l.colocated, l.sink].join("\n");
}

/** Shift an already-rendered statement block one nesting level deeper.
 *
 *  The `if` spine renders a branch body with the SAME leaf table as its parent
 *  (each table closes over its own base indent rather than taking one), so the
 *  branch arrives at the parent's indent and the leaf shifts it here.  Blank
 *  lines stay blank — trailing whitespace on an empty line is noise in every
 *  target language. */
export function indentNested(block: string, unit: string): string {
  if (block === "") return block;
  return block
    .split("\n")
    .map((l) => (l.length > 0 ? unit + l : l))
    .join("\n");
}
