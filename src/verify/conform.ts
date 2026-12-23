// The conformance join: `ddd conform --json` results onto the promise
// requirements and the user requirements.
//
//   - Each promise a model uses is a built-in requirement.  Its verdict comes
//     from the probes that prove it: VERIFIED if all pass, FAILING if any
//     fails, UNTESTED when none ran or the attack sweep did not, UNPROVED when the register has no probe
//     for it (never a failure).
//   - A failing probe marks FAILING every user requirement whose
//     `solution … entitles` covers the probed element (or its aggregate or
//     context).  A passing probe never makes a requirement VERIFIED: only its
//     tests do.
//
// Pure: no fs, no Langium.

import { SWEEP_PROMISE, type SweepResult } from "../conformance/gate.js";
import { type Finding, findingKey } from "../conformance/sweep.js";
import { type ProbeSubject, requirementsForProbe } from "../ir/plan/probe-requirements.js";
import { isProved, type PromiseId, promisesUsed } from "../ir/plan/promises.js";
import type { LoomModel, VerificationIR } from "../ir/types/loom-ir.js";

/** The slice of a conformance probe result the join reads. */
export interface ConformProbe {
  readonly id: string;
  readonly promise?: PromiseId;
  readonly subject?: ProbeSubject;
  /** `not-run`: the attack sweep, which covers what the probes do not, did not
   *  run on this server. */
  readonly verdict: "pass" | "fail" | "error" | "not-run";
  /** Why it did not run. */
  readonly reason?: string;
}

/** Read the probe results out of a `ddd conform --json` report.  Throws on a
 *  document that is not one. */
export function readConformReport(raw: unknown): ConformProbe[] {
  const results = (raw as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) {
    throw new Error('expected a `ddd conform --json` report with a top-level "results" array');
  }
  const probes = results.map((r, i) => {
    const e = r as Partial<ConformProbe> | null;
    if (
      !e ||
      typeof e.id !== "string" ||
      !["pass", "fail", "error"].includes(e.verdict as string)
    ) {
      throw new Error(`results[${i}] is not a probe result (needs "id" and "verdict")`);
    }
    return e as ConformProbe;
  });
  return [...probes, ...sweepResults((raw as { sweep?: SweepResult }).sweep)];
}

/** The sweep's findings as failing probes of the promise each breaks.  A sweep
 *  that did not run leaves its promises without the evidence it would give. */
function sweepResults(sweep: SweepResult | undefined): ConformProbe[] {
  if (!sweep) return [];
  if ("skipped" in sweep.run) {
    const reason = sweep.run.skipped;
    return [...new Set(Object.values(SWEEP_PROMISE))].map((promise) => ({
      id: "sweep",
      promise,
      verdict: "not-run",
      reason,
    }));
  }
  return [...sweep.findings, ...sweep.expected].map((f: Finding) => ({
    id: `sweep: ${findingKey(f)}`,
    promise: SWEEP_PROMISE[f.rule],
    verdict: "fail",
  }));
}

/** Join `probes` (absent when no report was given) onto `v`.  Returns a new
 *  document; `v` is not changed. */
export function joinConform(
  loom: LoomModel,
  v: VerificationIR,
  probes: readonly ConformProbe[] | undefined,
): VerificationIR {
  const promises: NonNullable<VerificationIR["promises"]> = {};
  for (const p of promisesUsed(loom)) {
    if (!isProved(p)) {
      promises[p.id] = { verdict: "UNPROVED", probes: 0, failingProbes: [] };
      continue;
    }
    const own = (probes ?? []).filter((x) => x.promise === p.id);
    const ran = own.filter((x) => x.verdict !== "not-run");
    const failing = ran.filter((x) => x.verdict !== "pass").map((x) => x.id);
    const notRun = own.find((x) => x.verdict === "not-run")?.reason;
    const verified = ran.length > 0 && notRun === undefined;
    promises[p.id] = {
      verdict: failing.length > 0 ? "FAILING" : verified ? "VERIFIED" : "UNTESTED",
      probes: ran.length,
      failingProbes: failing,
      ...(notRun !== undefined ? { sweepNotRun: notRun } : {}),
    };
  }

  const requirements: VerificationIR["requirements"] = {};
  for (const [id, r] of Object.entries(v.requirements)) requirements[id] = { ...r };
  for (const probe of probes ?? []) {
    if (probe.verdict === "pass" || probe.verdict === "not-run" || !probe.subject) continue;
    for (const id of requirementsForProbe(loom, probe.subject)) {
      const r = requirements[id];
      if (!r) continue;
      r.verdict = "FAILING";
      r.failingProbes = [...(r.failingProbes ?? []), probe.id];
    }
  }

  const count = (verdict: string): number =>
    Object.values(requirements).filter((r) => r.verdict === verdict).length;
  return {
    ...v,
    requirements,
    promises,
    summary: {
      ...v.summary,
      verified: count("VERIFIED"),
      failing: count("FAILING"),
      untested: count("UNTESTED"),
      unverified: count("UNVERIFIED"),
    },
  };
}
