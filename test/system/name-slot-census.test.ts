// Name-slot census: no grammar slot accepts a name nothing resolves.
//
// `ddd.langium` has assignments (`name=ID`, `path=STRING`, `field=LooseName`, …)
// that Langium does not link: no `[Target:…]` cross-reference, and not a closed
// keyword set the parser refuses on its own.  Such a slot is resolved later by
// a validator, the expander, the lowerer or an IR check — or by nothing, in
// which case a typo parses clean and does the wrong thing.
//
// The universe is read off the grammar AST (`DddGrammar()`), never a hand
// list.  Two classes need no row because something already checks them:
//
//   xref    a `[Target:ID]` cross-reference — the linker reports an unknown name.
//   closed  a datatype rule of keywords only — the parser refuses anything else.
//
// Every other `<AstType>.<property>` key needs exactly one row in
// `name-slot-census.rows.ts`:
//
//   declares  introduces a name; there is nothing to resolve.
//   binds     a local binder or alias that introduces a name for its scope.
//   free      an opaque literal (a title, a URL, SQL) — not a reference.
//   resolves  an unknown name raises `code`, proved by a fixture that must
//             produce exactly `{code}` and whose range covers the slot's text.
//   gap       a known silent slot, tracked by an open issue; the fixture must
//             STILL parse clean, so the row fails on the day the fix lands and
//             has to be promoted to `resolves`.  A deferral expires.
//
// The census fails on a grammar key with no row, on a row whose key left the
// grammar, on a `resolves` fixture that is clean, has other errors or errors
// off the slot, on a `gap` fixture that now errors, and on an expired,
// over-long or unfenced deferral.  A second half checks the macro and
// capability argument slots, whose universe is the registry, not the grammar.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AstUtils, GrammarAST, URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { describe, expect, it } from "vitest";
import { codeOfMessageKey, DIAGNOSTIC_MESSAGES } from "../../src/diagnostics/messages.js";
import { createDddServices } from "../../src/language/ddd-module.js";
import { DddGrammar } from "../../src/language/generated/grammar.js";
import { loadProject } from "../../src/language/project-loader.js";
import { expectReach } from "../_helpers/census-reach.js";
import { fenceProblem } from "../_helpers/live-fences.js";
import { asRoot, validate } from "../_helpers/versioned.js";
import { ARG_ROWS, ARG_UNIVERSE, SLOT_ROWS } from "./name-slot-census.registry.js";
import type { Fixture, SlotRow } from "./name-slot-census.rows.js";

/** A deferral may not be parked further out than this. */
const MAX_DEFERRAL_DAYS = 180;
const TODAY = new Date();

// ---------------------------------------------------------------------------
// Enumerate the slots from the grammar.
// ---------------------------------------------------------------------------

type SlotClass = "xref" | "closed" | "unlinked";

interface Slot {
  key: string;
  klass: SlotClass;
}

/** Terminals that carry no name: numbers, durations. */
const NUMERIC = new Set(["INT", "DECIMAL", "DURATION"]);

