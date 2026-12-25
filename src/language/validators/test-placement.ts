// Placement rules for the unit / integration `test` block (test-placement.md).
//
// A `test` resolves its home subject — an aggregate, a value object /
// domain service, or a bounded context (the integration rung)
// — from the `for <Subject>` head if present, else from its enclosing
// declaration.  The structural rules, enforced here so a misplaced test surfaces
// a themed diagnostic instead of a parse error:
//
//   - Nested in a SUBJECT decl (aggregate / value object / domain service):
//     containment fixes the subject, so any `for` is redundant
//     (`loom.test-redundant-for`).
//   - Nested in a `context`: no `for` → a context integration test (subject = the
//     enclosing context); `for <Agg|VO|Service>` → a legit hoisted subject test;
//     `for <that same context>` → redundant (`loom.test-redundant-for`).
//   - At file root (no enclosing subject): `for` is REQUIRED
//     (`loom.test-needs-target`).
//
// A `for` naming a non-testable / unknown target is already a linker error (the
// typed `[TestSubject:ID]` cross-reference), so there is no themed `bad-target`.
//
// Context integration tests are emitted by every backend, so a
// `loom.context-test-unsupported` WARNING is raised only when no backend
// deployable hosts the target context (nothing would run the test).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { PRINCIPAL_ROLE } from "../../util/principal.js";
import {
  type BoundedContext,
  isAggregate,
  isBoolLit,
  isBoundedContext,
  isDeployable,
  isDomainService,
  isListLit,
  isNameRef,
  isStringLit,
  isTestAdvance,
  isTestBlock,
  isTestE2E,
  isTestFailSend,
  isTestPrincipal,
  isTestTenantContext,
  isValueObject,
  type Model,
  type TestAdvance,
  type TestFailSend,
  type TestPrincipal,
  type TestTenantContext,
} from "../generated/ast.js";
import { isSettleLine } from "../settle-line.js";
import { platformOwnsBackend } from "./data/platform-rules.js";
import { modelContents } from "./model-contents.js";

/** True when a backend deployable hosts this context — every backend emits a
 *  runnable context integration test (test-placement.md). */
function integrationBackendHostsContext(model: Model, ctx: BoundedContext): boolean {
  for (const node of modelContents(model)) {
    if (isDeployable(node) && platformOwnsBackend(node.platform)) {
      if (node.contextRefs.some((r) => r.ref === ctx)) return true;
    }
  }
  return false;
}

/** The AST half of the `as { … }` principal clause: each value is a string
 *  literal, a bool literal or a list of string literals (a `role` may be the bare
 *  name of a catalogue role), and no claim is set twice.  Whether a
 *  claim names a declared `user` field of a matching type is checked in IR
 *  validation, where the system's user block is resolved across files. */
function checkPrincipalClaims(principal: TestPrincipal, accept: ValidationAcceptor): void {
  const seen = new Set<string>();
  for (const claim of principal.claims) {
    if (seen.has(claim.name)) {
      accept("error", diagMessage("loom.test-principal-duplicate-claim", { name: claim.name }), {
        node: claim,
        property: "name",
        code: "loom.test-principal-duplicate-claim",
      });
    }
    seen.add(claim.name);
    const v = claim.value;
    const literal =
      (claim.name === PRINCIPAL_ROLE && isNameRef(v)) ||
      isStringLit(v) ||
      isBoolLit(v) ||
      (isListLit(v) && v.elements.every((e) => isStringLit(e)));
    if (!literal) {
      accept("error", diagMessage("loom.test-principal-value", { name: claim.name }), {
        node: claim,
        property: "value",
        code: "loom.test-principal-value",
      });
    }
  }
}

/** The keys of an `in { … }` line: `tenant` and `reason`, each at most once. */
function checkTenantContextKeys(line: TestTenantContext, accept: ValidationAcceptor): void {
  const seen = new Set<string>();
  for (const entry of line.entries) {
    const known = entry.key === "tenant" || entry.key === "reason";
    if (!known || seen.has(entry.key)) {
      accept("error", diagMessage("loom.tenancy-test-tenant-key-unknown", { key: entry.key }), {
        node: entry,
        property: "key",
        code: "loom.tenancy-test-tenant-key-unknown",
      });
    }
    seen.add(entry.key);
  }
}

