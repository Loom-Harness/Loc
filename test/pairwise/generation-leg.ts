// ---------------------------------------------------------------------------
// The GENERATION oracle of the pairwise-combination corpus.
//
// The curated corpus is one fixture per FEATURE.  The "generated code fails to
// compile" bug class does not live inside a feature: it lives at the
// intersections (mask × audited, audited × dapper × document, policy-deny ×
// dapper).  The sweep runs the full compiler pipeline over the cross product of
// capability × shape × authz × inheritance × read × persistence on every backend
// and asserts the cheapest possible property:
//
//     a system a user could write must get an ANSWER, not an exception.
//
// A `loom.*` validator rejection IS an answer: combinations that genuinely
// cannot coexist are refused by name, and those are recorded (with their code)
// rather than failed.  A THROW is the finding.
//
// One backend with one persistence adapter is one PART, and each part is its own
// test file (`generation-sweep-<platform>-<persistence>.test.ts`), so vitest
// runs them on every core.  `test/e2e/pairwise-corpus.test.ts` fails when a part
// has no file.  Opt-in via LOOM_PAIRWISE=1.
// ---------------------------------------------------------------------------

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";
import { BACKENDS, PLATFORM_CLAUSE } from "../fixtures/corpus/backends.js";
import { allSourceCases, caseId, type PairwiseCase, type Persistence } from "./axes.js";
import { persistenceFor } from "./cases.js";
import { composeSourceFor } from "./compose.js";
import { runPipeline } from "./harness.js";
import { GENERATION_WAIVERS, type Waiver, waiverFor, waiverReaches } from "./waivers.js";

const FINDINGS =
  "https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/pairwise-corpus-findings-2026-08.md";

export interface GenerationPart {
  readonly platform: string;
  readonly persistence: Persistence;
}

/** Every part of the matrix, read off the axes. */
export const generationParts = (): GenerationPart[] =>
  BACKENDS.map((b) => PLATFORM_CLAUSE[b]).flatMap((platform) =>
    persistenceFor(platform).map((persistence) => ({ platform, persistence })),
  );

/** The test file that sweeps a part. */
export const partFile = (p: GenerationPart): string =>
  `generation-sweep-${p.platform}-${p.persistence}.test.ts`;

interface Row {
  readonly kase: PairwiseCase;
  readonly verdict: string;
  readonly codes: readonly string[];
  readonly detail: string;
  readonly waiver?: Waiver;
}

/** Sweep one part. */
export function describeGenerationSweep(platform: string, persistence: Persistence): void {
  describe.skipIf(process.env.LOOM_PAIRWISE !== "1")(
    `pairwise corpus on ${platform}/${persistence}: every crossing gets an answer, not an exception`,
    () => {
      it("cross product of capability × shape × authz × inheritance × read", async () => {
        const rows: Row[] = [];
        for (const sc of allSourceCases()) {
          const kase: PairwiseCase = { ...sc, persistence };
          dump(kase, platform);
          const out = await runPipeline(kase, platform);
          const { verdict, codes, detail } = out;
          const waiver = waiverFor(GENERATION_WAIVERS, kase, platform);
          rows.push({ kase, verdict, codes, detail, waiver });
        }
        report(rows, platform, persistence);

        // ---- (1) NEW crashes fail. -----------------------------------------
        const crashed = rows.filter((r) => r.verdict === "crashed");
        expect(
          crashed
            .filter((r) => !r.waiver)
            .map(
              (r) => `${platform}/${persistence} ${caseId(r.kase)}\n    ${r.detail.split("\n")[0]}`,
            ),
          "crossings whose pipeline THREW with no matching waiver: a system a user " +
            "could write must get an answer (an emitted project, or a named loom.* " +
            `rejection), never an exception.  Diagnose it, then add it to ${FINDINGS} ` +
            "+ test/pairwise/waivers.ts.",
        ).toEqual([]);

        // ---- (2) STALE waivers fail (the ratchet). -------------------------
        // A waiver that no crashing crossing of a part it reaches matches means
        // the crossing was FIXED: the entry has to go (or be narrowed) in the
        // same PR, or the register rots into a suppression list.
        const used = new Set(crashed.map((r) => r.waiver));
        expect(
          GENERATION_WAIVERS.filter(
            (w) => waiverReaches(w, platform, persistence) && !used.has(w),
          ).map((w) => w.reason),
          `waivers that matched no crashing crossing on ${platform}/${persistence}: the ` +
            "underlying bug is fixed there, so narrow or delete the entry in " +
            `test/pairwise/waivers.ts and close its row in ${FINDINGS}.`,
        ).toEqual([]);

        // ---- (3) The gate must have REACHED something. ---------------------
        // A composer bug (or a rename) that made every case fail to parse, or an
        // axis that collapsed to one value, would otherwise leave (1) and (2)
        // trivially satisfied.  The floors sit under the current counts so that a
        // backend adding an honest `loom.*` refusal does not fail the gate.
        expect(rows.length, "crossings attempted").toBeGreaterThan(500);
        expect(
          rows.filter((r) => r.verdict === "ok").length,
          "crossings that generated cleanly: a collapse here means the composer " +
            "broke, not that the language did",
        ).toBeGreaterThan(300);
        // And the mirror: refusals must still be reached.  Phase ④ alone refuses 30
        // crossings of every part and phase ⑦ at least 30 more, so a harness that
        // runs without phase ⑦ stays below this floor.
        expect(
          rows.filter((r) => r.verdict === "rejected").length,
          "crossings refused by a named loom.* diagnostic: too few means phase ⑦ " +
            "is not being run",
        ).toBeGreaterThan(45);
      }, 900_000);
    },
  );
}

/** `LOOM_PAIRWISE_DUMP=<dir>` writes every composed `.ddd` there: the matrix is
 *  generated, so this is how a human reads what was tested. */
function dump(kase: PairwiseCase, platform: string): void {
  const dir = process.env.LOOM_PAIRWISE_DUMP;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const text = asRoot(composeSourceFor(kase, platform));
  fs.writeFileSync(path.join(dir, `${platform}-${caseId(kase)}.ddd`), text);
}

const tally = (names: readonly string[]): string[] => {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].sort().map(([name, n]) => `  ${name}: ${n}`);
};

/** `LOOM_PAIRWISE_REPORT=<file>` gets the verdict of every crossing.  The parts
 *  run in several processes, so each appends its section in one write. */
function report(rows: readonly Row[], platform: string, persistence: Persistence): void {
  const file = process.env.LOOM_PAIRWISE_REPORT;
  if (!file) return;
  const answered = rows.filter((r) => r.verdict !== "ok");
  const lines = [
    `${platform}/${persistence} crossings: ${rows.length}`,
    ...tally(rows.map((r) => r.verdict)),
    "rejection codes:",
    ...tally(rows.flatMap((r) => r.codes)),
    "",
    ...answered.map(
      (r) =>
        `${r.verdict.padEnd(9)} ${platform}/${persistence} ${caseId(r.kase)} ${r.codes.join(",")} :: ${r.detail.split("\n")[0]}`,
    ),
    "",
  ];
  fs.appendFileSync(file, `${lines.join("\n")}\n`);
}
