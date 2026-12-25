// The frozen targets' source files are locked.  This also holds the elixir
// emitters to the one schema's composed value-object columns (D-ONE-SCHEMA).

import { describe, expect, it } from "vitest";
import {
  type Declaration,
  FROZEN_SOURCES,
  hashFrozenSources,
  KINDS,
  LOCK_PATH,
  MAX_REVIEW_DAYS,
  readJson,
  readLedger,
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
// other content fails here until it is declared under `frozen-emitters.ledger/`
// with its kind, its reason, the exact hash it declares and a review date
// (`node scripts/frozen-emitters.mjs --declare <kind> "<why>"`).  A declaration
// names one content of one file, so a second change to the same file needs a
// new one; it expires after `MAX_REVIEW_DAYS`, when `--fold` moves it into
// the lock.
// ---------------------------------------------------------------------------

const lock = readJson<Record<string, string>>(LOCK_PATH, {});
const ledger: Declaration[] = readLedger();
const current = hashFrozenSources();

function declarationProblems(
  entries: Declaration[],
  today: string,
  latest: string,
  tree: Record<string, string> = current,
  locked: Record<string, string> = lock,
): string[] {
  const problems: string[] = [];
  for (const e of entries) {
    const say = (what: string) => problems.push(`${e.file}: ${what}`);
    if (e.path === null) {
      say("not a .json declaration");
      continue;
    }
    if (!KINDS.includes(e.kind ?? "")) say(`kind '${e.kind}' is not one of ${KINDS}`);
    if ((e.why ?? "").trim().length < 10) say("say why");
    if (!((e.reviewUntil ?? "") >= today)) say(`expired ${e.reviewUntil} — fold it`);
    if (!((e.reviewUntil ?? "") <= latest)) say(`${e.reviewUntil} is too far out`);
    // A declaration names the content the file has now; one the tree has moved
    // past (changed again, or reverted) is stale.
    if ((tree[e.path] ?? null) !== e.hash) say("stale declaration");
    if ((locked[e.path] ?? null) === e.hash) say("declares the locked content");
  }
  return problems;
}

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

  it("names each way a declaration can be wrong", () => {
    // `a.ts` has moved from the locked "old" to "new".
    const good = { kind: "refusal", why: "long enough to say why", reviewUntil: "2000-01-02" };
    const entry = (path: string | null, over: Partial<Declaration>): Declaration => ({
      file: path ?? "notes.txt",
      path,
      ...good,
      hash: "new",
      ...over,
    });
    const of = (e: Declaration) =>
      declarationProblems([e], "2000-01-01", "2000-02-01", { "a.ts": "new" }, { "a.ts": "old" });
    expect(of(entry("a.ts", {}))).toEqual([]);
    expect(of(entry(null, {}))).toEqual(["notes.txt: not a .json declaration"]);
    expect(of(entry("a.ts", { kind: "bugfix" }))[0]).toContain("is not one of");
    expect(of(entry("a.ts", { why: "short" }))).toEqual(["a.ts: say why"]);
    expect(of(entry("a.ts", { reviewUntil: "1999-12-31" }))[0]).toContain("expired");
    expect(of(entry("a.ts", { reviewUntil: "2000-03-01" }))[0]).toContain("too far out");
    expect(of(entry("a.ts", { hash: "0" }))).toEqual(["a.ts: stale declaration"]);
    expect(of(entry("a.ts", { hash: "old" }))).toContain("a.ts: declares the locked content");
  });

  it("holds only current, well-formed, unexpired declarations", () => {
    const today = new Date().toISOString().slice(0, 10);
    const latest = new Date(Date.now() + (MAX_REVIEW_DAYS + 1) * 86400000)
      .toISOString()
      .slice(0, 10);
    expect(declarationProblems(ledger, today, latest)).toEqual([]);
  });
});