/** `fail` is the one verb written before `send`. */
function checkSendVerb(line: TestFailSend, accept: ValidationAcceptor): void {
  if (line.verb === "fail") return;
  accept("error", diagMessage("loom.settle-send-verb", { verb: line.verb }), {
    node: line,
    property: "verb",
    code: "loom.settle-send-verb",
  });
}

/** `advance` is the one verb that takes a duration. */
function checkTimedVerb(line: TestAdvance, accept: ValidationAcceptor): void {
  if (line.verb === "advance") return;
  accept("error", diagMessage("loom.test-duration-verb", { verb: line.verb }), {
    node: line,
    property: "verb",
    code: "loom.test-duration-verb",
  });
}

export function checkTestPlacement(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isTestE2E(node)) {
      for (const line of node.body.filter(isTestTenantContext))
        checkTenantContextKeys(line, accept);
      if (node.principal) checkPrincipalClaims(node.principal, accept);
      for (const line of node.body.filter(isTestPrincipal)) checkPrincipalClaims(line, accept);
      for (const line of node.body.filter(isTestAdvance)) checkTimedVerb(line, accept);
      for (const line of node.body.filter(isTestFailSend)) checkSendVerb(line, accept);
    }
    if (!isTestBlock(node)) continue;
    for (const line of node.body.filter((s) => isTestFailSend(s) || isSettleLine(s))) {
      accept("error", diagMessage("loom.settle-placement", { test: node.name }), {
        node: line,
        code: "loom.settle-placement",
      });
    }
    for (const line of node.body.filter(isTestAdvance)) {
      checkTimedVerb(line, accept);
      accept("error", diagMessage("loom.e2e-advance-placement", { test: node.name }), {
        node: line,
        property: "amount",
        code: "loom.e2e-advance-placement",
      });
    }
    const c = node.$container;
    const inSubjectDecl = isAggregate(c) || isValueObject(c) || isDomainService(c);
    const inContext = isBoundedContext(c);
    const target = node.target?.ref;

    if (inSubjectDecl && node.target) {
      accept(
        "error",
        diagMessage("loom.test-redundant-for#a-nested-test-already-belongs", {
          $refText: node.target.$refText,
        }),
        { node, property: "target", code: "loom.test-redundant-for" },
      );
    } else if (inContext && target === c) {
      accept(
        "error",
        diagMessage("loom.test-redundant-for#a-test-nested-in-context", {
          name: c.name,
          $refText: node.target?.$refText,
        }),
        { node, property: "target", code: "loom.test-redundant-for" },
      );
    } else if (!inSubjectDecl && !inContext && !node.target) {
      accept("error", diagMessage("loom.test-needs-target", { name: JSON.stringify(node.name) }), {
        node,
        property: "name",
        code: "loom.test-needs-target",
      });
    }

    // Honest gate: a context integration test emits only where a backend
    // deployable hosts the target context. Warn when none does.
    // A context test targets a context: `for <Ctx>`, or nested in a context with
    // no `for` (or `for` restating that context).  A context-nested `for <Agg>`
    // is a hoisted AGGREGATE test, not a context test.
    const ctxNode: BoundedContext | undefined =
      target != null && isBoundedContext(target)
        ? target // `for <Ctx>` (a `for <that ctx>` restatement lands here too)
        : inContext && !target
          ? (c as BoundedContext) // nested in a context with no `for`
          : undefined;
    // The principal clause runs only where a principal reaches the code under
    // test: the context integration rung (and `test e2e`, handled above), and
    // an aggregate unit test's head clause — the actor its operation calls run
    // as, gates included.  A body line that switches the actor mid-test is the
    // context rung's.
    const aggregateUnit = !ctxNode && (isAggregate(c) || (target != null && isAggregate(target)));
    const principals = [
      ...(node.principal ? [node.principal] : []),
      ...node.body.filter(isTestPrincipal),
    ];
    for (const principal of principals) {
      if (ctxNode || (aggregateUnit && principal === node.principal)) {
        checkPrincipalClaims(principal, accept);
      } else {
        accept(
          "error",
          diagMessage("loom.test-principal-placement", { name: JSON.stringify(node.name) }),
          { node: principal, code: "loom.test-principal-placement" },
        );
      }
    }
    if (ctxNode && !integrationBackendHostsContext(model, ctxNode)) {
      accept("warning", diagMessage("loom.context-test-unsupported", { name: ctxNode.name }), {
        node,
        property: "name",
        code: "loom.context-test-unsupported",
      });
    }
  }
}
