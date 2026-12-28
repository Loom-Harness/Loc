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
//               framework fault; an OpenAPI document of its own that
//               describes every success answer).  Reported only.
//
// A probe that fails for a reason already filed is listed as an expected
// failure with its issue; one that passes again is a stale expectation and
// fails the gate, so a fixed hole cannot stay excused.
//
// Pure: the caller supplies the transport and the tokens (`RunEnv`).

import { type PromiseId, promiseDef } from "../ir/plan/promises.js";
import type { NotProbed, OpenApiDoc, ProbeSet, Unprobed } from "./probes.js";
import { type Exchange, type ProbeResult, type RunEnv, runProbes } from "./run.js";
import { servedDocumentGaps } from "./served-document.js";
import { type Finding, findingKey, type SweepReport, type SweepRule } from "./sweep.js";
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

/** One principal `ddd conform --suite` minted a token for. */
export interface SuitePrincipal {
  /** The claims as the model's `as { … }` clause declares them, or `null` for
   *  the identity of a block with no clause. */
  readonly declared: Readonly<Record<string, string | readonly string[] | boolean>> | null;
  /** The claims the token carries, by `user` field. */
  readonly claims: Readonly<Record<string, unknown>>;
}

export interface SuiteTest {
  readonly name: string;
  readonly verdict: "pass" | "fail" | "skip";
  readonly message?: string;
}

/** The model's `test e2e` suite, run against the server with the minted tokens. */
export interface SuiteReport {
  readonly dir: string;
  readonly principals: readonly SuitePrincipal[];
  readonly tests: readonly SuiteTest[];
  /** The suite could not be run or read (no results), which fails the gate. */
  readonly error?: string;
}

/** Where the swept routes came from.  A route in only one of the two documents
 *  is attacked like any other and named; it does not fail the gate by itself,
 *  because a foreign server owes the reference its routes, not its document. */
export interface SweptDocuments {
  /** Whether the server's own OpenAPI document was read beside the reference. */
  readonly served: boolean;
  readonly onlyServed: readonly string[];
  readonly onlyReference: readonly string[];
}

/** The attack sweep's part of the report. */
export interface SweepResult {
  /** Findings that count: none of them is an expected failure. */
  readonly findings: readonly Finding[];
  readonly expected: readonly (Finding & { readonly issue: string })[];
  /** Expected findings the sweep no longer shows: each fails the gate. */
  readonly stale: readonly ExpectedFailure[];
  /** What was attacked and what was not, or why nothing was. */
  readonly run:
    | (Pick<SweepReport, "routes" | "requests" | "notReached"> & {
        readonly notProbed: readonly string[];
        readonly documents: SweptDocuments;
      })
    | { readonly skipped: string };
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
  /** The aggregates the probes say nothing about. */
  readonly unprobed: readonly Unprobed[];
  /** The attack sweep, when it ran. */
  readonly sweep?: SweepResult;
  /** The model's own `test e2e` suite, when `--suite` ran it. */
  readonly suite?: SuiteReport;
}

/** `report` with the suite's results folded in: a failed test or a suite that
 *  could not run fails the gate. */
export function withSuite(report: GateReport, suite: SuiteReport): GateReport {
  const failed = suite.error !== undefined || suite.tests.some((t) => t.verdict === "fail");
  return { ...report, suite, verdict: failed ? "fail" : report.verdict };
}

/** The promise each sweep finding breaks. */
export const SWEEP_PROMISE = {
  tenancy: "P-1",
  row: "P-1",
  reference: "P-1",
  gate: "P-2",
  mask: "P-3",
  existence: "P-2",
} as const satisfies Record<SweepRule, PromiseId>;

/** An expected failure of the sweep names it: `sweep: mask read Emp.salary`,
 *  with the route as its entry. */
const SWEEP_PREFIX = "sweep: ";

/** `report` with the attack sweep folded in: a finding nobody expected, or an
 *  expected one that is gone, fails the gate. */
export function withSweep(
  report: GateReport,
  swept:
    | {
        readonly report: SweepReport;
        readonly unwatched: readonly string[];
        readonly documents: SweptDocuments;
      }
    | { skipped: string },
  expectations: readonly ExpectedFailure[],
): GateReport {
  const own = expectations.filter((e) => e.rule.startsWith(SWEEP_PREFIX));
  if ("skipped" in swept) {
    // Nothing was looked at, so no expectation can have gone stale either.
    const sweep = { findings: [], expected: [], stale: [], run: { skipped: swept.skipped } };
    return { ...report, sweep };
  }
  const r = swept.report;
  const matches = (f: Finding, e: ExpectedFailure) =>
    e.rule === `${SWEEP_PREFIX}${f.rule} ${f.side} ${f.subject}` &&
    (e.entry === undefined || e.entry === f.route);
  const findings: Finding[] = [];
  const expected: (Finding & { issue: string })[] = [];
  for (const f of r.findings) {
    const e = own.find((x) => matches(f, x));
    if (e) expected.push({ ...f, issue: e.issue });
    else findings.push(f);
  }
  const stale = own.filter((e) => !r.findings.some((f) => matches(f, e)));
  const sweep: SweepResult = {
    findings,
    expected,
    stale,
    run: {
      routes: r.routes,
      requests: r.requests,
      notReached: r.notReached,
      documents: swept.documents,
      notProbed: [
        ...r.notJudged,
        ...r.unmarked.map((f) => `${f}: the field carries no marker`),
        ...swept.unwatched.map((t) => `${t}: no route lists it, so a write to it goes unseen`),
      ],
    },
  };
  const failed = findings.length + stale.length > 0;
  return { ...report, sweep, verdict: failed ? "fail" : report.verdict };
}

