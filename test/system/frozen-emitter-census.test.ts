import { describe, expect, it } from "vitest";
import {
  FROZEN_SOURCES,
  hashFrozenSources,
  KINDS,
  LEDGER_PATH,
  LOCK_PATH,
  MAX_REVIEW_DAYS,
  readJson,
  undeclaredChanges,
} from "../../scripts/frozen-emitters.mjs";
import { frameworkFacts, TARGET_FACTS, uiFrameworkNames } from "../../src/platform/target-facts.js";
import { PACK_FAMILY_FACTS } from "../../src/util/builtin-formats.js";
import { expectReach } from "../_helpers/census-reach.js";

// ---------------------------------------------------------------------------
// The frozen-emitter census.  A frozen target changes only by a byte-identical
// refactor, a mechanical flow-through of a shared change (proved by its
// existing wire-golden leg) or an honest refusal — never by new rendering or a
// bug fix.  Its source files are hashed into `frozen-emitters.lock.json`; any
// other content fails here until it is declared in `frozen-emitters.ledger.json`
// with its kind, its reason, the exact hash it declares and a review date
// (`node scripts/frozen-emitters.mjs --declare <kind> "<why>"`).  A declaration
// names one content of one file, so a second change to the same file needs a
// new one; it expires after `MAX_REVIEW_DAYS`, when `--fold` moves it into
// the lock.
// ---------------------------------------------------------------------------

interface LedgerEntry {
  kind: string;
  why: string;
  reviewUntil: string;
  files: Record<string, string | null>;
}

const lock = readJson<Record<string, string>>(LOCK_PATH, {});
const ledger = readJson<LedgerEntry[]>(LEDGER_PATH, []);
const current = hashFrozenSources();

describe("frozen-emitter census", () => {
  it("maps exactly the frozen targets to their sources", () => {
    const frozenPlatforms = Object.entries(TARGET_FACTS)
      .filter(([, f]) => f.frozen)
      .map(([p]) => p)
      .sort();
    const frozenFrameworks = uiFrameworkNames()
      .filter((fw) => frameworkFacts(fw)?.frozen)
      .sort();
    const frozenPacks = Object.entries(PACK_FAMILY_FACTS)
      .filter(([, f]) => f.frozen)
      .map(([family]) => family)
      .sort();
    expect(Object.keys(FROZEN_SOURCES.platform).sort()).toEqual(frozenPlatforms);
    expect(Object.keys(FROZEN_SOURCES.framework).sort()).toEqual(frozenFrameworks);
    expect(Object.keys(FROZEN_SOURCES.pack).sort()).toEqual(frozenPacks);
  });

  it("hashes a real tree", () => {
    expectReach("frozen source files", Object.keys(current).length, 1200);
  });

  it("finds no undeclared change to a frozen target", () => {
    const changes = undeclaredChanges(current, lock, ledger).map(
      (c) => `${c.hash === null ? "deleted" : "changed"} ${c.path}`,
    );
    // A frozen target takes no new rendering and no bug fix.  If this change is
    // a byte-identical refactor, a mechanical flow-through or a refusal, run
    //   node scripts/frozen-emitters.mjs --declare <kind> "<why>"
    // and say in the PR which, with its proof.
    expect(changes).toEqual([]);
  });

  it("holds only current, well-formed, unexpired declarations", () => {
    const today = new Date().toISOString().slice(0, 10);
    const latest = new Date(Date.now() + (MAX_REVIEW_DAYS + 1) * 86400000)
      .toISOString()
      .slice(0, 10);
    const problems: string[] = [];
    ledger.forEach((e, i) => {
      if (!KINDS.includes(e.kind)) problems.push(`#${i}: kind '${e.kind}' is not one of ${KINDS}`);
      if ((e.why ?? "").trim().length < 10) problems.push(`#${i}: say why`);
      if (!(e.reviewUntil >= today)) problems.push(`#${i}: expired ${e.reviewUntil} — fold it`);
      if (!(e.reviewUntil <= latest)) problems.push(`#${i}: ${e.reviewUntil} is too far out`);
      for (const [f, h] of Object.entries(e.files ?? {})) {
        // A declaration names the content the file has now; one the tree has
        // moved past (changed again, or reverted) is stale.
        if ((current[f] ?? null) !== h) problems.push(`#${i}: ${f} — stale declaration`);
        if ((lock[f] ?? null) === h) problems.push(`#${i}: ${f} — declares the locked content`);
      }
    });
    expect(problems).toEqual([]);
  });
});
