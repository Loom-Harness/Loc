// The probe census: every entry kind, gate rung, mask point and row-scope
// route the plan can produce has a probe decision, and every decision that
// promises a probe is reached on the corpus.
//
//   - completeness: `ENTRY_KIND_PROBES`, `GATE_STEP_PROBES`,
//     `MASK_POINT_PROBES` and `ROW_SCOPE_VIA_PROBES` are typed by the plan's
//     own unions (`satisfies Record<…>`), so a new kind does not compile
//     without a decision; this suite also pins the key sets at runtime;
//   - agreement: an entry whose ladder carries a rung, or whose answer carries
//     a mask point, that the tables say is probed must have an entry kind that
//     probes it — or be listed in `UNPROBED_ON_KIND` with the reason;
//   - reach: over the corpus fixtures with authentication or tenancy, the
//     generator runs without throwing, every rule kind is probed somewhere,
//     and the rules it could not derive stay under a ratcheted ceiling.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENTRY_KIND_PROBES,
  familiesOf,
  GATE_STEP_PROBES,
  MASK_POINT_PROBES,
  type ProbeFamily,
  ROW_SCOPE_VIA_PROBES,
  type RuleKind,
} from "../../src/conformance/probes.js";
import { ENTRY_KINDS, entrySurface, httpEntries } from "../../src/ir/plan/entry-surface.js";
import { GATE_STEPS } from "../../src/ir/plan/gate-ladder.js";
import { expectReach } from "../_helpers/census-reach.js";
import { diffLineFiles, writeLineFiles } from "../_helpers/line-files.js";
import { loadFixture, probesOf } from "./_load.js";

const CORPUS = join(__dirname, "..", "fixtures", "corpus");

/** Entry kinds that carry a rung or mask point the gate does not probe on
 *  them yet, with the reason.  Ratchets: a stale entry fails. */
const UNPROBED_ON_KIND: Record<string, string> = {
  "workflowStart/mask":
    "a workflow's answer is its own return value; masks are probed on the reads (#6380)",
  "workflowStart/invariant":
    "a workflow body's `requires` (its own, a read gate, a `remove`'s destroy gate) is not probed by the gate; the fixture's `test e2e` and `authzLadder` drive it",
  "explicitRoute/mask":
    "a handler's answer is its own return value; masks are probed on the reads (#6380)",
  "operation/mask":
    "an operation answering its own aggregate redacts it; masks are probed on the reads (#6380), " +
    "and `mask-handler-results` drives the operation's answer",
  "gateProbe/requires":
    "a `can_<op>` probe folds its gates into `{ allowed }`; covered by the operation's own probe",
  "projectionList/tenancy-floor":
    "a projection read loads its own rows; it is leak-scanned instead",
  "projectionGet/tenancy-floor": "a projection read loads its own rows; it is leak-scanned instead",
  "queryProjection/tenancy-floor":
    "a projection read loads its own rows; it is leak-scanned instead",
  "explicitRoute/invariant":
    "a handler's writes check the aggregate's invariants in its body; they are probed on the aggregate's own create and update",
};

/** Rule kinds no corpus fixture reaches, with where they are proved. */
const UNREACHED_IN_CORPUS: Partial<Record<RuleKind, string>> = {};

/** Every rule kind a probe can carry, and whether the corpus reaches it. */
const RULE_KINDS: readonly RuleKind[] = [
  "authn",
  "tenancy",
  "reference",
  "requires",
  "deny-by-default",
  "invariant",
  "mask",
  "concurrency",
  "merge-patch",
];

/** The rules the generator cannot derive, one file per fixture and one sorted
 *  line per rule with its reason.  A file per fixture, so that changes to
 *  different fixtures never conflict.  The files are exact: a new rule, a
 *  drained one and a changed reason each fail until the file says so.  Rewrite
 *  them with `LOOM_NOT_PROBED_UPDATE=1`. */
const NOT_PROBED = join(__dirname, "probe-census.not-probed");

