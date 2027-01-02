// -------------------------------------------------------------------------
// Test-body checks — `test`/`test e2e` statement legality.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { intrinsicMatcherSig } from "../../../util/intrinsic-matchers.js";
import { isRepoVerbAt } from "../../../util/repository-contract.js";
import { serviceOpReadRepos } from "../../plan/service-read-repos.js";
import type {
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  SystemIR,
  TestE2EIR,
  TestIR,
  TestStmtIR,
  TypeIR,
} from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { walkTestStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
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
        "memory",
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

/** `loom.test-foreign-aggregate`: a generated test imports the aggregates and opens the
 *  repositories of its own context, so another context's aggregate resolves to nothing. */
export function validateTestForeignAggregates(
  ctx: BoundedContextIR,
  diags: LoomDiagnostic[],
  allCtxs: readonly BoundedContextIR[],
): void {
  const own = new Set(ctx.aggregates.map((a) => a.name));
  const homes = new Map<string, string>();
  for (const other of allCtxs) {
    for (const { name } of other.aggregates) {
      if (!own.has(name) && !homes.has(name)) homes.set(name, other.name);
    }
  }
  if (homes.size === 0) return;
  eachContextBody(ctx, {}, (b) => {
    if (b.kind !== "test" || b.form !== "test") return;
    const named = new Set<string>();
    for (const stmt of b.stmts) {
      walkTestStmtExprsDeep(stmt, (e) => {
        if (e.kind === "ref" && e.refKind === "unknown" && homes.has(e.name)) named.add(e.name);
      });
    }
    for (const name of named) {
      diags.push({
        severity: "error",
        code: "loom.test-foreign-aggregate",
        message: diagMessage("loom.test-foreign-aggregate", {
          name,
          testName: b.decl.name,
          here: ctx.name,
          home: homes.get(name),
        }),
        source: b.source,
        origin: b.decl.origin,
      });
    }
  });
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
    if (e.kind === "call" && e.callKind === "domain-service" && e.serviceRef) {
      const { service, op } = e.serviceRef;
      if (serviceOpReadRepos(ctx, service, op).length > 0) reads.add(`${service}.${op}`);
    }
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
    checkMatcherSubjects(test.statements, `${ctx.name}.test:${test.name}`, diags, "memory");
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

export function validateE2ETest(test: TestE2EIR, sys: SystemIR, diags: LoomDiagnostic[]): void {
  const target = sys.deployables.find((d) => d.name === test.deployableName);
  if (!target) {
    // Validator (Layer ②) already catches this via the cross-ref;
    // skip downstream walks rather than crash.
    return;
  }
  const source = `${sys.name}/${test.name}`;

  // Every name an e2e body may legitimately spell: `ui`, the system's apis and
  // its own `let` bindings.  Collected up front, so a forward reference reports
  // as its own problem rather than as an unknown name.  A call on an api the
  // target does not serve, a call on `ui` or an api of the wrong kind of block,
  // and the `api` receiver each have a check of their own
  // (`e2e-call-checks.ts`, `e2e-ui-call-checks.ts`).
  const bound = new Set<string>(["ui", ...sys.apis.map((a) => a.name)]);
  if (test.kind !== "ui") bound.add("api");
  for (const stmt of test.statements) if (stmt.kind === "let") bound.add(stmt.name);

  for (const stmt of test.statements) {
    walkStmt(stmt, (e) => checkUnresolvedRef(e, bound, test.name, source, diags));
    // The statement form of the same call: a model function is as unreachable
    // over HTTP as a name nothing declares.
    if (stmt.kind === "call") {
      diags.push({
        severity: "error",
        code: "loom.e2e-unresolved-call",
        message:
          stmt.name === "settle"
            ? diagMessage("loom.e2e-unresolved-call#settle", {
                testName: test.name,
              })
            : diagMessage("loom.e2e-unresolved-call", {
                testName: test.name,
                name: stmt.name,
              }),
        source,
      });
    }
  }

  checkMatcherSubjects(test.statements, source, diags, test.kind === "ui" ? "page" : "wire");
  if (test.kind === "ui") checkCachedInUi(test, target, source, diags);

  for (const stmt of test.statements) {
    const badKind = unsupportedE2EStmtKind(stmt);
    if (!badKind) continue;
    // An e2e body only drives the deployable through api or `ui` calls and
    // asserts via expect.  A domain-mutation / guard statement can't be
    // lowered, and silently emitting it would ship a green-but-empty test.
    diags.push({
      severity: "error",
      code: "loom.e2e-unsupported-statement",
      message: diagMessage("loom.e2e-unsupported-statement", { name: test.name, badKind }),
      source,
    });
  }
}

/** `toBeCached()` reads a response header, which a ui block has none of. */
function checkCachedInUi(
  test: TestE2EIR,
  target: DeployableIR,
  source: string,
  diags: LoomDiagnostic[],
): void {
  const seen = new Set<ExprIR>();
  for (const stmt of test.statements) {
    walkStmt(stmt, (e) => {
      if (e.kind !== "method-call" || !e.isIntrinsicMatcher || e.member !== "toBeCached") return;
      if (seen.has(e)) return;
      seen.add(e);
      diags.push({
        severity: "error",
        code: "loom.cached-subject-invalid",
        message: diagMessage("loom.cached-subject-invalid#ui", { deployable: target.name }),
        source,
      });
    });
  }
}

/**
 * A bare name in an e2e body that binds to nothing.
 *
 * An e2e test speaks WIRE, not domain: it sends JSON and reads JSON back, so
 * no context-scoped name resolves in it.  The renderer emits an unresolved
 * name VERBATIM, which is right for a `let` local and an undefined identifier
 * for anything else.  In a block that calls an api an enum's value does
 * resolve, to its wire string (`Env.wireValues`).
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
 *  — and is judged for enums alone, by `checkEnumText`.) */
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
  if (t.kind === "enum" && !ordering && arg?.kind === "literal" && arg.lit === "string") {
    refuseEnumText(e, subject, t, arg.value, source, diags);
    return;
  }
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

/** `test e2e` over an api: an enum value is written by name there too, never as
 *  the string it travels as.  Every other subject reads as its JSON. */
function checkEnumText(
  e: ExprIR,
  source: string,
  diags: LoomDiagnostic[],
  seen: Set<ExprIR>,
): void {
  if (e.kind !== "method-call" || !e.isIntrinsicMatcher || seen.has(e)) return;
  if (e.member !== "toBe" && e.member !== "toContain") return;
  seen.add(e);
  const { subject, type } = matcherSubject(e);
  const held = unwrapOptional(type);
  const t = e.member === "toContain" && held.kind === "array" ? unwrapOptional(held.element) : held;
  const arg = e.args[0];
  if (t.kind !== "enum" || arg?.kind !== "literal" || arg.lit !== "string") return;
  refuseEnumText(e, subject, t, arg.value, source, diags);
}

function refuseEnumText(
  e: ExprIR & { kind: "method-call" },
  subject: ExprIR,
  type: TypeIR,
  value: string,
  source: string,
  diags: LoomDiagnostic[],
): void {
  diags.push({
    severity: "error",
    code: "loom.matcher-type-mismatch",
    message: diagMessage("loom.matcher-type-mismatch#enum-text", {
      actual: exprLabel(subject),
      type: typeLabel(type),
      matcher: e.member,
      value,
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
  reads: "memory" | "wire" | "page",
): void {
  const seen = new Set<ExprIR>();
  const judged = new Set<ExprIR>();
  for (const stmt of statements) {
    walkStmt(stmt, (e) => {
      checkContainReceiver(e, source, diags, seen);
      checkAbsentReceiver(e, source, diags, seen);
      if (reads === "memory") checkMatcherLiteralType(e, source, diags, judged);
      if (reads === "wire") checkEnumText(e, source, diags, judged);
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
