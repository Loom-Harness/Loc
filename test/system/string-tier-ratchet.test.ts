import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { factsFor } from "../../src/platform/metadata.js";
import { frameworkFacts } from "../../src/platform/target-facts.js";
import { expectReach } from "../_helpers/census-reach.js";

// ---------------------------------------------------------------------------
// String-tier ratchet (Wave CR1 packet h, audit row P1-2).
//
// The "string tier" is every substring assertion on GENERATED SOURCE TEXT —
// `toContain` / `toMatch` and their `.not.` forms under `test/generator/`.  It
// is the cheapest assertion to write and the weakest in the building: it
// breaks on formatting and passes on code that compiles to nothing.  Nothing
// measured its size, so it grew by ~3 assertions per merged PR.
//
// THE RULE IS BUMP-TO-GROW, NOT ONLY-FALLS.  A hard "may only fall" ceiling
// was rejected on evidence: of the 42 scenarios duplicated across target dirs,
// 39 have no corpus fixture (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/verification-architecture-2026-08-31.md
// §5), so their string tests are the ONLY gate they have.  A ceiling that
// forces a deletion per addition would delete those — the tier shrinks and the
// coverage goes with it.  The tier is reduced by PROMOTION instead (a corpus
// fixture + behavioural block first, then the per-target copies go under the
// `test/system/gate-ledger.test.ts` drain rule).  What this gate adds is that
// growth stops being invisible: crossing a bucket fails until the PR raises
// that target's ceiling, in the diff, where a reviewer sees it.
//
// FROZEN TARGETS ONLY FALL.  A frozen target takes no new rendering, so it has
// nothing new to pin: a frozen target directory (TARGET_OF_DIR, read against
// the target facts) has its exact count as its ceiling.  An added assertion
// fails, and a drain sets the ceiling to the new count.  The band below
// applies to the live targets only.
//
// WHY A BAND, NOT AN EXACT VALUE.  A ceiling is valid while the count sits
// strictly below it with at most MAX_HEADROOM to spare.  Growth to the ceiling
// fails, and so does a drain that leaves more than MAX_HEADROOM unused, so
// freed headroom cannot be silently re-spent.  The fix for either is the value
// the failure prints, `reseat(count)`: the next multiple of BUCKET above the
// count, plus one more BUCKET.  That gives every bump at least BUCKET of
// slack.  An exact `next multiple of BUCKET` rule left as little as one
// assertion of slack, which this repo's main overruns in hours (one row took
// 62 in a night), so a PR could not even sit in the merge queue without
// going stale.  The coarse granularity also keeps two concurrent PRs on one
// backend from colliding on the same line.
//
// WHY PER TARGET.  One global figure lets growth on one backend hide behind a
// drain on another.  A "target" is the first directory under `test/generator/`
// (`elixir`, `_walker`, …); loose files directly in `test/generator/` are the
// `(cross-target)` row.  A new target directory fails until it is seeded; a
// removed one fails until its row is deleted.
//
// MEASUREMENT METHOD — keep this exact, or the next re-count reads as a
// regression (the export-surface census baseline had to be re-measured three
// times for want of a stated method):
//   * files: every `*.ts` under `test/generator/`, recursively;
//   * matcher: the regex STRING_ASSERTION below, counted per occurrence —
//     `.not.toContain(` counts once; `toContainEqual` / `toMatchObject` /
//     `toMatchInlineSnapshot` do NOT count (they are structural, not textual);
//   * equivalent shell: `git grep -hoE "\.(not\.)?(toContain|toMatch)\("
//     -- test/generator/ | wc -l`  (19,533 on main @ d3f22676, the seed tree).
// The audit's 65.8%-of-40,463 figure counted per matcher across all of
// `test/`, so it is NOT comparable with these numbers; do not reconcile them.
//
// SCOPE.  `test/generator/` only.  The ~5,800 substring assertions elsewhere
// in `test/` are overwhelmingly on diagnostic MESSAGES and CLI output, which
// is the right assertion for a human-readable string and not this tier.
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GENERATOR_TESTS = path.join(REPO_ROOT, "test/generator");
const STRING_ASSERTION = /\.(?:not\.)?(?:toContain|toMatch)\(/g;
const CROSS_TARGET = "(cross-target)";
const BUCKET = 100;
const MAX_HEADROOM = 2 * BUCKET;

/**
 * Per-target ceilings, each within (count, count + MAX_HEADROOM].  To change an entry, set it to the
 * value the failure message prints.  Raising one is a reviewed act — say in
 * the PR body why the new assertions are string-shaped rather than a corpus
 * fixture or a compile/behavioural cell.
 */
const CEILINGS: Record<string, number> = {
  // 2900 → 3100 (#3263): the money-comparison pins (money-compare-leftovers.test.ts)
  // assert each emitter's spelling across 5 backends + 6 frontends; the runtime proof
  // is the money-nullable corpus fixture and money-compare-ui.
  // 3100 → 3300 (#4261): repo-bypass-read.test.ts pins, per backend + Dapper, that a
  // widened find(C)/findById read omits exactly the capability predicate it names —
  // an absence in the emitted SQL no compile gate sees; the key-lookup fixture
  // compiles the same reads on all five backends.
  // 3300 → 3500: the repository-leftovers train pins, per backend, that a routed
  // `T?` miss answers 404, that every accepted `ignoring` position omits the
  // predicate it names, and each criterion predicate's emitted shape — emission
  // details (a missing guard, a dropped bypass) that compile cleanly when wrong.
  // 3500 → 3700: the #3593 wave-2 train pins, on all five backends, that a
  // tenant-scoped event stream and a tenant-scoped fold carry the tenant
  // predicate on every read (an absence no compile gate sees), that integer
  // arithmetic is wrapped in the RS-48 overflow guard, and that response
  // records carry inherited / provenanced fields.
  // main: cross-backend pins for unsorted-read id order, hoisted handler
  // reads, widened domain-service reads and document nested VO collections.
  "(cross-target)": 3700, // cross-backend pins for the dev-login gate, mask read gates, handler event sinks and part value-object collections
  _expr: 200,
  // Pinned one above the measured count (430): the i18n pins that a hand-built
  // form, a session view, a Money cell and the problem-sentence localizer read
  // catalog keys rather than English literals assert the emitted text per
  // framework; the generated-SPA builds compile them but never read the key.
  _frontend: 431,
  _i18n: 200,
  _numeric: 200,
  _obs: 200,
  _openapi: 200,
  _packs: 300,
  _persistence: 200,
  _stmt: 200,
  _walker: 700,
  _workflow: 200,
  angular: 852,
  dotnet: 2357,
  // The Ecto delta-migration pins assert the emitted create/rename/key-move per
  // step (runtime proof is migration-evolution-elixir).  The outbox-relay pins
  // assert the relay, broker publishers and cron scheduler rescue a transient
  // DB/broker failure (no runtime leg injects an outage).  The #3593 wave-2 pins
  // assert elixir's event-log and fold-row tenant scope, RS-48 overflow guards
  // and the union-money arm — per-site predicates that compile cleanly when absent.
  elixir: 3576,
  "elixir-vanilla": 340,
  feliz: 1433,
  flutter: 1243,
  frontend: 200,
  hono: 500,
  i18n: 200,
  imports: 200,
  // 1900 → 2100: java's stream-tenant / fold-tenant scoping and its
  // `Math.*Exact` overflow guards (#3533, #4594, #3585) — per-site predicates in
  // emitted JPQL / service code that compile cleanly when missing.
  java: 1908,
  python: 1775,
  react: 1600,
  svelte: 420,
  typescript: 1600, // the node pins for numeric criterion binding, run-method local renames and post-save version advance assert the emitted TS (the generated-project tsc leg is their runtime proof)
  vue: 556,
  walker: 200,
};

/**
 * The test directories that pin a FROZEN target's output, and the target each
 * one pins.  A frozen target takes no new rendering (CLAUDE.md → "Frozen
 * targets take no new rendering"), so there is nothing new to pin there: its
 * ceiling is its exact count, it can only fall, and a drain sets it to the new
 * count.  The frozenness is read from the target facts, so unfreezing a target
 * moves its directory back to the bump-to-grow band below.
 */
const TARGET_OF_DIR: Record<string, { platform: string } | { framework: string }> = {
  dotnet: { platform: "dotnet" },
  java: { platform: "java" },
  python: { platform: "python" },
  elixir: { platform: "elixir" },
  "elixir-vanilla": { platform: "elixir" },
  feliz: { platform: "feliz" },
  flutter: { platform: "flutter" },
  angular: { framework: "angular" },
  vue: { framework: "vue" },
  svelte: { framework: "svelte" },
  react: { framework: "react" },
  typescript: { platform: "node" },
  hono: { platform: "node" },
};

function isFrozenDir(dir: string): boolean {
  const t = TARGET_OF_DIR[dir];
  if (!t) return false;
  return "platform" in t
    ? factsFor(t.platform)?.frozen === true
    : frameworkFacts(t.framework)?.frozen === true;
}

function reseat(count: number): number {
  return Math.floor(count / BUCKET) * BUCKET + 2 * BUCKET;
}

function countStringTier(root: string): Record<string, number> {
  const counts: Record<string, number> = {};
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".ts")) continue;
      const rel = path.relative(root, full).split(path.sep);
      const target = rel.length > 1 ? rel[0] : CROSS_TARGET;
      const hits = fs.readFileSync(full, "utf8").match(STRING_ASSERTION)?.length ?? 0;
      counts[target] = (counts[target] ?? 0) + hits;
    }
  };
  walk(root);
  return counts;
}

