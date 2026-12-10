// The conformance join: `ddd conform --json` results onto the promise
// requirements and the user requirements.
//
//   - Each promise a model uses is a built-in requirement.  Its verdict comes
//     from the probes that prove it: VERIFIED if all pass, FAILING if any
//     fails, UNTESTED when none ran, UNPROVED when the register has no probe
//     for it (never a failure).
//   - A failing probe marks FAILING every user requirement whose
//     `solution … entitles` covers the probed element (or its aggregate or
//     context).  A passing probe never makes a requirement VERIFIED: only its
//     tests do.
//
// Pure: no fs, no Langium.

import { type ProbeSubject, requirementsForProbe } from "../ir/plan/probe-requirements.js";
import { isProved, type PromiseId, promisesUsed } from "../ir/plan/promises.js";
import type { LoomModel, VerificationIR } from "../ir/types/loom-ir.js";

/** The slice of a conformance probe result the join reads. */
export interface ConformProbe {
  readonly id: string;
  readonly promise?: PromiseId;
  readonly subject?: ProbeSubject;
  readonly verdict: "pass" | "fail" | "error";
}

/** Read the probe results out of a `ddd conform --json` report.  Throws on a
 *  document that is not one. */
export function readConformReport(raw: unknown): ConformProbe[] {
  const results = (raw as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) {
    throw new Error('expected a `ddd conform --json` report with a top-level "results" array');
  }
  return results.map((r, i) => {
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
    const failing = own.filter((x) => x.verdict !== "pass").map((x) => x.id);
    promises[p.id] = {
      verdict: failing.length > 0 ? "FAILING" : own.length > 0 ? "VERIFIED" : "UNTESTED",
      probes: own.length,
      failingProbes: failing,
    };
  }

  const requirements: VerificationIR["requirements"] = {};
  for (const [id, r] of Object.entries(v.requirements)) requirements[id] = { ...r };
  for (const probe of probes ?? []) {
    if (probe.verdict === "pass" || !probe.subject) continue;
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
