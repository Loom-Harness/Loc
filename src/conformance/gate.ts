// The conformance gate: the probes and the wire-contract check run against one
// server, folded into one report with a verdict per tier.
//
//   model       the model's own rules — tenancy, references, `requires`
//               gates, deny-by-default, invariants, masks, authentication.
//               Binding.
//   oracle      behaviour beyond the model the owner made binding:
//               optimistic concurrency (`If-Match` / `ETag`) and merge-patch
//               updates.  Binding.
//   contract    every answer against the reference OpenAPI document: a
//               declared status, a body matching its schema.  Binding.
//   convention  Loom conventions a foreign server need not follow (the
//               problem `code` naming the rule, a problem `code` on a
//               framework fault).  Reported only.
//
// A probe that fails for a reason already filed is listed as an expected
// failure with its issue; one that passes again is a stale expectation and
// fails the gate, so a fixed hole cannot stay excused.
//
// Pure: the caller supplies the transport and the tokens (`RunEnv`).

import { promiseDef } from "../ir/plan/promises.js";
import type { NotProbed, OpenApiDoc, ProbeSet } from "./probes.js";
import { type Exchange, type ProbeResult, type RunEnv, runProbes } from "./run.js";
import { checkExchange, type WireViolation } from "./wire.js";

/** A probe known to fail, and the issue that tracks it. */
export interface ExpectedFailure {
  /** The failing probe's rule statement, exactly. */
  readonly rule: string;
  /** The entry it runs against (`POST /api/x`); every entry when absent. */
  readonly entry?: string;
  /** The issue that tracks the hole, e.g. `#123`. */
  readonly issue: string;
}

export type Tier = "model" | "oracle" | "contract" | "convention";

export interface TierSummary {
  readonly passed: number;
  readonly failed: number;
  readonly binding: boolean;
}

export interface GateReport {
  readonly deployable: string;
  readonly verdict: "pass" | "fail";
  readonly tiers: Readonly<Record<Tier, TierSummary>>;
  readonly results: readonly ProbeResult[];
  /** Results that failed as an `ExpectedFailure` says, with its issue. */
  readonly expected: readonly (ProbeResult & { readonly issue: string })[];
  /** Expected failures that passed or never ran: each fails the gate. */
  readonly stale: readonly ExpectedFailure[];
  readonly wire: readonly WireViolation[];
  /** Convention findings, reported only. */
  readonly conventions: readonly string[];
  readonly notProbed: readonly NotProbed[];
}

export interface GateArgs {
  readonly set: ProbeSet;
  readonly openapi: OpenApiDoc;
  readonly env: RunEnv;
  readonly expected?: readonly ExpectedFailure[];
}

export async function runGate(args: GateArgs): Promise<GateReport> {
  const exchanges: Exchange[] = [];
  const env: RunEnv = {
    ...args.env,
    observe: (x) => {
      exchanges.push(x);
      args.env.observe?.(x);
    },
  };
  const results = await runProbes(args.set, env);
  const expectations = args.expected ?? [];
  const matches = (r: ProbeResult, e: ExpectedFailure) =>
    r.rule.statement === e.rule && (e.entry === undefined || e.entry === r.entry);
  const expected: (ProbeResult & { issue: string })[] = [];
  const counted: ProbeResult[] = [];
  for (const r of results) {
    const e = r.verdict !== "pass" ? expectations.find((x) => matches(r, x)) : undefined;
    if (e) expected.push({ ...r, issue: e.issue });
    else counted.push(r);
  }
  const stale = expectations.filter(
    (e) => !results.some((r) => matches(r, e) && r.verdict !== "pass"),
  );
  // A probe that failed as expected is excused whole: its exchanges are not
  // judged by the wire tier either.
  const excused = new Set(expected.map((r) => r.id));
  const wire = exchanges
    .filter((x) => !excused.has(x.probe))
    .flatMap((x) => checkExchange(args.openapi, x));
  const conventions = [
    ...counted.flatMap((r) =>
      r.failures
        .filter((f) => f.tier === "convention")
        .map((f) => `${r.id} [${r.rule.statement}] ${f.message}`),
    ),
    ...exchanges
      .filter((x) => x.status >= 400 && !(x.headers["content-type"] ?? "").includes("problem+json"))
      .map(
        (x) =>
          `${x.probe} ${x.method} ${x.path}: a ${x.status} that is not application/problem+json`,
      ),
  ];
  const summary = (tier: "model" | "oracle"): TierSummary => {
    const own = counted.filter((r) => r.tier === tier);
    return {
      passed: own.filter((r) => r.verdict === "pass").length,
      failed: own.filter((r) => r.verdict !== "pass").length,
      binding: true,
    };
  };
  const tiers: Record<Tier, TierSummary> = {
    model: summary("model"),
    oracle: summary("oracle"),
    contract: {
      passed:
        exchanges.length - new Set(wire.map((w) => `${w.probe}|${w.operation}|${w.status}`)).size,
      failed: wire.length,
      binding: true,
    },
    convention: { passed: 0, failed: conventions.length, binding: false },
  };
  const verdict =
    tiers.model.failed + tiers.oracle.failed + tiers.contract.failed + stale.length === 0
      ? "pass"
      : "fail";
  return {
    deployable: args.set.deployable,
    verdict,
    tiers,
    results,
    expected,
    stale,
    wire,
    conventions,
    notProbed: args.set.notProbed,
  };
}

/** The report as text: failures first, each naming the promise it breaks. */
export function renderGateReport(r: GateReport): string {
  const lines: string[] = [];
  const failed = r.results.filter(
    (x) => x.verdict !== "pass" && !r.expected.some((e) => e.id === x.id),
  );
  for (const x of failed) {
    // A proved promise is named alone; the probe, its entry and the rule
    // follow as detail.  An oracle probe outside the register names its rule.
    if (x.promise) {
      lines.push(`FAIL ${x.promise} ${promiseDef(x.promise).name}`);
      lines.push(`     ${x.id} [${x.rule.statement}] ${x.entry} — ${x.title}`);
    } else {
      lines.push(`FAIL ${x.id} [${x.rule.statement}] ${x.entry} — ${x.title}`);
    }
    for (const f of x.failures.filter((f) => f.tier !== "convention"))
      lines.push(`     ${f.message}`);
  }
  for (const w of r.wire)
    lines.push(`FAIL contract ${w.probe} ${w.operation} → ${w.status}: ${w.message}`);
  for (const s of r.stale) {
    lines.push(
      `FAIL stale expected failure ${s.issue} [${s.rule}]${s.entry ? ` ${s.entry}` : ""}: it passes now; remove it`,
    );
  }
  for (const e of r.expected)
    lines.push(`XFAIL ${e.id} [${e.rule.statement}] ${e.entry} — ${e.issue}`);
  for (const c of r.conventions) lines.push(`note convention ${c}`);
  for (const n of r.notProbed)
    lines.push(`not probed ${n.entry}: ${n.rule.statement} — ${n.reason}`);
  const t = r.tiers;
  lines.push(
    "",
    `${r.deployable}: ${r.verdict.toUpperCase()} — model ${t.model.passed}/${t.model.passed + t.model.failed}, oracle ${t.oracle.passed}/${t.oracle.passed + t.oracle.failed}, contract ${t.contract.failed} violation(s), conventions ${t.convention.failed} note(s), ${r.expected.length} expected failure(s), ${r.notProbed.length} not probed`,
  );
  return `${lines.join("\n")}\n`;
}
