// Completeness guard for the `.ddd` source printers.
//
// `printStructural` / `printExpr` / `printStmt` (src/language/print/) each
// dispatch on `node.$type` and `throw` on an unhandled type.  Their only
// real-world coverage gate is the example corpus exercised by
// `print-structural-roundtrip.test.ts` — so a freshly-added grammar member
// stays invisible until someone happens to write an example that uses it.
// That is exactly how the abstract/extends/persistedAs aggregate modifiers,
// the `platform { … }` realization block, and the payload/channel members
// silently fell behind the grammar (caught only when an example landed).
//
// This test closes that gap mechanically: for every CONCRETE node type the
// grammar admits under a printable union (structural members, expressions,
// statements), assert the matching printer has a `case` for it — i.e. it does
// not throw its `unhandled node <type>` error.  The node types come from
// Langium reflection (the generated AST), so the day a new member/expr/stmt
// rule lands without a printer arm, this fails in CI instead of waiting for
// an example to trip it.
//
// We probe with a bare `{ $type }` stub and only fail on the specific
// `unhandled node` throw; any other error (a real printer reaching for a
// field the stub lacks) means the case EXISTS, which is all we assert here.

import { describe, expect, it } from "vitest";
import { reflection } from "../../../src/language/generated/ast.js";
import { printExpr, printStmt, printStructural } from "../../../src/language/print/index.js";
import { SYNTHETIC_NODES } from "../../_helpers/synthetic-nodes.js";

/** Concrete (instantiable) leaf types reachable under an abstract union —
 *  a type is a leaf iff it has no proper subtypes of its own.  This drops
 *  the union itself and any intermediate sub-unions, leaving only the
 *  `$type`s a parsed node can actually carry (a node only the macro layer
 *  builds has no source text to print). */
function concreteLeaves(union: string): string[] {
  return reflection
    .getAllSubTypes(union)
    .filter((t) => reflection.getAllSubTypes(t).length === 1 && !SYNTHETIC_NODES.has(t))
    .sort();
}

/** True iff `print` throws an `unhandled` error naming this `$type` (i.e. the dispatch switch has no arm for it).  Any other
 *  throw counts as "handled" — the arm exists, it just wanted real fields. */
function isUnhandled(
  print: (node: never) => string,
  type: string,
  wrap: (member: unknown) => unknown = (m) => m,
): boolean {
  try {
    print(wrap({ $type: type }) as never);
    return false;
  } catch (err) {
    return (
      err instanceof Error && new RegExp(`unhandled (node |base )?${type}\\b`).test(err.message)
    );
  }
}

const STRUCTURAL_UNIONS = [
  "ModelMember",
  "SystemMember",
  "ContextMember",
  "AggregateMember",
  "UiMember",
  "EntityPartMember",
  "ValueObjectMember",
  "CapabilityMember",
  "AreaMember",
];

/** Unions a printer dispatches on BELOW `printStructural`: each is probed
 *  through a parent node whose member list holds the stub, since the
 *  sub-printers are private. */
const WRAPPED_UNIONS: Record<string, Record<string, (member: unknown) => unknown>> = {
  TestStatement: {
    TestBlock: (m) => ({ $type: "TestBlock", name: "t", body: [m] }),
    TestE2E: (m) => ({ $type: "TestE2E", name: "t", deployable: { $refText: "d" }, body: [m] }),
  },
  PageProp: { Page: (m) => ({ $type: "Page", name: "P", params: [], props: [m] }) },
  ComponentDecl: {
    Component: (m) => ({
      $type: "Component",
      name: "C",
      params: [],
      decls: [m],
      extern: true,
      externPath: "x",
    }),
  },
  StoreDecl: { Store: (m) => ({ $type: "Store", name: "S", decls: [m] }) },
  WorkflowMember: { Workflow: (m) => ({ $type: "Workflow", name: "W", members: [m] }) },
  ProjectionMember: {
    Projection: (m) => ({ $type: "Projection", name: "P", params: [], members: [m] }),
  },
};

/** Every other union of the grammar, and why no probe above covers it. A new
 *  union belongs in one of the three lists. */
const NOT_PROBED: Record<string, string> = {
  AuthConfigValue: "value leaf of `auth { … }`, typed at its one printer",
  BaseType: "`printTypeAtom` ends in a `never` check",
  ConfigValue: "one member, typed at its printer",
  ConnectionSource: "exhaustive switch with a `string` return type",
  LiteralExpr: "subset of `Expression`",
  MacroArgValue: "exhaustive switch with a `string` return type",
  MigrationStepDecl: "narrowed by `$type` inside `printMigration`",
  PostfixSuffix: "discriminated inside `printExpr`'s postfix chain",
  MigrationStepOwner: "cross-reference target type, never printed as a node",
  NamedDecl: "cross-reference target type",
  ProjectionSource: "cross-reference target type",
  ReadModel: "cross-reference target type",
  ResourceTarget: "cross-reference target type",
  Targetable: "cross-reference target type",
  TestSubject: "cross-reference target type",
};

describe("`.ddd` printer completeness vs the grammar", () => {
  const structuralTypes = [...new Set(STRUCTURAL_UNIONS.flatMap(concreteLeaves))].sort();

  it("covers every printable structural member union", () => {
    // sanity: reflection actually produced a meaningful set
    expect(structuralTypes.length).toBeGreaterThan(20);
  });

  for (const type of structuralTypes) {
    it(`printStructural handles ${type}`, () => {
      expect(
        isUnhandled(printStructural, type),
        `printStructural throws "unhandled node ${type}" — add a case in print-structural.ts`,
      ).toBe(false);
    });
  }

  for (const type of concreteLeaves("Expression")) {
    it(`printExpr handles ${type}`, () => {
      expect(
        isUnhandled(printExpr, type),
        `printExpr throws "unhandled node ${type}" — add a case in print-expr.ts`,
      ).toBe(false);
    });
  }

  for (const type of concreteLeaves("Statement")) {
    it(`printStmt handles ${type}`, () => {
      expect(
        isUnhandled(printStmt, type),
        `printStmt throws "unhandled node ${type}" — add a case in print-stmt.ts`,
      ).toBe(false);
    });
  }

  it("accounts for every union of the grammar", () => {
    const unions = reflection
      .getAllTypes()
      .filter((t) => reflection.getAllSubTypes(t).length > 1)
      .sort();
    const accounted = [
      ...STRUCTURAL_UNIONS,
      "Expression",
      "Statement",
      ...Object.keys(WRAPPED_UNIONS),
      ...Object.keys(NOT_PROBED),
    ].sort();
    expect(accounted).toEqual(unions);
  });

  for (const [union, wrappers] of Object.entries(WRAPPED_UNIONS)) {
    for (const [parent, wrap] of Object.entries(wrappers)) {
      // The positive control: a probe that never reaches the sub-printer would
      // report every member as handled.
      it(`the ${parent} probe reaches the ${union} dispatch`, () => {
        expect(isUnhandled(printStructural, "NoSuchNode", wrap)).toBe(true);
      });

      for (const type of concreteLeaves(union)) {
        it(`printStructural prints ${type} inside ${parent}`, () => {
          expect(
            isUnhandled(printStructural, type, wrap),
            `no print arm for ${type} in a ${parent} body — add a case in print-structural.ts`,
          ).toBe(false);
        });
      }
    }
  }
});
