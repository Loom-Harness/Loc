// Which of the language's clauses does the fixture corpus actually contain?
//
// Retro §82 is this gate's origin story. Shipping ICU interpolation on Phoenix
// added a generated CLDR backend, two hex deps and an `import` into every
// template — all of it Elixir the toolchain emits but never itself compiles. A
// hand-written 15-line census answered the question the green board could not:
// the 40 corpus fixtures carry **no `ui` block at all**, and none of the four
// Elixir-targeting examples interpolated. The feature would have merged with
// ZERO compile coverage, and the first person to find out would have been a
// user. Every gate passed; every gate was blind, because the emission is
// conditional and no gated input satisfied its condition.
//
// That census has now been re-derived by hand three times in six days. This is
// it, standing and ratcheting: a tally of every AST node type the tracked
// `.ddd` corpus instantiates, and an exact-set register of the ones it never
// does. "Some gate covers this area" stops being an assumption you can hold
// without evidence.
//
// WHAT IT MEASURES, precisely: the surface fixtures AUTHOR, from a raw parse —
// not the surface the pipeline eventually sees. A macro-expanded model contains
// far more (every `has scaffold(...)` synthesizes pages, areas and menus), and
// that is the point: a clause reachable ONLY through expansion has no
// hand-written witness, so the emit path a human would take is unexercised.
//
// The population of "clauses" is DERIVED from Langium's own reflection —
// `getAllSubTypes(t) === [t]` is the concrete/instantiable test — so a new
// grammar rule enters this census automatically. Nothing to remember to add.
//
// MUTATION-PROVED: deleting the `join` clause from the projection fixture that
// this PR adds returns `ProjectionJoin` to the zero register and fails the
// ratchet by name; the walker itself is guarded by the population assertions
// below (it under-counted catastrophically in development — see the cycle note
// on `tallyAstTypes`).