export interface GateArgs {
  readonly set: ProbeSet;
  readonly openapi: OpenApiDoc;
  readonly env: RunEnv;
  readonly expected?: readonly ExpectedFailure[];
  /** The server's own OpenAPI document, when it serves one. */
  readonly served?: OpenApiDoc;
}

/** What a convention note about the server's own document starts with. */
export const SERVED_DOCUMENT_NOTE = "served document: ";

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
  // The sweep's own expectations are matched when it is folded in.
  const expectations = (args.expected ?? []).filter((e) => !e.rule.startsWith(SWEEP_PREFIX));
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
    ...(args.served ? servedDocumentGaps(args.served, args.openapi) : []).map(
      (gap) => `${SERVED_DOCUMENT_NOTE}${gap}`,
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
    unprobed: args.set.unprobed,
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
  if (r.sweep) lines.push(...renderSweep(r.sweep));
  if (r.suite) {
    const s = r.suite;
    for (const t of s.tests.filter((x) => x.verdict === "fail")) {
      lines.push(`FAIL suite ${t.name}${t.message ? ` — ${t.message}` : ""}`);
    }
    if (s.error) lines.push(`FAIL suite ${s.dir}: ${s.error}`);
    lines.push(
      `suite ${s.dir}: ${s.tests.filter((x) => x.verdict === "pass").length}/${s.tests.length} test(s) passed, ${s.principals.length} principal(s) minted`,
    );
    for (const p of s.principals) {
      lines.push(
        `  minted ${p.declared === null ? "(no clause)" : JSON.stringify(p.declared)} → ${JSON.stringify(p.claims)}`,
      );
    }
  }
  const t = r.tiers;
  lines.push("", ...renderUnprobed(r));
  lines.push(
    `${r.deployable}: ${r.verdict.toUpperCase()} — model ${t.model.passed}/${t.model.passed + t.model.failed}, oracle ${t.oracle.passed}/${t.oracle.passed + t.oracle.failed}, contract ${t.contract.failed} violation(s), conventions ${t.convention.failed} note(s), ${r.expected.length} expected failure(s), ${r.notProbed.length} not probed${unprobedNote(r.unprobed)}${sweepNote(r.sweep)}`,
  );
  return `${lines.join("\n")}\n`;
}

/** What a pass does not cover, said on its own ahead of the verdict. */
function renderUnprobed(r: GateReport): string[] {
  const swept = r.sweep !== undefined && !("skipped" in r.sweep.run);
  return r.unprobed.map((u) => {
    const what =
      u.what === "isolation"
        ? `no probe asks whether another tenant reaches ${u.aggregate}`
        : `no probe asks anything about ${u.aggregate} but sign-in`;
    const rest = swept ? "only the attack sweep looked at it" : "nothing else looked at it";
    return `NOT CHECKED ${what}; ${rest} — ${u.reasons.join("; ")}`;
  });
}

/** The verdict's line names them too: it may be all that is read. */
const unprobedNote = (us: readonly Unprobed[]): string =>
  us.length === 0 ? "" : `, NOT CHECKED by a probe: ${us.map((u) => u.aggregate).join(", ")}`;

function renderSweep(s: SweepResult): string[] {
  if ("skipped" in s.run) return [`sweep: not run (${s.run.skipped})`];
  const { routes, requests, notReached, notProbed, documents } = s.run;
  return [
    ...s.findings.flatMap((f) => {
      const id = SWEEP_PROMISE[f.rule];
      return [
        `FAIL ${id} ${promiseDef(id).name}`,
        `     sweep: ${findingKey(f)}`,
        `     ${f.message}`,
      ];
    }),
    ...s.stale.map(
      (e) => `FAIL stale expected failure ${e.issue} [${e.rule}]: it passes now; remove it`,
    ),
    ...s.expected.map((f) => `XFAIL sweep: ${findingKey(f)} — ${f.issue}`),
    documents.served
      ? "sweep: routes from the served document and the reference"
      : "sweep: routes from the reference document alone; the server served none of its own",
    ...documents.onlyServed.map((x) => `sweep: only in the served document ${x}`),
    ...documents.onlyReference.map((x) => `sweep: only in the reference document ${x}`),
    ...notReached.map((n) => `sweep: not reached ${n.route} (${n.why})`),
    ...notProbed.map((n) => `sweep: not probed ${n}`),
    `sweep: ${routes - notReached.length} of ${routes} route(s) attacked, ${notReached.length} not reached, ${notProbed.length} not probed, ${requests} request(s), ${s.findings.length} finding(s)`,
  ];
}

/** A sweep that did not run is said on the last line too: a PASS beside it
 *  covers the probes alone. */
function sweepNote(s: SweepResult | undefined): string {
  if (!s) return "";
  return "skipped" in s.run
    ? `, sweep: not run (${s.run.skipped})`
    : `, sweep ${s.findings.length} finding(s)`;
}
