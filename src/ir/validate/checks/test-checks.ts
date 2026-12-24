// -------------------------------------------------------------------------
// Test-body checks — `test`/`test e2e` statement legality and the
// `api.<x>.<verb>` / `ui.<x>.<verb>` magic-call resolution.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { intrinsicMatcherSig } from "../../../util/intrinsic-matchers.js";
import { lowerFirst, plural, snake } from "../../../util/naming.js";
import { isRepoVerbAt } from "../../../util/repository-contract.js";
import { routeSegmentFor } from "../../../util/storage-names.js";
import { cachedByIdRead } from "../../plan/cache.js";
import type {
  AggregateIR,
  ApiIR,
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  SubdomainIR,
  SystemIR,
  TestE2EIR,
  TestIR,
  TestStmtIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { canonicalDestroy } from "../../util/canonical-lifecycle.js";
import {
  E2E_WORKFLOW_VERBS,
  findWorkflowBySlug,
  workflowSlugHints,
} from "../../util/e2e-workflow-accessor.js";
import {
  apisServedBy,
  resolveRoutedHandler,
  routedHandlerCallHints,
} from "../../util/routed-handler.js";
import { walkTestStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { routeContractWillReport } from "./e2e-route-checks.js";
import { walkExpr } from "./shared.js";
// ---------------------------------------------------------------------------
// Aggregate-level `test "..." { ... }` body checks.
//
// Test blocks at the aggregate level have no `this` aggregate
// instance bound — they're meant for value-object invariant tests
// and pure-function exercises.  Three statement kinds are
// accepted: `let`, `expect`, `expect-throws`, plus bare
// expressions.  Anything that mutates aggregate state
// (`assign` / `add` / `remove` / `emit`) or that depends on the
// aggregate's runtime invariants (`precondition`) is structurally
// nonsensical here, and earlier versions of the generator
// silently rendered them as `// TODO: ...` comments — leaking the
// fallback into user-facing generated code.  Now caught at parse
// time with a structured diagnostic.
//
// `call` is allowed when the callee is a pure `function` (the
// usual helper-call case); rejected when it's a `private-operation`
// or unresolved `free` call (those need an aggregate instance).
// ---------------------------------------------------------------------------

export function validateAggregateTestBodies(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  // The value-object and domain-service unit tests are not walked by
  // `checkMatcherSubjects`; the locator-matcher gate still owes them coverage
  // (it lived in the AST validator, which saw every `expect`).
  for (const vo of ctx.valueObjects) {
    for (const test of vo.tests) {
      checkLocatorMatcherReceivers(
        test.statements,
        `${ctx.name}/${vo.name}.test:${test.name}`,
        diags,
      );
    }
  }
  for (const svc of ctx.domainServices) {
    for (const test of svc.tests) {
      checkLocatorMatcherReceivers(
        test.statements,
        `${ctx.name}/${svc.name}.test:${test.name}`,
        diags,
      );
    }
  }
  checkUnitTestReads(ctx, diags);
  for (const agg of ctx.aggregates) {
    for (const test of agg.tests) {
      checkMatcherSubjects(
        test.statements,
        `${ctx.name}/${agg.name}.test:${test.name}`,
        diags,
        true,
      );
      for (const stmt of test.statements) {
        const reason = testStmtRefusal(stmt, UNIT_TEST_STMT_KINDS) ?? partBuilderRefusal(stmt);
        if (!reason) continue;
        diags.push({
          severity: "error",
          code: "loom.aggregate-test-context",
          message: diagMessage("loom.aggregate-test-context", {
            name: agg.name,
            testName: test.name,
            reason,
          }),
          source: `${ctx.name}/${agg.name}.test:${test.name}`,
          origin: agg.origin,
        });
      }
    }
  }
}

/** A unit test runs one declaration in memory: nothing in it holds rows, so a
 *  repository verb on an aggregate has nothing to call.  Only the factory
 *  (`Agg.create`, or a named create) is a member of the aggregate itself.  A
 *  context `test` and a `test e2e` read through a real store and are not
 *  unit tests. */
function checkUnitTestReads(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  const integration = new Set(ctx.tests);
  eachContextBody(ctx, {}, (b) => {
    if (b.kind !== "test" || b.form !== "test" || integration.has(b.decl)) return;
    checkOneUnitTest(ctx, b.source.split("/")[1] ?? "", b.decl, b.stmts, diags);
  });
}

function checkOneUnitTest(
  ctx: BoundedContextIR,
  subject: string,
  test: TestIR,
  stmts: readonly TestStmtIR[],
  diags: LoomDiagnostic[],
): void {
  const reads = new Set<string>();
  const visit = (e: ExprIR): void => {
    if (e.kind === "call" && e.callKind === "repo-read") reads.add(e.name);
    if (e.kind !== "method-call" && e.kind !== "member") return;
    const { receiver, member } = e;
    if (receiver.kind !== "ref" || receiver.refKind === "let") return;
    const agg = ctx.aggregates.find((a) => a.name === receiver.name);
    if (!agg || member === "create" || agg.creates.some((c) => c.name === member)) return;
    reads.add(`${agg.name}.${member}`);
  };
  for (const stmt of stmts) walkTestStmtExprsDeep(stmt, visit);
  for (const call of reads) {
    diags.push({
      severity: "error",
      code: "loom.aggregate-test-context",
      message: diagMessage("loom.aggregate-test-context#repository", {
        name: subject,
        testName: test.name,
        call,
      }),
      source: `${ctx.name}/${subject}.test:${test.name}`,
      origin: test.origin,
    });
  }
}

/** An entity-part builder (`Line { qty: 1 }`) anywhere in a unit-test
 *  statement.  A part is minted by its aggregate's factory with the PARENT's
 *  id, and an aggregate test has no aggregate instance to supply one — every
 *  backend that renders the builder reaches for an ambient `this` id that a
 *  test body does not have. */
function partBuilderRefusal(stmt: TestStmtIR): string | undefined {
  let part: string | undefined;
  const visit = (e: ExprIR): void => {
    if (e.kind === "new" && part === undefined) part = e.partName;
  };
  walkTestStmtExprsDeep(stmt, visit);
  return part === undefined
    ? undefined
    : `the entity-part builder '${part} { … }' needs the owning aggregate's id, which a test body does not have.`;
}

// ---------------------------------------------------------------------------
// Context-scoped INTEGRATION test bodies (test-placement.md).
//
// The node integration renderer awaits a repository read at STATEMENT level
// (`const x = await repos.<agg>.<find>(...)`), so a find must be let-bound before
// its result is asserted.  A find written INLINE inside `expect(...)` has no
// statement to await it — reject it with a fix hint (the async-in-expression
// edition is a deferred follow-up).
// ---------------------------------------------------------------------------

export function validateContextIntegrationTests(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  const isRepoFind = (e: ExprIR): boolean => {
    if (e.kind !== "method-call" || e.receiver.kind !== "ref") return false;
    const aggName = (e.receiver as { name: string }).name;
    const repos = ctx.repositories.filter((r) => r.aggregateName === aggName);
    if (repos.length === 0) return false;
    return (
      isRepoVerbAt(e.member, "integration-test") ||
      repos.some((r) => r.finds.some((f) => f.name === e.member))
    );
  };
  const repoNames = new Set(ctx.repositories.map((r) => r.name));
  const aggNames = new Set(ctx.aggregates.map((a) => a.name));
  for (const test of ctx.tests) {
    checkMatcherSubjects(test.statements, `${ctx.name}.test:${test.name}`, diags, true);
    // The integration vocabulary is aggregate-rooted (`Order.findById`); a call
    // rooted at the repository's own name (`Orders.getById`) resolves nowhere in
    // the emitted test, so it is refused instead of rendered verbatim.
    const flagged = new Set<string>();
    const visit = (e: ExprIR): void => {
      if (e.kind !== "method-call" || e.receiver.kind !== "ref") return;
      const recv = (e.receiver as { name: string }).name;
      if (!repoNames.has(recv) || aggNames.has(recv) || flagged.has(`${recv}.${e.member}`)) return;
      flagged.add(`${recv}.${e.member}`);
      const repo = ctx.repositories.find((r) => r.name === recv);
      diags.push({
        severity: "error",
        code: "loom.integration-repository-call",
        message: diagMessage("loom.integration-repository-call", {
          name: ctx.name,
          testName: test.name,
          repo: recv,
          member: e.member,
          agg: repo?.aggregateName ?? recv,
        }),
        source: `${ctx.name}.test:${test.name}`,
        origin: ctx.origin,
      });
    };
    for (const stmt of test.statements) {
      walkTestStmtExprsDeep(stmt, visit);
    }
    for (const stmt of test.statements) {
      if (stmt.kind !== "expect" && stmt.kind !== "expect-throws") continue;
      // `toThrow(<kind>)` is UNIT-TIER ONLY, and the context-integration rung is
      // not the unit tier: it renders through each backend's
      // `integration-tests.ts`, which carries no rung and would emit a bare
      // `.rejects.toThrow()` — the author's `precondition` word silently gone.
      // Measured, not assumed: that is exactly what the node leg emitted before
      // this gate existed.  A dropped refinement is the defect this matcher was
      // built to remove, so refuse it here rather than quietly weakening the
      // claim in the one tier the emitters don't reach.
      if (stmt.kind === "expect-throws" && stmt.throwKind) {
        diags.push({
          severity: "error",
          code: "loom.throw-kind-integration-unsupported",
          message: diagMessage("loom.throw-kind-integration-unsupported", {
            kind: stmt.throwKind,
            name: ctx.name,
            testName: test.name,
          }),
          source: `${ctx.name}.test:${test.name}`,
          origin: stmt.origin ?? test.origin ?? ctx.origin,
        });
      }
      let inlineFind = false;
      walkExpr(stmt.expr, (e) => {
        if (isRepoFind(e)) inlineFind = true;
      });
      if (inlineFind) {
        diags.push({
          severity: "error",
          code: "loom.integration-find-must-bind",
          message: diagMessage("loom.integration-find-must-bind", {
            name: ctx.name,
            testName: test.name,
          }),
          source: `${ctx.name}.test:${test.name}`,
          origin: ctx.origin,
        });
      }
    }
  }
}

function invalidTestStmt(s: TestStmtIR): string | null {
  switch (s.kind) {
    case "assign":
      return `'${s.target.segments.join(".")} := ...' mutates state.`;
    case "add":
      return `'${s.target.segments.join(".")} += ...' mutates a contained collection.`;
    case "remove":
      return `'${s.target.segments.join(".")} -= ...' mutates a contained collection.`;
    case "emit":
      return `'emit ${s.eventName}' fires a domain event from an aggregate's mutator.`;
    case "precondition":
      return `'precondition' guards an operation; aggregate-level tests don't run in an op body.`;
    case "requires":
      return `'requires' is an authorization gate for per-request handlers; aggregate-level tests don't sit in a per-request scope.`;
    case "call":
      if (s.target === "private-operation") {
        return `call to private operation '${s.name}'.`;
      }
      return null; // pure function call is fine
    default:
      return null;
  }
}

/** The statement kinds a unit `test` (on an aggregate, value object or domain
 *  service) renders on every backend: each `emit/tests.ts` handles exactly
 *  `let` / `expression` / `call` / `expect` / `expect-throws`, and throws on
 *  anything else. */
const UNIT_TEST_STMT_KINDS: ReadonlySet<TestStmtIR["kind"]> = new Set([
  "let",
  "expression",
  "call",
  "expect",
  "expect-throws",
]);

/** The statement kinds a context-level integration `test` renders on every
 *  backend: each `integration-tests.ts` handles `let` / `expression` /
 *  `expect` / `expect-throws` / `principal` (an `as { … }` line), and throws
 *  on anything else. */
const INTEGRATION_TEST_STMT_KINDS: ReadonlySet<TestStmtIR["kind"]> = new Set([
  "let",
  "expression",
  "expect",
  "expect-throws",
  "principal",
]);

/** Why `s` can't appear in a test of this tier, or null when it can. Reuses
 *  the specific aggregate-test wording where there is one. */
function testStmtRefusal(s: TestStmtIR, allowed: ReadonlySet<TestStmtIR["kind"]>): string | null {
  const specific = invalidTestStmt(s);
  if (specific) return specific;
  if (allowed.has(s.kind)) return null;
  return `a '${s.kind}' statement has no test rendering.`;
}

// ---------------------------------------------------------------------------
// Test-statement vocabulary for the test tiers `validateAggregateTestBodies`
// never looked at: value-object and domain-service unit tests, and
// context-level integration tests (`loom.test-statement-invalid`).
//
// Before this gate, a `precondition` / `emit` / `:=` in any of them was
// `0 error(s)` at parse and then crashed `generate` on every backend:
// `unsupported integration-test statement 'precondition'` (node / java /
// python / elixir / .NET) and `aggregate test body contains 'emit'` (.NET /
// java / python unit renderers). The aggregate tier keeps its own code
// (`loom.aggregate-test-context`); its vocabulary is the same unit set.
// ---------------------------------------------------------------------------

export function validateTestStatementVocabulary(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
): void {
  const check = (
    owner: string,
    tests: readonly TestIR[],
    allowed: ReadonlySet<TestStmtIR["kind"]>,
    tier: string,
  ): void => {
    for (const test of tests) {
      for (const stmt of test.statements) {
        const reason = testStmtRefusal(stmt, allowed);
        if (!reason) continue;
        diags.push({
          severity: "error",
          code: "loom.test-statement-invalid",
          message: diagMessage("loom.test-statement-invalid", {
            owner,
            testName: test.name,
            reason,
            tier,
            allowed: [...allowed].join(" / "),
          }),
          source: `${owner}.test:${test.name}`,
        });
      }
    }
  };
  for (const vo of ctx.valueObjects)
    check(`value object '${vo.name}'`, vo.tests, UNIT_TEST_STMT_KINDS, "unit");
  for (const svc of ctx.domainServices) {
    check(`domain service '${svc.name}'`, svc.tests, UNIT_TEST_STMT_KINDS, "unit");
  }
  check(`context '${ctx.name}'`, ctx.tests, INTEGRATION_TEST_STMT_KINDS, "integration");
}

export function validateE2ETest(
  test: TestE2EIR,
  sys: SystemIR,
  modulesByName: Map<string, SubdomainIR>,
  diags: LoomDiagnostic[],
): void {
  const target = sys.deployables.find((d) => d.name === test.deployableName);
  if (!target) {
    // Validator (Layer ②) already catches this via the cross-ref;
    // skip downstream walks rather than crash.
    return;
  }
  const contexts = collectContexts(target, modulesByName);
  // The apis the target deployable `serves:` — the only place an explicit
  // `route … -> <Ctx>.<Handler>` binding this body may address can come from.
  const apis = apisServedBy(target, sys.apis);
  const source = `${sys.name}/${test.name}`;
  const magicId = test.kind === "ui" ? "ui" : "api";

  // Every name an e2e body may legitimately spell: the magic receivers and its
  // own `let` bindings.  Collected up front (not as the walk progresses) so a
  // forward reference reports as its own problem rather than as an unknown
  // name.
  //
  // BOTH magic ids are bound, not just this test's `magicId`.  A test's kind is
  // derived from the TARGET DEPLOYABLE's platform, not from what the body
  // spells — so an api-shaped body (`api.orders.create(…)`) aimed at a
  // UI-mounting deployable classifies as `ui` while still, correctly, spelling
  // `api`.  Binding only `magicId` rejected every such test: the whole
  // behavioral Phoenix leg failed to generate.
  const bound = new Set<string>(["api", "ui"]);
  for (const stmt of test.statements) if (stmt.kind === "let") bound.add(stmt.name);

  for (const stmt of test.statements) {
    walkStmt(stmt, (e) => checkUnresolvedRef(e, bound, test.name, source, diags));
  }

  checkMatcherSubjects(test.statements, source, diags);
  checkCachedSubjects(test, sys, target, contexts, source, diags);

  for (const stmt of test.statements) {
    const badKind = unsupportedE2EStmtKind(stmt);
    if (badKind) {
      // Mirror validateAggregateTestBodies: an e2e body only drives the
      // deployable through `api`/`ui` calls and asserts via expect.  A
      // domain-mutation / guard statement can't be lowered, and silently
      // emitting it would ship a green-but-empty test — so reject it here
      // with a source location instead of leaking a generator fallback.
      diags.push({
        severity: "error",
        code: "loom.e2e-unsupported-statement",
        message: diagMessage("loom.e2e-unsupported-statement", {
          name: test.name,
          badKind,
          magicId,
        }),
        source,
      });
      continue;
    }
    walkStmt(stmt, (e) => checkMagicCall(e, magicId, contexts, apis, source, diags));
  }
}

/**
 * A bare name in an e2e body that binds to nothing.
 *
 * `lower-expr.ts` deliberately does NOT resolve enum values (or any
 * context-scoped name) inside an e2e test — there is no single enclosing
 * context to resolve against, since one body may drive several — so bare names
 * lower to `refKind: "unknown"` and the e2e renderer emits them VERBATIM.
 * That is exactly right for a `let` local, and silently wrong for everything
 * else: `api.orders.update(o, { status: Placed })` lowered to an unknown ref
 * and emitted `status: Placed`, an undefined identifier.  Valid `.ddd` in,
 * uncompilable TypeScript out, with no diagnostic anywhere in between — the
 * silent-codegen class this repo keeps finding by compiling its own output.
 *
 * An e2e test speaks WIRE, not domain: it POSTs JSON and reads JSON back.  So
 * the fix for the enum case is to write the serialized string (`"Placed"`),
 * which is what the backend actually sends and receives, and the message says
 * so.
 */
function checkUnresolvedRef(
  e: ExprIR,
  bound: ReadonlySet<string>,
  testName: string,
  source: string,
  diags: LoomDiagnostic[],
): void {
  // The CALL twin of the same hole.  A name applied to arguments lowers to a
  // `callKind: "free"` Call (never a `ref`), which the renderer also emits
  // VERBATIM — so `expect(number(t.revenue)).toBe(40)` shipped `number(...)`,
  // a ReferenceError in the generated suite, past a bare-name gate that only
  // looked at `ref`.  Everything an e2e body may legitimately call lowers to
  // something else first (`money("…")`/`decimal(x)` → convert, `now()` →
  // literal), so a residual free call is always an undefined identifier.
  if (e.kind === "call" && e.callKind === "free") {
    diags.push({
      severity: "error",
      code: "loom.e2e-unresolved-call",
      message: diagMessage("loom.e2e-unresolved-call", { testName, name: e.name }),
      source,
    });
    return;
  }
  if (e.kind !== "ref" || e.refKind !== "unknown" || bound.has(e.name)) return;
  diags.push({
    severity: "error",
    code: "loom.e2e-unresolved-ref",
    message: diagMessage("loom.e2e-unresolved-ref", { testName, name: e.name }),
    source,
  });
}

/** Statement kinds an e2e test body cannot lower (domain mutations and
 *  operation guards have no meaning when driving a deployable over HTTP /
 *  the browser).  Returns the offending kind, or null when supported. */
function unsupportedE2EStmtKind(s: TestStmtIR): string | null {
  switch (s.kind) {
    case "expect":
    case "expect-throws":
    case "let":
    case "expression":
    case "call":
    // An `as { … }` line switches the principal; a ui block carrying one is
    // `loom.e2e-principal-ui`.
    case "principal":
    // An `in { tenant }` line sets the operating tenant (`loom.tenancy-test-tenant-context-placement`
    // refuses it in a ui block).
    case "org-context":
    // `advance 31d` moves the clock (`loom.e2e-advance-placement` refuses it in
    // a ui block).
    case "advance":
    // `settle`, `expect(settle).toPark()` and `fail send X` act on delivery
    // (`loom.settle-placement` refuses them in a ui block).
    case "settle":
    case "expect-park":
    case "fail-send":
      return null;
    default:
      return s.kind;
  }
}

function walkStmt(s: TestStmtIR, visit: (e: ExprIR) => void): void {
  if (
    s.kind === "expect" ||
    s.kind === "expect-throws" ||
    s.kind === "let" ||
    s.kind === "expression"
  ) {
    walkExpr(s.expr, visit);
  }
  if (s.kind === "call") {
    for (const a of s.args) walkExpr(a, visit);
  }
}

/** Strip `optional` wrappers — `string?` is still a string for containment,
 *  and `tags: string[]?` is still a collection. */
function unwrapOptional(t: TypeIR): TypeIR {
  return t.kind === "optional" ? unwrapOptional(t.inner) : t;
}

/** A short, author-facing spelling of a resolved type, for the refusal text. */
function typeLabel(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "array":
      return `${typeLabel(t.element)}[]`;
    case "optional":
      return `${typeLabel(t.inner)}?`;
    case "id":
      return `${t.targetName} id`;
    default:
      return t.kind === "enum" || t.kind === "valueobject" || t.kind === "entity" ? t.name : t.kind;
  }
}

/** The SUBJECT of a matcher call, with `.not.` peeled — and its resolved type.
 *
 *  `expr.receiverType` is the type of `expr.receiver`, which for a negated
 *  assertion is the synthetic `.not` member rather than the asserted value.
 *  Peel it the same way every emitter does, and take the type from the `.not`
 *  node's OWN receiverType so the subject's real type reaches the check. */
function matcherSubject(expr: ExprIR & { kind: "method-call" }): {
  subject: ExprIR;
  type: TypeIR;
} {
  let receiver = expr.receiver;
  let type = expr.receiverType;
  if (receiver.kind === "member" && receiver.member === "not") {
    type = receiver.receiverType;
    receiver = receiver.receiver;
  }
  const subject = receiver.kind === "paren" ? receiver.inner : receiver;
  return { subject, type };
}

const ORDERING_MATCHERS: ReadonlySet<string> = new Set([
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeLessThan",
  "toBeLessThanOrEqual",
]);
const NUMERIC: ReadonlySet<string> = new Set(["int", "long", "decimal", "money"]);
const TEMPORAL: ReadonlySet<string> = new Set(["datetime", "date"]);

/** A unit `test` compares in-memory values, so a matcher the subject's type
 *  cannot satisfy passes on an untyped target and does not compile (or fails)
 *  on a typed one.  Only a LITERAL argument is judged: its type is known
 *  without inference.  (`test e2e` reads wire values — money is a string there
 *  — and is not judged.) */
function checkMatcherLiteralType(
  e: ExprIR,
  source: string,
  diags: LoomDiagnostic[],
  seen: Set<ExprIR>,
): void {
  if (e.kind !== "method-call" || !e.isIntrinsicMatcher) return;
  const ordering = ORDERING_MATCHERS.has(e.member);
  if ((e.member !== "toBe" && !ordering) || seen.has(e)) return;
  seen.add(e);
  const { subject, type } = matcherSubject(e);
  const t = unwrapOptional(type);
  const prim = t.kind === "primitive" ? t.name : undefined;
  const arg = e.args[0];
  const lit = arg?.kind === "literal" ? arg.lit : undefined;
  let bad = false;
  if (ordering) {
    bad =
      (prim !== undefined && !NUMERIC.has(prim) && !TEMPORAL.has(prim)) ||
      t.kind === "enum" ||
      t.kind === "id";
  } else if (lit === "string") {
    bad = t.kind === "enum" || (prim !== undefined && (NUMERIC.has(prim) || prim === "bool"));
  } else if (lit === "int" || lit === "long" || lit === "decimal" || lit === "money") {
    bad = t.kind === "enum" || prim === "string" || prim === "bool";
  } else if (lit === "bool") {
    bad = t.kind === "enum" || (prim !== undefined && prim !== "bool");
  }
  if (!bad) return;
  diags.push({
    severity: "error",
    code: "loom.matcher-type-mismatch",
    message: diagMessage("loom.matcher-type-mismatch", {
      actual: exprLabel(subject),
      type: typeLabel(t),
      matcher: e.member,
    }),
    source,
  });
}

/** `toContain` is ONE matcher with TWO lowerings, picked by the subject's
 *  type: membership for a collection, substring for a string.  There is no
 *  third lowering, so any other subject has to be refused — and the IR is the
 *  first phase where the resolved type is available to refuse it.
 *
 *  Left unchecked, each backend's emitter would pick its own answer for, say,
 *  an `int` subject: python would emit `assert 3 in 7` (a TypeError at run
 *  time), java a `.contains` that does not compile, vitest a matcher that
 *  fails with a confusing message.  One refusal here, at the author's span,
 *  replaces five different downstream failures. */
function checkContainReceiver(
  e: ExprIR,
  source: string,
  diags: LoomDiagnostic[],
  seen: Set<ExprIR>,
): void {
  if (e.kind !== "method-call" || !e.isIntrinsicMatcher || e.member !== "toContain") return;
  if (seen.has(e)) return;
  seen.add(e);
  const { subject, type } = matcherSubject(e);
  const t = unwrapOptional(type);
  if (t.kind === "array") return;
  if (t.kind === "primitive" && t.name === "string") return;
  diags.push({
    severity: "error",
    code: "loom.contain-receiver-invalid",
    message: diagMessage("loom.contain-receiver-invalid", {
      actual: exprLabel(subject),
      type: typeLabel(t),
    }),
    source,
  });
}

/** `toBeAbsent()` rewrites its assertion onto the RECEIVER — the generated
 *  `expect("estimate" in read).toBe(false)` needs an object and a key, which
 *  only a field read supplies.  Anything else would reach `renderExpectStmt`'s
 *  compiler-invariant throw and kill `generate system` with a stack trace, so
 *  name it here instead (the shape audit 2026-09-03 F6 found for locator
 *  matchers: validates clean, then crashes the compiler). */
function checkAbsentReceiver(
  e: ExprIR,
  source: string,
  diags: LoomDiagnostic[],
  seen: Set<ExprIR>,
): void {
  if (e.kind !== "method-call" || !e.isIntrinsicMatcher || e.member !== "toBeAbsent") return;
  if (seen.has(e)) return;
  seen.add(e);
  const { subject } = matcherSubject(e);
  if (subject.kind === "member") return;
  diags.push({
    severity: "error",
    code: "loom.absent-receiver-invalid",
    message: diagMessage("loom.absent-receiver-invalid", { actual: exprLabel(subject) }),
    source,
  });
}

/** Best-effort author-facing rendering of an expression, for a message. */
function exprLabel(e: ExprIR): string {
  if (e.kind === "member") return `${exprLabel(e.receiver)}.${e.member}`;
  if (e.kind === "ref") return e.name;
  if (e.kind === "paren") return exprLabel(e.inner);
  if (e.kind === "literal") return String(e.value);
  return `the asserted expression`;
}

/** Both matcher-subject checks, over every expression in one test body. */
export function checkMatcherSubjects(
  statements: readonly TestStmtIR[],
  source: string,
  diags: LoomDiagnostic[],
  inMemory = false,
): void {
  const seen = new Set<ExprIR>();
  const judged = new Set<ExprIR>();
  for (const stmt of statements) {
    walkStmt(stmt, (e) => {
      checkContainReceiver(e, source, diags, seen);
      checkAbsentReceiver(e, source, diags, seen);
      if (inMemory) checkMatcherLiteralType(e, source, diags, judged);
    });
  }
  checkLocatorMatcherReceivers(statements, source, diags);
}

/** `loom.locator-matcher-receiver` — a LOCATOR matcher (`toHaveText` /
 *  `toHaveCount` / `toBeVisible`) asserts against a live DOM node, so its
 *  subject must be something the ui e2e renderer can turn into a Playwright
 *  `Locator`: `<row>.<field>` where `<row>` is `let`-bound in the same body to
 *  `ui.<aggregate>.getById(…)` or `ui.<aggregate>.create(…)` (the two calls
 *  that put a row on screen — `renderExplicitMatcher` / `pageHandleExpr` in
 *  `ui-e2e-render.ts`), and `<field>` is not the page object's own `id`.
 *  Anything else reached `renderExpectStmt`'s compiler-invariant throw and
 *  killed `generate system` (audit 2026-09-03 F6).  In a unit / integration
 *  test, or an api e2e body, no such row exists, so every locator matcher is
 *  refused.  Moved here from the AST validator (`validators/match.ts`), which
 *  re-derived the handle rule from syntax (M-T5.42 V15). */
export function checkLocatorMatcherReceivers(
  statements: readonly TestStmtIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  const rows = new Set<string>();
  for (const stmt of statements) {
    if (stmt.kind === "let" && isUiRowCall(stmt.expr)) rows.add(stmt.name);
  }
  for (const stmt of statements) {
    if (stmt.kind !== "expect") continue;
    const e = stmt.expr;
    if (e.kind !== "method-call" || !e.isIntrinsicMatcher) continue;
    if (intrinsicMatcherSig(e.member)?.on !== "locator") continue;
    const { subject } = matcherSubject(e);
    const isRowField =
      subject.kind === "member" &&
      subject.member !== "id" &&
      subject.receiver.kind === "ref" &&
      rows.has(subject.receiver.name);
    if (isRowField) continue;
    diags.push({
      severity: "error",
      code: "loom.locator-matcher-receiver",
      message: diagMessage("loom.locator-matcher-receiver", {
        matcher: e.member,
        actual: exprLabel(subject),
      }),
      source,
    });
  }
}

/** `ui.<slug>.getById(…)` / `ui.<slug>.create(…)`. */
function isUiRowCall(e: ExprIR): boolean {
  if (e.kind !== "method-call" || (e.member !== "getById" && e.member !== "create")) return false;
  const r = e.receiver;
  return (
    r.kind === "member" &&
    r.member !== "workflows" &&
    r.receiver.kind === "ref" &&
    r.receiver.name === "ui"
  );
}

function checkMagicCall(
  e: ExprIR,
  magicId: "api" | "ui",
  contexts: BoundedContextIR[],
  apis: readonly ApiIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  // Match `<magicId>.<aggregateSlug>.<method>(...)`.
  if (e.kind !== "method-call") return;
  // …and REFUSE the one-level `<magicId>.<name>(...)`, which has no shape at
  // all: every call this harness can address is two-level, resolved against
  // the aggregate / projection / workflow slug sets below.  Falling through
  // silently is what made it dangerous — `e2e-render.ts`'s `matchApiCall`
  // mirrors this same match and returns null, so the call was rendered as an
  // ordinary expression against a bare `api` identifier the emitted file never
  // binds (`api is not defined` at run time), and when the name happened to
  // collide with a collection intrinsic it MIS-COMPILED instead:
  // `api.sum({ a: 2, b: 3 })` became
  // `(api).reduce((__acc, __x) => __acc + __num((({ a: 2, b: 3 }))(__x)), 0)`.
  // Both shapes validated with 0 errors before this arm.
  //
  // Explicit `route … -> <Handler>` routes are the shape that reaches for this
  // form, and the harness genuinely cannot address them yet — that gap is
  // tracked separately; this makes it an honest refusal rather than a silent
  // miscompile.
  if (e.receiver.kind === "ref" && e.receiver.name === magicId) {
    diags.push({
      severity: "error",
      code: "loom.e2e-unaddressable-call",
      message: diagMessage("loom.e2e-unaddressable-call", { magicId, method: e.member }),
      source,
    });
    return;
  }
  if (e.receiver.kind !== "member") return;
  const r = e.receiver;
  if (r.receiver.kind !== "ref" || r.receiver.name !== magicId) return;
  const aggregateSlug = r.member;
  const method = e.member;
  // The reserved `workflows` slug — `ui.workflows.<name>({…})` drives the
  // workflow FORM page object (`renderWorkflowCall`, `ui-e2e-render.ts`).
  //
  // SCOPED TO `ui` DELIBERATELY.  This arm used to accept `api` too, "for
  // symmetry so backend-side dispatchers see a consistent IR shape" — but no
  // backend-side dispatcher was ever written: `renderApiCall` has no
  // `workflows` case, so `api.workflows.<name>(…)` validated clean and then
  // killed `generate system` with an unhandled `Error: e2e: unknown aggregate
  // 'api.workflows'` and a Node stack trace, on a source `ddd parse` had just
  // reported as `0 error(s), 0 warning(s)`.  A validator arm with no renderer
  // arm is not a feature, it is a crash with a certificate.
  //
  // The api side reaches the orchestration tier through the WORKFLOW'S OWN
  // NAME instead (M-T5.36 F5): `api.<wf>.run(…)` / `.instances()` /
  // `.instance(key)`, resolved a few lines below by `findWorkflowBySlug`.  So
  // `api.workflows.<name>` now falls through to the unresolved-slug arm and
  // gets `loom.e2e-unknown-aggregate`, whose message lists the deployable's
  // workflows under exactly that shipped spelling — the refusal names the fix.
  if (magicId === "ui" && aggregateSlug === "workflows") {
    const wf = contexts
      .flatMap((c) => c.workflows)
      .find((w) => lowerFirst(w.name) === method || snake(w.name) === method);
    if (!wf) {
      const known = contexts
        .flatMap((c) => c.workflows.map((w) => lowerFirst(w.name)))
        .sort()
        .join(", ");
      diags.push({
        severity: "error",
        code: "loom.e2e-unknown-workflow",
        message: diagMessage("loom.e2e-unknown-workflow", {
          magicId,
          method,
          known: known || "(none)",
        }),
        source,
      });
    }
    return;
  }
  // A folded projection's read surface (projection.md): `api.<proj>.byKey(k)` /
  // `.list()` read `GET /projections/<snake>`.  Resolved before the aggregate
  // lookup — the read verbs (`byKey`/`list`) are projection-only.  Only `api`
  // tests reach a projection (the UI has no projection-read page object).
  if (magicId === "api") {
    const proj = contexts
      .flatMap((c) => c.projections)
      .find((p) => lowerFirst(p.name) === aggregateSlug || snake(p.name) === aggregateSlug);
    if (proj) {
      if (method === "byKey" || method === "list") return;
      diags.push({
        severity: "error",
        code: "loom.e2e-unknown-method",
        message: diagMessage("loom.e2e-unknown-method#projection", {
          magicId,
          aggregateSlug,
          method,
        }),
        source,
      });
      return;
    }
  }
  const agg = findAggregateBySlug(aggregateSlug, contexts);
  if (!agg) {
    // The WORKFLOW accessor (M-T5.36 F5): `api.<wf>.run(…)` / `.instances()` /
    // `.instance(key)`, with the workflow's own name in the slug position.
    //
    // Resolved only once the aggregate lookup has FAILED, deliberately.  A
    // workflow and an aggregate cannot share a name inside one context
    // (`loom.workflow-name-collision`), but that guard compares names, not
    // SLUGS — an aggregate is addressed by its plural (`routeSegmentFor("Order")`
    // = `orders`), so a `workflow Orders` beside an `aggregate Order` slugs
    // identically and passes it, as does any collision across the several
    // contexts one deployable hosts.  Aggregate-first therefore cannot change
    // the meaning of a call that resolves today; workflow-first could.
    if (magicId === "api") {
      const wf = findWorkflowBySlug(aggregateSlug, contexts);
      if (wf) {
        // Whether the three ROUTES exist is a different question, asked by
        // `e2e-route-checks.ts` against the same predicates the backends gate
        // their emission on — exactly the split the aggregate verbs already
        // use (this file accepts `create` by name; that one asks whether a
        // `POST /api/<aggs>` was mounted).
        if (!E2E_WORKFLOW_VERBS.includes(method)) {
          diags.push({
            severity: "error",
            code: "loom.e2e-unknown-method",
            message: diagMessage("loom.e2e-unknown-method#workflow", {
              magicId,
              aggregateSlug,
              method,
              knownVerbs: E2E_WORKFLOW_VERBS.join(", "),
            }),
            source,
          });
        }
        return;
      }
    }
    // An explicit `route <METHOD> <PATH> -> <Ctx>.<Handler>` binding, addressed
    // as `api.<contextSlug>.<handlerName>(…)` — the same two-level shape, with
    // the context in the slug position.  Tried only after the aggregate AND
    // workflow lookups fail, mirroring `renderApiCall`'s own precedence
    // (`e2e-render.ts`), so a context whose name slugs like an aggregate or a
    // workflow changes nothing.
    if (magicId === "api" && resolveRoutedHandler(aggregateSlug, method, contexts, apis)) return;
    const known = contexts
      .flatMap((c) => c.aggregates.map((a) => routeSegmentFor(a.name)))
      .sort()
      .join(", ");
    const routed = magicId === "api" ? routedHandlerCallHints(contexts, apis) : [];
    // …and the workflows too.  This message used to name only aggregates, so a
    // body reaching for the orchestration tier was told its workflow was an
    // unknown AGGREGATE — which reads as a typo and sent the testability audit
    // looking for one, rather than as "that tier is unreachable from here".
    // Now the slug that resolves to nothing is told what it could have named.
    const knownWorkflows = workflowSlugHints(contexts).join(", ");
    diags.push({
      severity: "error",
      code: "loom.e2e-unknown-aggregate",
      message: diagMessage("loom.e2e-unknown-aggregate", {
        magicId,
        aggregateSlug,
        known: known || "(none)",
        knownWorkflows: knownWorkflows || "(none)",
        routed: routed.length > 0 ? ` Routed handlers: ${routed.join(", ")}.` : "",
      }),
      source,
    });
    return;
  }
  if (method === "create" || method === "getById") return;
  // An abstract base's list read is its polymorphic read.  The verb name
  // resolves; whether this base routes it is `e2e-route-checks.ts`'s question.
  if (agg.isAbstract && method === "all") return;
  // The CANONICAL destroy (`DELETE /api/<aggs>/{id}`).  It lives on
  // `canonicalDestroy(agg)`, NOT in `agg.operations` (lowering keeps the
  // lifecycle actions in their own arrays), so without this arm the verb the
  // route derivation exposes was rejected as an unknown method — the route
  // existed on all five backends and no `test e2e` body could reach it.
  // Gated on `canonicalDestroy` exactly as `deriveAggregateOperations` gates
  // the DELETE route: a NAMED destroy (`destroy archive { }`) has no route, so
  // it must keep falling through to the unknown-method error below.
  if (method === "destroy" && canonicalDestroy(agg)) return;
  const isPublicOp = agg.operations.some((o) => o.visibility === "public" && o.name === method);
  if (isPublicOp) return;
  // Find queries — search every context's repositories for one
  // serving this aggregate.
  const repo = contexts.flatMap((c) => c.repositories).find((r) => r.aggregateName === agg.name);
  const isFind = (repo?.finds ?? []).some((f) => f.name === method);
  if (isFind) return;
  // Entity history (docs/audit.md): `api.<agg>.history(id)` → `GET
  // /<agg>/{id}/history`.  Checked against `historyFind` rather than `finds` —
  // the derived history read sits beside them (see `RepositoryIR.historyFind`),
  // so an aggregate that is not `audited` has no history to call and the
  // unknown-method error below is the right answer.
  if (method === "history" && repo?.historyFind) return;
  // Same fallback as the unresolved-slug arm above, one level along: the slug
  // named an aggregate but the verb is none of its own, and a routed handler
  // whose CONTEXT slugs the same way may still answer it.
  if (magicId === "api" && resolveRoutedHandler(aggregateSlug, method, contexts, apis)) return;

  // ONE MISTAKE, ONE DIAGNOSTIC.  This arm and `e2e-route-checks.ts` ask two
  // different questions of the same call — does the verb NAME resolve, and does
  // it resolve to a ROUTE — and for a verb that is neither, both answered:
  // `api.widgets.noSuchOperation(w)` raised `loom.e2e-unknown-method` AND
  // `loom.e2e-unrouted-verb`, one typo described twice with two near-identical
  // "available" lists to read.
  //
  // The ROUTING answer is the one that survives, because it is the one that
  // names the fix — for `destroy` on an aggregate with no canonical destroy it
  // says *add `has crud`, or an unnamed `destroy { }`; a NAMED destroy is a
  // domain command and gets no DELETE route*, where this arm can only list what
  // else exists.  So this arm defers whenever that check will speak, and speaks
  // itself for everything it does not reach (a projection verb, a workflow, a
  // slug it has no ground truth for).
  //
  // The predicate is a call INTO that check's own decision, never a second copy
  // of the routing rule: a copy would drift and leave a call with two
  // diagnostics again — or, worse, with none.
  if (routeContractWillReport(magicId, { slug: aggregateSlug, verb: method }, contexts, apis))
    return;

  const ops = agg.operations.filter((o) => o.visibility === "public").map((o) => o.name);
  const finds = (repo?.finds ?? []).map((f) => f.name);
  const knownVerbs = [
    "create",
    "getById",
    ...(canonicalDestroy(agg) ? ["destroy"] : []),
    ...(repo?.historyFind ? ["history"] : []),
    ...ops,
    ...finds,
  ];
  diags.push({
    severity: "error",
    code: "loom.e2e-unknown-method",
    message: diagMessage("loom.e2e-unknown-method#aggregate-verb", {
      magicId,
      aggregateSlug,
      method,
      knownVerbs: knownVerbs.join(", "),
    }),
    source,
  });
}

/** `expect(api.<aggregates>.getById(<id>)).toBeCached()` — the by-id api read
 *  of an aggregate the target deployable caches.  Anything else could never
 *  hold, or would reach the e2e renderer with nothing to ask. */
function checkCachedSubjects(
  test: TestE2EIR,
  sys: SystemIR,
  target: DeployableIR,
  contexts: BoundedContextIR[],
  source: string,
  diags: LoomDiagnostic[],
): void {
  const seen = new Set<ExprIR>();
  const report = (message: string) =>
    diags.push({ severity: "error", code: "loom.cached-subject-invalid", message, source });
  for (const stmt of test.statements) {
    walkStmt(stmt, (e) => {
      if (e.kind !== "method-call" || !e.isIntrinsicMatcher || e.member !== "toBeCached") return;
      if (seen.has(e)) return;
      seen.add(e);
      if (test.kind === "ui") {
        report(diagMessage("loom.cached-subject-invalid#ui", { deployable: target.name }));
        return;
      }
      const { subject } = matcherSubject(e);
      const slug =
        subject.kind === "method-call" &&
        subject.member === "getById" &&
        subject.receiver.kind === "member" &&
        subject.receiver.receiver.kind === "ref" &&
        subject.receiver.receiver.name === "api"
          ? subject.receiver.member
          : undefined;
      const agg = slug === undefined ? undefined : findAggregateBySlug(slug, contexts);
      if (!agg) {
        report(diagMessage("loom.cached-subject-invalid#shape", { actual: exprLabel(subject) }));
        return;
      }
      const ctx = contexts.find((c) => c.aggregates.includes(agg));
      if (!ctx || !cachedByIdRead(sys, ctx, agg.name, target)) {
        report(
          diagMessage("loom.cached-subject-invalid#uncached", {
            aggregate: agg.name,
            deployable: target.name,
          }),
        );
      }
    });
  }
}

function collectContexts(
  d: DeployableIR,
  modulesByName: Map<string, SubdomainIR>,
): BoundedContextIR[] {
  // D-STORAGE-SPLIT: d.contextNames lists bounded-context names
  // directly.  Walk every subdomain looking for matches by name.
  const want = new Set(d.contextNames);
  const out: BoundedContextIR[] = [];
  for (const m of modulesByName.values()) {
    for (const c of m.contexts) if (want.has(c.name)) out.push(c);
  }
  return out;
}

function findAggregateBySlug(slug: string, contexts: BoundedContextIR[]): AggregateIR | undefined {
  for (const c of contexts) {
    for (const a of c.aggregates) {
      if (lowerFirst(a.name) === slug) return a;
      if (routeSegmentFor(a.name) === slug) return a;
      if (lowerFirst(plural(a.name)) === slug) return a;
    }
  }
  return undefined;
}
