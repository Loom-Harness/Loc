// Holds D-MASK-FLOW (docs/decisions/D-MASK-FLOW.md): the rules on fields, held on a running app without reading the compiler's own analysis:
// `test/support/rule-flow/run.mjs` says what is compared.  This is the fixed small run; the
// long one is `npm run test:rule-flow`.

import { describe, expect, it } from "vitest";
import { loadMigratableSource } from "../../src/api/evolve.js";
import { createFastHost } from "../../src/cli/fast/host.js";
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { generateSystemsFromLoom } from "../../src/system/index.js";
import { bodyGroup, KINDS } from "../support/rule-flow/bodies.mjs";
import { CALL_KINDS, CALLS, callGroup } from "../support/rule-flow/calls.mjs";
import { chainGroup } from "../support/rule-flow/chains.mjs";
import { REQUESTS } from "../support/rule-flow/request-run.mjs";
import { anyRequest, requestShapes } from "../support/rule-flow/request-shapes.mjs";
import { REQUEST_KINDS, requestGroup } from "../support/rule-flow/requests.mjs";
import { runBodies } from "../support/rule-flow/run.mjs";
import { shapeGroups } from "../support/rule-flow/shapes.mjs";

const kit = {
  loadMigratableSource,
  // The model as `loadMigratableSource` answered it, which has checked it: reading the source
  // again takes as long as the whole boot.
  emit: (_source: string, loom: EnrichedLoomModel) => generateSystemsFromLoom(loom),
  createFastHost,
};

describe("field rules on a running app", () => {
  it("no body tells or changes a field its caller has no rule for", async () => {
    // A chain is mostly refused or gated; a free body is mostly accepted.
    const random = Array.from({ length: 80 }, (_, k) =>
      (k % 2 === 0 ? bodyGroup : chainGroup)(100 + k, 5_000 + k),
    );
    const ran = await runBodies(kit, {
      groups: [...shapeGroups(), ...random],
      batch: 120,
      rules: true,
      trials: 8,
    });
    expect(ran.found).toEqual([]);
    // A generator whose bodies are all refused, or never accepted, checks nothing.
    expect(ran.run).toBeGreaterThan(20);
    expect(ran.refused).toBeGreaterThan(5);
    expect(ran.counts.accepted).toBeGreaterThan(50);
    expect(Object.values(ran.invalid).reduce((a, b) => a + b, 0)).toBeLessThan(5);
  }, 300_000);

  const requests = (groups: Parameters<typeof runBodies>[1]["groups"]) =>
    runBodies(kit, { of: REQUESTS, groups, trials: 6 });

  // In halves, each with a time limit of its own.  The shapes that read the live stream are
  // in the first.
  it.each([
    [0, 5],
    [1, -1],
  ])(
    "no request of a written shape tells or changes a field its caller has no rule for (half %i)",
    async (half, live) => {
      const ran = await requests(requestShapes().filter((_, k) => k % 2 === half));
      expect(ran.found).toEqual([]);
      expect(ran.invalid).toEqual({});
      expect(ran.run).toBeGreaterThan(10);
      expect(ran.refused).toBeGreaterThan(10);
      expect(ran.counts.accepted).toBeGreaterThan(25);
      // The live stream was read, and said something.
      expect(ran.counts.live).toBeGreaterThan(live);
    },
    240_000,
  );

  it("no random request tells or changes a field its caller has no rule for", async () => {
    const ran = await requests(
      Array.from({ length: 12 }, (_, k) => anyRequest(100 + k, 9_000 + k)),
    );
    expect(ran.found).toEqual([]);
    expect(ran.invalid).toEqual({});
  }, 240_000);

  // docs/auth.md → "An operation that calls another".
  // Operations of a part included, on a single part, a line taken by its id and each of a loop.
  it("a body asks the gate of each operation it calls, at every call", async () => {
    const groups = Array.from({ length: 100 }, (_, k) => callGroup(k, 1_000_003 + k));
    const written = new Set(groups.flatMap((g) => g.kinds));
    expect(CALL_KINDS.filter((k) => !written.has(k))).toEqual([]);
    const ran = await runBodies(kit, { of: CALLS, groups, trials: 8, batch: 100 });
    expect(ran.found).toEqual([]);
    expect(ran.run).toBe(groups.length);
    expect(ran.counts.accepted).toBeGreaterThan(200);
    expect(ran.counts.forbidden).toBeGreaterThan(200);
    // A line that is not there, and one whose `when` does not hold.
    expect(ran.counts.missing).toBeGreaterThan(0);
    expect(ran.counts.disallowed).toBeGreaterThan(0);
  }, 240_000);

  it("the request generator writes every kind it names, and the same requests for the same seed", () => {
    const groups = Array.from({ length: 300 }, (_, k) => requestGroup(k, k));
    const written = new Set(groups.flatMap((g) => g.kinds));
    expect(REQUEST_KINDS.filter((k) => !written.has(k))).toEqual([]);
    expect(requestGroup(7, 42)).toEqual(requestGroup(7, 42));
  });

  it("the generator writes every kind it names, and the same bodies for the same seed", () => {
    const groups = Array.from({ length: 300 }, (_, k) => bodyGroup(k, k));
    const written = new Set(groups.flatMap((g) => g.kinds));
    expect(KINDS.filter((k) => !written.has(k))).toEqual([]);
    expect(bodyGroup(7, 42)).toEqual(bodyGroup(7, 42));
  });
});
