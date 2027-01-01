// The promise register (`src/ir/plan/promises.ts`): well-formed, fenced while
// unproved, agreeing with the probe generator, and rendered into
// `docs/promises.md`.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isProved,
  MAX_FENCE_DAYS,
  PROMISE_OF_RULE_KIND,
  PROMISES,
  type ProbeRuleKind,
  promiseDef,
} from "../../src/ir/plan/promises.js";
import { renderPromisesMarkdown } from "../../src/system/promises-doc.js";
import { loadFixture, probesOf } from "../conformance/_load.js";
import { MEMBER_PLANTED_LEAKS, PLANTED_LEAKS } from "../conformance/planted-leaks.js";

const DAY = 86_400_000;

describe("promise register", () => {
  it("lists P-1 … P-10 once each, in order", () => {
    expect(PROMISES.map((p) => p.id)).toEqual([
      "P-1",
      "P-2",
      "P-3",
      "P-4",
      "P-5",
      "P-6",
      "P-7",
      "P-8",
      "P-9",
      "P-10",
    ]);
  });

  it("fences exactly the unproved promises, and a fence expires", () => {
    const now = Date.now();
    for (const p of PROMISES) {
      if (p.fence === undefined) continue;
      expect(p.ruleKinds, `${p.id} is fenced, so no rule kind proves it`).toEqual([]);
      const until = Date.parse(p.fence.reviewUntil);
      expect(Number.isNaN(until), `${p.id} reviewUntil`).toBe(false);
      expect(
        until,
        `${p.id} fence expired ${p.fence.reviewUntil}: prove it or review it`,
      ).toBeGreaterThan(now);
      expect(until - now, `${p.id} fence parked too far out`).toBeLessThanOrEqual(
        MAX_FENCE_DAYS * DAY,
      );
    }
    expect(PROMISES.filter((p) => !isProved(p)).map((p) => p.id)).toEqual([
      "P-6",
      "P-7",
      "P-8",
      "P-10",
    ]);
  });

  it("agrees with the rule-kind table", () => {
    for (const p of PROMISES) {
      for (const k of p.ruleKinds) expect(PROMISE_OF_RULE_KIND[k]).toBe(p.id);
    }
    for (const [kind, id] of Object.entries(PROMISE_OF_RULE_KIND)) {
      if (id) expect(promiseDef(id).ruleKinds).toContain(kind);
    }
  });

  // The proof itself is the gate run with LOOM_CONFORMANCE_ROW_SECURITY=on, which takes the
  // filters out; this holds that the plants it stops are breaks of the promise that says so.
  it("the leaks the database stops break the promise with a second proof", () => {
    const broken = [...PLANTED_LEAKS, ...MEMBER_PLANTED_LEAKS]
      .filter((l) => l.stoppedByTheDatabase)
      .map((l) => PROMISE_OF_RULE_KIND[l.rule!.split(":")[0] as ProbeRuleKind]);
    expect(broken.length).toBeGreaterThan(0);
    expect([...new Set(broken)]).toEqual(
      PROMISES.filter((p) => p.secondProof !== undefined).map((p) => p.id),
    );
  });

  it("renders docs/promises.md", () => {
    const onDisk = readFileSync(join(__dirname, "../../docs/promises.md"), "utf8");
    expect(onDisk, "run `npm run docs:promises`").toBe(renderPromisesMarkdown());
  });
});

describe("probe census", () => {
  it("every probe carries a proved promise, or is an oracle probe", async () => {
    const set = probesOf(await loadFixture("tenancy-gated"));
    expect(set.probes.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const probe of set.probes) {
      if (probe.promise === undefined) {
        expect(PROMISE_OF_RULE_KIND[probe.rule.kind], `${probe.id} has no promise`).toBeNull();
        continue;
      }
      expect(isProved(promiseDef(probe.promise)), `${probe.id} names a fenced promise`).toBe(true);
      seen.add(probe.promise);
    }
    // P-9 is proved only by the foreign-row probe, which names it itself.
    expect(seen.has("P-9")).toBe(true);
  });
});