describe("probe decision tables", () => {
  it("decide every entry kind, gate rung, mask point and row-scope route", () => {
    expect(Object.keys(ENTRY_KIND_PROBES).sort()).toEqual(Object.keys(ENTRY_KINDS).sort());
    expect(Object.keys(GATE_STEP_PROBES).sort()).toEqual([...GATE_STEPS].sort());
    expect(Object.keys(MASK_POINT_PROBES).sort()).toEqual(
      [
        "eventFrame",
        "history",
        "projectionJoin",
        "projectionRows",
        "projectionSource",
        "response",
        "workflowInstance",
      ].sort(),
    );
    expect(Object.keys(ROW_SCOPE_VIA_PROBES).sort()).toEqual(
      ["body", "fileHolder", "projectionJoin", "projectionSource", "route"].sort(),
    );
  });

  it("give every unprobed decision its reason", () => {
    for (const table of [
      ENTRY_KIND_PROBES,
      GATE_STEP_PROBES,
      MASK_POINT_PROBES,
      ROW_SCOPE_VIA_PROBES,
    ]) {
      for (const [k, d] of Object.entries(table)) {
        if ("none" in d) expect(d.none.length, k).toBeGreaterThan(20);
      }
    }
  });
});

describe("probe census over the corpus", async () => {
  const fixtures = readdirSync(CORPUS)
    .filter((f) => f.endsWith(".ddd"))
    .map((f) => f.replace(/\.ddd$/, ""))
    .filter((f) => {
      const text = readFileSync(join(CORPUS, `${f}.ddd`), "utf8");
      const meta = JSON.parse(readFileSync(join(CORPUS, `${f}.corpus.json`), "utf8")) as {
        backends?: unknown;
      };
      const node =
        meta.backends === "ALL" || (Array.isArray(meta.backends) && meta.backends.includes("node"));
      return node && /\bauth\s*:\s*required|\btenancy using\b|mask unless/.test(text);
    });
  const reached = new Set<RuleKind>();
  const disagreements = new Set<string>();
  const usedWaivers = new Set<string>();
  const notProbed = new Map<string, string[]>();
  let probes = 0;
  const errors: string[] = [];
  for (const f of fixtures) {
    let loaded: Awaited<ReturnType<typeof loadFixture>>;
    try {
      loaded = await loadFixture(f);
    } catch {
      continue; // a fixture the node model cannot build is not this census's subject
    }
    for (const b of loaded.backends) {
      try {
        const set = probesOf(loaded, b.d.name);
        probes += set.probes.length;
        for (const n of set.notProbed) {
          const rule = n.rule.kind === "entry" ? n.rule.statement : JSON.stringify(n.rule);
          const lines = notProbed.get(f) ?? [];
          notProbed.set(f, lines);
          lines.push(`${b.d.name}: ${rule} :: ${n.reason.replaceAll("\n", " ")}`);
        }
        for (const p of set.probes) reached.add(p.rule.kind);
      } catch (err) {
        errors.push(`${f}/${b.d.name}: ${err instanceof Error ? err.stack : String(err)}`);
      }
      const surface = entrySurface({ deployable: b.d, contexts: b.contexts, sys: loaded.sys });
      for (const e of httpEntries(surface)) {
        const own = new Set<ProbeFamily>(familiesOf(e.kind));
        if (own.size === 0) continue;
        const wanted: ProbeFamily[] = [];
        for (const r of e.ladder) {
          const d = GATE_STEP_PROBES[r.step];
          if ("families" in d) wanted.push(...d.families);
        }
        for (const m of e.maskPoints) {
          const d = MASK_POINT_PROBES[m.kind];
          if ("families" in d) wanted.push(...d.families);
        }
        for (const fam of wanted) {
          if (own.has(fam)) continue;
          const key = `${e.kind}/${fam}`;
          if (UNPROBED_ON_KIND[key]) usedWaivers.add(key);
          else disagreements.add(key);
        }
      }
    }
  }

  it("sweeps the corpus fixtures with authentication or tenancy", () => {
    expectReach("corpus fixtures swept", fixtures.length, 25);
    expectReach("probes generated", probes, 500);
  });

  it("runs the generator on every one without throwing", () => {
    expect(errors).toEqual([]);
  });

  it("reaches every rule kind somewhere in the corpus", () => {
    expect(RULE_KINDS.filter((k) => !reached.has(k))).toEqual(Object.keys(UNREACHED_IN_CORPUS));
  });

  it("probes every rung and mask point an entry kind promises, or says why not", () => {
    expect([...disagreements].sort()).toEqual([]);
    expect(Object.keys(UNPROBED_ON_KIND).filter((k) => !usedWaivers.has(k))).toEqual([]);
  });

  it("lists every rule it cannot derive, per fixture", () => {
    const actual = new Map(
      [...notProbed].map(([f, lines]) => [`${f}.txt`, `${lines.sort().join("\n")}\n`]),
    );
    if (process.env.LOOM_NOT_PROBED_UPDATE) writeLineFiles(NOT_PROBED, actual);
    expect(diffLineFiles(NOT_PROBED, actual)).toEqual([]);
  });
});
