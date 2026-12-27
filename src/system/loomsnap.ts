import type {
  AggregateIR,
  BoundedContextIR,
  DeclaredSystemIR,
  LoomModel,
  ProvSite,
  StmtIR,
  TypeIR,
} from "../ir/types/loom-ir.js";
import { hasAnyProvSite, opProvWrites } from "../ir/util/prov-id.js";
import { emissionSink } from "../util/emission-sink.js";
import type { RuleUse } from "../util/rule-use.js";

// ---------------------------------------------------------------------------
// Provenance rule-snapshot capture — the `ddd snapshot` prebuild step.
//
// Unlike the diffable `contracts/<deployable>.openapi.json` (regenerated in place every
// build), provenance snapshots are an immutable, append-only HISTORY:
// each capture writes one timestamped + GUID-named file under
// `provenance/`, never overwriting a prior one.  A capture records
// every `provenanced` write-site as a rule snapshot — the RHS expression
// structure (text + fully-resolved IR `ast`) anchored at a source span,
// plus the resolved target field — with NO runtime values.  The runtime
// trace records (generated `domain/provenance.ts`) reference these by the
// content-addressed `snapshotId`, so a deployed build can always be
// explained against the capture taken from the same code.
//
// Invoked explicitly (CLI `ddd snapshot`, or the playground capture
// action) rather than auto-emitted on `generate system`: capturing a
// snapshot version is a deliberate step, like `dotnet ef migrations add`.
// ---------------------------------------------------------------------------

export interface LoomSnapDoc {
  /** GUID identifying this capture event (one per file). */
  captureId: string;
  system: string;
  commitHash: string;
  capturedAt: string;
  snapshots: Record<string, SnapshotEntry>;
}

export interface SnapshotEntry {
  kind: "write-site";
  target: { type: string; field: string; valueType: string };
  /** `:=`, or `+=` / `-=` on a collection. */
  op: ProvSite["op"];
  expression: { text: string; ast: unknown };
  /** The formulas the expression reaches by name, each with its source: a `let`,
   *  a `function`, a `derived` field, … (`ruleClosure`).  Formulas only, never a value
   *  of a row.  Absent when it reaches none. */
  uses?: readonly RuleUse[];
  source: { path: string; span: { start: number; end: number } };
}

/** Build the snapshot document for one system. */
export function buildLoomSnap(
  sys: DeclaredSystemIR,
  envelope: { captureId: string; commitHash: string; capturedAt: string },
): LoomSnapDoc {
  const doc: LoomSnapDoc = {
    captureId: envelope.captureId,
    system: sys.name,
    commitHash: envelope.commitHash,
    capturedAt: envelope.capturedAt,
    snapshots: {},
  };
  for (const m of sys.subdomains) {
    for (const ctx of m.contexts) collectContext(ctx, doc);
  }
  return doc;
}

function collectContext(ctx: BoundedContextIR, doc: LoomSnapDoc): void {
  for (const agg of ctx.aggregates) {
    for (const op of agg.operations) {
      for (const s of opProvWrites(op)) addEntry(doc, agg, s.prov, s);
    }
  }
}

function addEntry(
  doc: LoomSnapDoc,
  agg: AggregateIR,
  prov: ProvSite,
  stmt: Extract<StmtIR, { kind: "assign" | "add" | "remove" }>,
): void {
  const field = agg.fields.find((f) => f.name === prov.target.field);
  doc.snapshots[prov.snapshotId] = {
    kind: "write-site",
    target: {
      type: prov.target.type,
      field: prov.target.field,
      valueType: field ? typeName(field.type) : "unknown",
    },
    op: prov.op,
    expression: { text: prov.exprText, ast: stmt.value },
    ...(prov.uses.length > 0 ? { uses: prov.uses } : {}),
    source: prov.source,
  };
}

function typeName(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "id":
      return `${t.targetName} id`;
    case "enum":
    case "valueobject":
    case "entity":
      return t.name;
    case "array":
      return `${typeName(t.element)}[]`;
    case "optional":
      return `${typeName(t.inner)}?`;
    case "action":
    case "slot":
      return "slot";
    case "genericInstance":
      return `${typeName(t.arg)} ${t.ctor}`;
    case "union":
      return t.variants.map(typeName).join(" or ");
    case "none":
      return "none";
  }
}

/**
 * Capture a snapshot file for every system that has at least one written
 * `provenanced` field.  Returns `relative path → content`; the path is a
 * fresh immutable `provenance/<timestamp>-<guid>.json` per
 * system.  Shared by the CLI `snapshot` command and the playground.
 *
 * `commitHash` labels the capture envelope; the host resolves it (the CLI
 * from git) and passes it in, so capture stays a pure function of its inputs.
 * Absent → `"uncommitted"`.  `snapshotId` is content-addressed and independent
 * of it.
 */
export function captureSnapshots(
  loom: LoomModel,
  options: { commitHash?: string } = {},
): Map<string, string> {
  const out = emissionSink("system/loomsnap");
  const commitHash = options.commitHash || "uncommitted";
  const capturedAt = new Date().toISOString();
  const stamp = compactStamp(capturedAt);
  for (const sys of loom.systems) {
    if (!hasAnyProvSite(sys)) continue;
    const captureId = newGuid();
    const doc = buildLoomSnap(sys, { captureId, commitHash, capturedAt });
    out.set(`provenance/${stamp}-${captureId}.json`, JSON.stringify(doc, null, 2) + "\n");
  }
  return out;
}

/** ISO timestamp → filesystem-safe compact form, e.g. `20260522T101500Z`. */
function compactStamp(iso: string): string {
  return iso.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** Browser- and Node-safe UUID (Web Crypto in workers, `crypto` global in
 *  Node 19+).  Falls back to a timestamp-seeded id if unavailable. */
function newGuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `nocrypto-${Date.now().toString(16)}-${Math.floor(Math.random() * 1e9).toString(16)}`;
}