import { EmptyFileSystem } from "langium";
import { describe, expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { reflection } from "../../src/language/generated/ast.js";
import { expectReach } from "../_helpers/census-reach.js";
import { dddSourceOf, trackedDddFiles } from "../_helpers/ddd-corpus.js";

const parser = createDddServices(EmptyFileSystem).Ddd.parser.LangiumParser;

/** Count every `$type` in one parsed document.
 *
 *  The `visited` set is load-bearing, not defensive: a Langium AST is cyclic
 *  (`$container` is skipped by the `$`-prefix rule, but cross-references and
 *  shared nodes are not), and the first draft of this walk without it blew the
 *  stack on nearly every file — inside a `try/catch` that swallowed it, so the
 *  census reported a plausible-looking 100 types instead of 182. A sweep that
 *  silently under-counts is exactly the failure this gate exists to prevent,
 *  which is why the population assertions below are not optional. */
function tallyAstTypes(root: unknown, into: Map<string, number>): void {
  const visited = new Set<unknown>();
  const walk = (n: unknown): void => {
    if (!n || typeof n !== "object" || visited.has(n)) return;
    visited.add(n);
    const rec = n as Record<string, unknown>;
    if (typeof rec.$type === "string") into.set(rec.$type, (into.get(rec.$type) ?? 0) + 1);
    for (const [k, v] of Object.entries(rec)) {
      if (k.startsWith("$")) continue;
      if (Array.isArray(v)) for (const el of v) walk(el);
      else if (v && typeof v === "object") walk(v);
    }
  };
  walk(root);
}

/** Every AST type the grammar can actually INSTANTIATE. Langium generates an
 *  interface for each rule union too (`Statement`, `Expression`, `ModelMember`,
 *  …); those never appear as a `$type`, so counting them as "unexercised" would
 *  bury the real gaps under 30 lines of noise. `getAllSubTypes(t) === [t]` is
 *  the discriminator, taken from reflection rather than a hand-kept list. */
function concreteAstTypes(): string[] {
  return reflection
    .getAllTypes()
    .filter((t) => {
      const subs = reflection.getAllSubTypes(t);
      return subs.length === 1 && subs[0] === t;
    })
    .sort();
}

/** `path → { type → count }`, one entry per tracked, parseable `.ddd`. */
function censusByFile(): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const file of trackedDddFiles()) {
    const counts = new Map<string, number>();
    tallyAstTypes(parser.parse(dddSourceOf(file)).value, counts);
    out.set(file, counts);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The register: clauses the grammar accepts that NO tracked `.ddd` authors.
//
// Each is a feature whose hand-written emit path has no witness anywhere — the
// §82 shape. Entries leave by gaining a fixture, not by being deleted.
// ---------------------------------------------------------------------------
const UNAUTHORED_CLAUSES: Record<string, string> = {
  // The removed `as tenant o { … }` spelling parses only to be refused.
  AsTenantStmt: "`as tenant o { … }` is a removed spelling, refused by `loom.removed-as-tenant`",
  // The removed ui `api` parameter parses only to be refused.
  UiApiParam: "`api N: Api` in a ui is removed, refused by `loom.removed-ui-api-param`",
  // The removed ui `channel` parameter parses only to be refused.
  UiChannelParam: "`channel N: Ctx.Ch` in a ui is removed, refused by `loom.removed-ui-channel`",
  // `Area` LEFT this register, the way an entry is supposed to: it gained a
  // fixture, not a deletion. `web/src/examples/dashboard-system.ddd` now
  // hand-authors `area Ops { page Dashboard … area Billing { page Invoices … } }`
  // — one level AND two, since nesting is what scaffold never produces — and it
  // is already in the per-PR React build matrix (`test/e2e/react-build-cases.ts`).
  //
  // The register was right about the risk. Compiling that fixture found SEVEN
  // defects in the hand-authored path, all one root cause (page identity
  // reconstructed by convention from `page.name` instead of derived from the
  // `area`/`emitPath` lowering already computed): React's router imported a
  // module the page emitter never wrote (TS2307), Angular and Feliz emitted
  // duplicate identifiers, Phoenix and Flutter collapsed two pages onto one
  // module, and the Playwright page objects silently dropped one of them. See
  // `test/generator/page-emit-identity.test.ts` + `test/ir/ui-page-identity-gate.test.ts`.
  //
  // Macro arguments of int kind. The stdlib macros in use take bools, refs and
  // one string (`crud(updateOnly: true)`, `getHandler(of: X, key: "k")`), so
  // the int arm of `MacroArgValue` has never been parsed from a fixture.
  MacroArgInt: "no fixture passes an INT macro argument (`has m(n: 2)`)",
  TenancyDecl: "the removed `tenancy by` line: it parses only to raise `loom.removed-tenancy-by`",
  ImplementsDecl:
    "the removed `implements <Cap>` member still parses so it can be refused (`loom.removed-implements`); no corpus fixture writes one",
  Repository:
    "the removed `repository` declaration still parses so it can be refused (`loom.removed-repository`); no corpus fixture writes one",
  // A storage `connection:` clause parses but no backend reads it, so every
  // authored form is refused (`loom.reserved-not-emitted`, an error).
  // The removed `layout` and `menu { }` spellings still parse so the validator can
  // refuse them (`loom.removed-layout`, `loom.removed-menu`); no fixture may author
  // them, and the one that proves the refusal does not count as authoring.
  Layout: "the removed `layout <Name> { … }` declaration, refused by loom.removed-layout",
  LayoutMainSlot: "slot of the removed `layout` declaration",
  LayoutNamedSlot: "slot of the removed `layout` declaration",
  LayoutProp: "the removed page property `layout:`, refused by loom.removed-layout",
  MenuBlock: "the removed ui-level `menu { }` block, refused by loom.removed-menu",
  MenuLink: "link of the removed `menu { }` block",
  MenuLinkProp: "property of a link of the removed `menu { }` block",
  MenuMetaEntry: "entry of the page menu metadata the scaffold macros synthesise; never written",
  MenuSection: "section of the removed `menu { }` block",
  PageMenuMeta:
    "page menu metadata only the scaffold macros synthesise; written, it is refused by loom.removed-menu",
  EnvConnectionSource: "storage `connection: env(…)` is reserved and not emitted",
  LiteralConnectionSource: "storage `connection: literal(…)` is reserved and not emitted",
  SecretConnectionSource: "storage `connection: secret(…)` is reserved and not emitted",
  ServiceConnectionSource: "storage `connection: service(…)` is reserved and not emitted",
  // Workflow steps come in a later language version: every authored form is
  // refused (`loom.workflow-steps-later-version`, an error).
  StepStmt: "workflow `step`, `undo` and `final` are refused as a later language version",
};

describe("clause census — what the corpus authors, and what it never does", () => {
  const byFile = censusByFile();
  const totals = new Map<string, number>();
  for (const counts of byFile.values()) {
    for (const [t, n] of counts) totals.set(t, (totals.get(t) ?? 0) + n);
  }
  const concrete = concreteAstTypes();

  it("counts a whole, plausible population (a silent under-count would pass everything)", () => {
    // The walker's failure mode is under-counting, and an under-count makes
    // every "unexercised" claim below unfalsifiable. These pin the shape of a
    // healthy census: ~340 files, ~186 instantiable types, the great majority
    // of them actually instantiated.
    expectReach("`.ddd` files with clauses", byFile.size, 546);
    expectReach("concrete grammar types", concrete.length, 165);
    expectReach("counted clause types", totals.size, 164);
    // Spot-check three types that must appear in ANY healthy parse of this
    // corpus — if the walk breaks, these go to zero first.
    for (const t of ["Aggregate", "Operation", "Deployable"]) {
      expectReach(`${t} clauses (the walk is broken if zero)`, totals.get(t) ?? 0, 629);
    }
  });

  it("registers every clause no fixture authors — exactly", () => {
    const unauthored = concrete.filter((t) => !totals.has(t)).sort();
    expect(
      unauthored,
      "the set of NEVER-AUTHORED clauses changed. A new entry means a language " +
        "feature whose hand-written form no fixture exercises — write the fixture, or " +
        "add it to UNAUTHORED_CLAUSES with the reason. A disappeared entry means a " +
        "fixture now covers it: delete its entry (the register ratchets).",
    ).toEqual(Object.keys(UNAUTHORED_CLAUSES).sort());
  });

  it("the elixir compile gate reads at least one fixture with a `ui` (retro §82)", () => {
    // The regression guard for §82 itself. `elixir-vanilla-build.yml` enumerates
    // its fixture directory dynamically, and the whole finding was that NO input
    // it reads carried a `ui` — so every frontend-conditional emission (the CLDR
    // backend, `icu/2`, the `import` into html_helpers) compiled nowhere.
    // One fixture fixed it; this keeps it fixed.
    const elixirFixtures = [...byFile.entries()].filter(([f]) =>
      f.startsWith("test/e2e/fixtures/elixir-vanilla-build/"),
    );
    expectReach("elixir fixtures", elixirFixtures.length, 75);
    const withUi = elixirFixtures.filter(([, counts]) => (counts.get("Ui") ?? 0) > 0);
    expect(
      withUi.length,
      "no fixture the elixir compile gate reads declares a `ui` — every " +
        "frontend-conditional emission on Phoenix (HEEx pages, the i18n runtime) would " +
        "compile in no CI job at all. This is retro §82, exactly.",
    ).toBeGreaterThan(0);
  });

  it("the corpus fixtures still carry no `ui` — the other half of §82, stated", () => {
    // NOT a defect, and recorded so nobody re-derives it a fourth time: the
    // corpus is a BACKEND feature matrix, so `corpus-elixir-build` can never
    // reach a frontend feature no matter how many fixtures it gains. Anyone
    // adding a frontend-conditional emission needs an `elixir-vanilla-build`
    // fixture (above), not a corpus one. If this ever flips, the comment is
    // wrong rather than the code — read it before deleting the assertion.
    const corpus = [...byFile.entries()].filter(([f]) => f.startsWith("test/fixtures/corpus/"));
    expectReach("corpus fixtures", corpus.length, 117);
    const withUi = corpus.filter(([, c]) => (c.get("Ui") ?? 0) > 0).map(([f]) => f);
    expect(withUi).toEqual([]);
  });
});