describe("string-tier ratchet", () => {
  const counts = countStringTier(GENERATOR_TESTS);

  it("measures something — the walker and the matcher both see the tier", () => {
    // A counter that returned `{}` (wrong root) or zeros (a broken regex)
    // would make every ceiling look generous.  The tier is ~20k; anything
    // under a tenth of that means the measurement went blind, not that the
    // drain went well.
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    // Loose on purpose: this count is meant to fall as string assertions are
    // replaced by stronger gates, so the floor only catches a scan that lost
    // most of test/generator.
    expectReach("string-tier assertions", total, 10000);
    expect(
      "expect(x).not.toContain(y); expect(x).toMatch(/z/);".match(STRING_ASSERTION),
    ).toHaveLength(2);
    expect(
      "expect(x).toContainEqual(y); expect(x).toMatchObject(z);".match(STRING_ASSERTION),
    ).toBeNull();
  });

  it("every target directory has a ceiling, and every ceiling a target", () => {
    expect(Object.keys(counts).sort()).toEqual(Object.keys(CEILINGS).sort());
  });

  it("every target directory named in TARGET_OF_DIR names a real target", () => {
    const unknown = Object.entries(TARGET_OF_DIR)
      .filter(
        ([, t]) =>
          ("platform" in t ? factsFor(t.platform) : frameworkFacts(t.framework)) === undefined,
      )
      .map(([dir]) => dir);
    expect(
      unknown,
      "TARGET_OF_DIR names a platform or framework the target facts do not know",
    ).toEqual([]);
    expect(
      Object.keys(counts).filter(isFrozenDir).length,
      "no frozen target directory found",
    ).toBeGreaterThan(0);
  });

  it("a frozen target's ceiling is its exact count — no new string tests, and a drain lowers it", () => {
    const drift = Object.entries(counts)
      .filter(([target]) => isFrozenDir(target) && CEILINGS[target] !== n(target))
      .map(([target]) => {
        const was = CEILINGS[target] as number;
        const now = n(target);
        const why =
          now > was
            ? `GREW (${now} > ${was}) — ${target} is a frozen target, which takes no new rendering, so it takes no new string-tier assertion; only a refusal test (loom.target-frozen-unsupported) belongs here, and it asserts the diagnostic, not emitted text`
            : `fell to ${now} — set the ceiling to the new count so the freed room cannot be re-spent`;
        return `  ${JSON.stringify(target)}: ${now},   // was ${was}; ${why}`;
      });
    function n(target: string): number {
      return counts[target] ?? 0;
    }
    expect(
      drift,
      `frozen-target ceilings out of step — set these CEILINGS entries:\n${drift.join("\n")}`,
    ).toEqual([]);
  });

  it("each live target sits inside its ceiling's band", () => {
    const drift = Object.entries(counts)
      .filter(([target]) => CEILINGS[target] !== undefined && !isFrozenDir(target))
      .filter(([target, n]) => n >= CEILINGS[target] || CEILINGS[target] - n > MAX_HEADROOM)
      .map(([target, n]) => {
        const was = CEILINGS[target];
        const why =
          n >= was
            ? `GREW to its ceiling (${n} >= ${was}) — promote the scenario to the corpus, or drain a string test the gate ledger shows is watched by a stronger gate; if the new assertions genuinely belong in the string tier, raise the ceiling and say why in the PR body`
            : `fell more than ${MAX_HEADROOM} below its ceiling (${n}) — ratchet it down so the freed headroom cannot be silently re-spent`;
        return `  ${JSON.stringify(target)}: ${reseat(n)},   // was ${was}; ${why}`;
      });
    expect(
      drift,
      `string-tier ceilings out of band — set these CEILINGS entries:\n${drift.join("\n")}`,
    ).toEqual([]);
  });
});