function grammarSlots(): Slot[] {
  const grammar = DddGrammar();
  const rules = new Map<string, GrammarAST.AbstractRule>();
  for (const r of grammar.rules) rules.set(r.name, r);

  // A datatype rule is OPEN when it reaches a terminal (an identifier or a
  // string); a rule of keywords only is CLOSED and the parser enforces it.
  const openMemo = new Map<string, boolean>();
  const isOpen = (name: string): boolean => {
    const memo = openMemo.get(name);
    if (memo !== undefined) return memo;
    openMemo.set(name, false);
    const rule = rules.get(name);
    let open = false;
    if (rule && GrammarAST.isTerminalRule(rule)) open = true;
    else if (rule) {
      for (const n of AstUtils.streamAllContents(rule)) {
        if (
          GrammarAST.isRuleCall(n) &&
          n.rule.ref &&
          n.rule.ref.name !== name &&
          isOpen(n.rule.ref.name)
        )
          open = true;
      }
    }
    openMemo.set(name, open);
    return open;
  };

  /** The class of one assigned terminal, folded over alternatives. */
  const classes = (t: GrammarAST.AbstractElement): SlotClass[] => {
    if (GrammarAST.isCrossReference(t)) return ["xref"];
    if (GrammarAST.isRuleCall(t)) {
      const r = t.rule.ref;
      if (!r) return [];
      if (GrammarAST.isTerminalRule(r)) return NUMERIC.has(r.name) ? [] : ["unlinked"];
      if (GrammarAST.isParserRule(r) && r.dataType) return [isOpen(r.name) ? "unlinked" : "closed"];
      return [];
    }
    if (GrammarAST.isAlternatives(t) || GrammarAST.isGroup(t)) return t.elements.flatMap(classes);
    return [];
  };

  const byKey = new Map<string, SlotClass>();
  for (const rule of grammar.rules) {
    if (!GrammarAST.isParserRule(rule) || rule.dataType) continue;
    let type = rule.inferredType?.name ?? rule.returnType?.ref?.name ?? rule.name;
    for (const n of AstUtils.streamAllContents(rule)) {
      if (GrammarAST.isAction(n)) {
        type = n.inferredType?.name ?? n.type?.ref?.name ?? type;
        continue;
      }
      if (!GrammarAST.isAssignment(n)) continue;
      const cs = classes(n.terminal);
      if (cs.length === 0) continue;
      const klass: SlotClass = cs.includes("unlinked")
        ? "unlinked"
        : cs.includes("closed")
          ? "closed"
          : "xref";
      const key = `${type}.${n.feature}`;
      const prev = byKey.get(key);
      // A key that is unlinked at any site needs a row.
      if (prev === "unlinked" || klass === "unlinked") byKey.set(key, "unlinked");
      else byKey.set(key, prev === "closed" || klass === "closed" ? "closed" : "xref");
    }
  }
  return [...byKey]
    .map(([key, klass]) => ({ key, klass }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

// ---------------------------------------------------------------------------
// Run a fixture.
// ---------------------------------------------------------------------------

interface Diag {
  code?: string;
  severity: string;
  message: string;
  range?: { start: { line: number; character: number }; end: { line: number; character: number } };
}

/** A project fixture is written to a temp file and loaded through the
 *  file-system project loader, the path `ddd parse` takes. */
async function projectErrors(fixture: Fixture): Promise<Diag[]> {
  const dir = mkdtempSync(join(tmpdir(), "name-slot-"));
  try {
    const file = join(dir, "main.ddd");
    writeFileSync(file, asRoot(fixture.source));
    const services = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(file), services.shared);
    return all
      .flatMap((d) => d.diagnostics ?? [])
      .map((d) => ({
        code: (d.data as { code?: string } | undefined)?.code ?? String(d.code ?? ""),
        severity: d.severity === 1 ? "error" : "other",
        message: String(d.message),
        range: d.range,
      }))
      .filter((d) => d.severity === "error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function errorsOf(fixture: Fixture): Promise<Diag[]> {
  if (fixture.project) return projectErrors(fixture);
  const report = await validate(fixture.source);
  return (report.diagnostics as Diag[]).filter((d) => d.severity === "error");
}

/** The (line, character) of the first occurrence of `needle` in `source`. */
function positionOf(
  source: string,
  needle: string,
): { line: number; character: number } | undefined {
  const at = source.indexOf(needle);
  if (at < 0) return undefined;
  const before = source.slice(0, at).split("\n");
  return { line: before.length - 1, character: before[before.length - 1]!.length };
}

function covers(d: Diag, pos: { line: number; character: number }): boolean {
  if (!d.range) return true;
  const { start, end } = d.range;
  const after =
    pos.line > start.line || (pos.line === start.line && pos.character >= start.character);
  const before = pos.line < end.line || (pos.line === end.line && pos.character <= end.character);
  return after && before;
}

const CATALOG_CODES = new Set(
  Object.keys(DIAGNOSTIC_MESSAGES).map((k) =>
    codeOfMessageKey(k as Parameters<typeof codeOfMessageKey>[0]),
  ),
);

function deferralProblem(row: { reviewUntil: string; blockedBy?: string; gap: string }): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.reviewUntil))
    return `reviewUntil "${row.reviewUntil}" is not YYYY-MM-DD`;
  const until = new Date(`${row.reviewUntil}T00:00:00Z`);
  const days = (until.getTime() - TODAY.getTime()) / 86_400_000;
  if (days < 0) return `reviewUntil ${row.reviewUntil} is in the past: the deferral is due`;
  if (days > MAX_DEFERRAL_DAYS)
    return `reviewUntil ${row.reviewUntil} is more than ${MAX_DEFERRAL_DAYS} days out`;
  const fence = fenceProblem(row.gap);
  if (fence) return fence;
  if (row.blockedBy) {
    const f = fenceProblem(row.blockedBy);
    if (f) return f;
  }
  return "";
}

// ---------------------------------------------------------------------------
// The census.
// ---------------------------------------------------------------------------

describe("name-slot census: every unlinked grammar slot resolves or says why not", () => {
  const slots = grammarSlots();
  const unlinked = slots.filter((s) => s.klass === "unlinked");

  it("reaches the grammar's name slots", () => {
    expectReach("grammar name slots (all classes)", slots.length, 250);
    expectReach("unlinked grammar name slots", unlinked.length, 150);
    expect(slots.some((s) => s.klass === "xref")).toBe(true);
    expect(slots.some((s) => s.klass === "closed")).toBe(true);
  });

  it("every unlinked slot has a row", () => {
    const missing = unlinked.filter((s) => !Object.hasOwn(SLOT_ROWS, s.key)).map((s) => s.key);
    expect(
      missing,
      `no row in name-slot-census.rows.ts for: ${missing.join(", ")}. A slot is a declaration ` +
        "(`declares`), a binder (`binds`), an opaque literal (`free`), or a reference — which " +
        "must raise a `loom.*` code (`resolves`, with a fixture), or become a `[Target:ID]` " +
        "cross-reference.",
    ).toEqual([]);
  });

  it("no row names a slot the grammar lost or already links", () => {
    const live = new Set(unlinked.map((s) => s.key));
    const stale = Object.keys(SLOT_ROWS).filter((k) => !live.has(k));
    expect(
      stale,
      "stale rows — the slot was renamed, removed, or is now a cross-reference / closed keyword set " +
        "(delete the row): " +
        stale.join(", "),
    ).toEqual([]);
  });

  it("every row carries a reason and the right shape", () => {
    for (const [key, row] of Object.entries(SLOT_ROWS)) {
      const text = rowReason(row);
      expect(text.length, `${key}: a row states its reason`).toBeGreaterThan(7);
    }
  });

  const resolvesRows = Object.entries(SLOT_ROWS).filter(
    (e): e is [string, Extract<SlotRow, { resolves: string }>] => "resolves" in e[1],
  );
  const gapRows = Object.entries(SLOT_ROWS).filter(
    (e): e is [string, Extract<SlotRow, { gap: string }>] => "gap" in e[1],
  );

  it("reaches resolves rows", () => {
    expectReach("resolves rows", resolvesRows.length, 30);
  });

  describe("resolves: an unknown name raises exactly the named code, on the slot", () => {
    for (const [key, row] of resolvesRows) {
      it(key, async () => {
        expect(
          CATALOG_CODES.has(row.resolves),
          `${row.resolves} is not in the message catalog`,
        ).toBe(true);
        for (const [label, fx] of [
          ["fixture", row.fixture] as const,
          ...(row.wrongKind ? ([["wrongKind", row.wrongKind]] as const) : []),
        ]) {
          const errs = await errorsOf(fx);
          const codes = [...new Set(errs.map((d) => d.code))].sort();
          expect(
            codes,
            `${key} ${label}: expected exactly {${row.resolves}}; got ${JSON.stringify(
              errs.map((d) => [d.code, d.message.slice(0, 100)]),
            )}`,
          ).toEqual([row.resolves]);
          const pos = positionOf(asRoot(fx.source), fx.at);
          expect(pos, `${key} ${label}: \`${fx.at}\` is not in the fixture`).toBeDefined();
          const onSlot = errs.some((d) => d.code === row.resolves && covers(d, pos!));
          expect(
            onSlot,
            `${key} ${label}: the ${row.resolves} range does not cover \`${fx.at}\` — the error is not about this slot`,
          ).toBe(true);
        }
      });
    }
  });

  describe("gap: a known silent slot still parses clean, and its deferral is live", () => {
    // With no gap row left the suite still holds a test, so it stays a suite.
    if (gapRows.length === 0) it("no slot is a known gap", () => expect(gapRows).toEqual([]));
    for (const [key, row] of gapRows) {
      it(key, async () => {
        const problem = deferralProblem(row);
        expect(problem, `${key}: ${problem}`).toBe("");
        const errs = await errorsOf(row.fixture);
        expect(
          errs.map((d) => [d.code, d.message.slice(0, 100)]),
          `${key}: the gap fixture now errors — the slot is fixed; promote the row to \`resolves\` ` +
            "and delete the fence file",
        ).toEqual([]);
      });
    }
  });
});

function rowReason(row: SlotRow): string {
  if ("declares" in row) return row.declares;
  if ("binds" in row) return row.binds;
  if ("free" in row) return row.free;
  if ("resolves" in row) return "resolves";
  return row.deferred;
}

// ---------------------------------------------------------------------------
// Arguments: the universe is the macro and capability registry, not the grammar.
// ---------------------------------------------------------------------------

describe("name-slot census: an argument the definition does not declare is an error", () => {
  it("reaches the argument universe", () => {
    expectReach("macros and capabilities with an argument row", ARG_UNIVERSE().length, 10);
  });

  it("every macro and capability has an argument row, and none is stale", () => {
    const universe = ARG_UNIVERSE();
    expect(universe.filter((n) => !Object.hasOwn(ARG_ROWS, n))).toEqual([]);
    expect(Object.keys(ARG_ROWS).filter((n) => !universe.includes(n))).toEqual([]);
  });

  for (const [name, row] of Object.entries(ARG_ROWS)) {
    it(name, async () => {
      if ("gap" in row) {
        const problem = deferralProblem(row);
        expect(problem, `${name}: ${problem}`).toBe("");
        expect(
          (await errorsOf(row.fixture)).map((d) => d.code),
          `${name}: the gap fixture now errors — promote the row`,
        ).toEqual([]);
        return;
      }
      const errs = await errorsOf(row.fixture);
      expect([...new Set(errs.map((d) => d.code))].sort()).toEqual([row.resolves]);
    });
  }
});
