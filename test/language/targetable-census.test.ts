// Census: every AST type that carries a `name` is either a traceability
// target (`Targetable` in ddd.langium — a `solution … entitles [...]` /
// `testCase … covers [...]` may name it) or listed below with the reason it
// is not a declaration of the model.  A new named construct fails here until
// it is placed on one side.  A stale exclusion (a type that no longer
// carries a name, or that became Targetable) fails too.

import { describe, expect, it } from "vitest";
import { reflection, Targetable } from "../../src/language/generated/ast.js";

/** Named AST types that are not traceability targets, with the reason. */
const NOT_TARGETS: Record<string, string> = {
  // Bindings: a name local to a body or a signature.
  LetStmt: "a local binding",
  Parameter: "a callable's parameter",
  AdapterParam: "an adapter's setting, read from its environment variable",
  UiApiParam: "a ui's handle on an api — a binding, not a declaration",
  UiChannelParam: "the removed ui channel parameter, parsed only to be refused",
  UiParamBinding: "a page argument binding",
  // Syntax that spells a name it does not declare.
  NameRef: "a use of a name",
  CallArg: "a named call argument",
  ObjectFieldInit: "a field initialiser in an object literal",
  EmitField: "a field initialiser in an `emit`",
  BuilderEntry: "a builder-call entry",
  MacroArg: "a macro argument",
  MacroCall: "a macro application",
  LoadSegment: "a path segment of a `load` clause",
  PrimitiveType: "a built-in type name",
  SlotType: "the `slot` type keyword",
  ActionType: "the `action` type keyword",
  // An actor, not a capability: a requirement covers the operations a service
  // principal runs, which are targets themselves.
  ServicePrincipal: "a service principal — an actor; the bodies it runs as are the targets",
  // A handle local to its page: named by the page body, not addressed from outside.
  UseProp: "a page-local `use` handle, read by name inside its own page",
  // Property-bag keys.
  LanguageDecl: "a language dictionary, referenced by its terms",
  LanguageTerm: "a dictionary term, matched to an aggregate by name",
  RequirementProp: "a requirement property key",
  ThemeProp: "a theme property key",
  MenuLinkProp: "a menu link property key",
  MenuMetaEntry: "a page menu property key",
  TestPrincipalClaim: "a claim of a test's principal",
  TenantSource: "the value of a deployable's `tenant:` clause, not a declaration",
  RoleDecl: "a role of the system catalogue, named bare where a gate compares the `role` claim",
  // The traceability artifacts themselves: referenced by their own TraceId.
  Requirement: "a traceability artifact, referenced by its id",
  Solution: "a traceability artifact, referenced by its id",
  TestCase: "a traceability artifact, referenced by its id",
  // Named by a string: a dotted reference cannot spell it.
  TestBlock: "named by a string literal",
  TestE2E: "named by a string literal",
  Migration: "named by a string literal",
  // Refused as a later language version, so nothing can address it.
  StepStmt: "a workflow `step` is refused (`loom.workflow-steps-later-version`)",
  // The namespace root: addresses are spelled from below the system.
  System: "the root every address is spelled from",
};

function namedTypes(): string[] {
  return reflection
    .getAllTypes()
    .filter((t) => {
      try {
        return reflection.getTypeMetaData(t).properties.name !== undefined;
      } catch {
        return false;
      }
    })
    .sort();
}

describe("Targetable census", () => {
  it("places every named AST type as a target or a reasoned exclusion", () => {
    const unplaced = namedTypes().filter(
      (t) => !reflection.isSubtype(t, Targetable.$type) && !(t in NOT_TARGETS),
    );
    expect(unplaced, "named AST types that are neither Targetable nor excluded").toEqual([]);
  });

  it("keeps no stale exclusion", () => {
    const named = new Set(namedTypes());
    const stale = Object.keys(NOT_TARGETS).filter(
      (t) => !named.has(t) || reflection.isSubtype(t, Targetable.$type),
    );
    expect(stale, "exclusions that no longer apply").toEqual([]);
  });
});
