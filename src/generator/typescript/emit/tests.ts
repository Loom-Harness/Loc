import { createInputFields } from "../../../ir/enrich/wire-projection.js";
import { unitTestGateChecks } from "../../../ir/plan/gate-ladder.js";
import type { AssertionRelation } from "../../../ir/plan/test-assertion.js";
import {
  type PrincipalClaim,
  type PrincipalValue,
  type TestPrincipalShape,
  testPrincipal,
  testPrincipalShape,
} from "../../../ir/plan/test-principal.js";
import { rejectionPlan } from "../../../ir/plan/test-rejection.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ContainmentIR,
  DomainServiceIR,
  EnumIR,
  ExprIR,
  TestIR,
  TestPrincipalIR,
  TestStmtIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import {
  createBodyUsesCurrentUser,
  operationBodyUsesCurrentUser,
} from "../../../ir/util/op-gates.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { escapeTsIdent } from "../../../util/naming.js";
import { PRINCIPAL_OPERATING_TENANT, PRINCIPAL_ROLE } from "../../../util/principal.js";
import { ref } from "../../_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../../_imports/ts.js";
import {
  coerceTestArgs,
  coerceTestValue,
  type TestValueTarget,
  withServiceMoneyArgs,
} from "../../_test/arg-coercion.js";
import { type AssertionTarget, renderAssertion } from "../../_test/assertion-target.js";
import { type PrincipalTarget, renderTestPrincipal } from "../../_test/principal-target.js";
import { DOMAIN_REJECTION_ERRORS } from "../../_test/throw-kind.js";
import { aggregateModule, authModule, barrel, NODE_MODULES } from "../layout.js";
import { renderTsExpr, type TsRenderContext } from "../render-expr.js";
import { refsTsSymbol, T } from "../ts-symbols.js";

/** TypeScript leaves for the shared test-literal coercion rule
 *  (`_test/arg-coercion.ts`).  `Ids.<X>Id(…)` is the brand constructor the
 *  generator already emits into `domain/ids.ts`; `datetime` is a `Date`. */
export const TS_TEST_LITERAL: TestValueTarget = {
  id: (rendered, targetName) => `${T.Ids}.${targetName}Id(${rendered})`,
  datetime: (rendered) => `new Date(${rendered})`,
  // A `date` is its ISO text on this backend — the literal already is one.
  date: (rendered) => rendered,
  money: (digits) => renderTsExpr({ kind: "literal", lit: "money", value: digits }),
  valueObject: (name, args) => `new ${name}(${args.join(", ")})`,
  omitted: "null",
};

/** The call a test file reads its principal through; a currentUser-reading
 *  operation call takes it as its trailing argument.  A unit-test file defines
 *  it as the test principal, an integration file as the principal the test
 *  has bound in the ambient frame. */
export const TEST_PRINCIPAL_CALL = "testPrincipal()";

/** How a route gate a unit test checks renders: `currentUser` is the test
 *  principal, and a domain service it calls is a derived import of the file. */
const GATE_CTX: TsRenderContext = {
  thisName: "this",
  principalExpr: TEST_PRINCIPAL_CALL,
  serviceName: (service) => ref(tsNamed(barrel("services"), service)),
};

/** What a node test principal is built from: the shared claim shape, and what
 *  the generated `User` carries beside the claims. */
export interface TsTestUser extends TestPrincipalShape {
  /** The tenancy claim, when `User` has the derived `operatingTenant`. */
  readonly operatingTenantFrom?: string;
  /** `User.role` is the membership's: no `user { … }` claim declares it. */
  readonly membershipRole?: boolean;
}

/** The claims of a test's principal as the generated `User` takes them.  The
 *  principal operates in its own tenant, and under a membership the `role` an
 *  `as { … }` names is the role it holds. */
export function tsPrincipalClaims(
  user: TsTestUser,
  overrides: TestPrincipalIR | undefined,
  enums: readonly EnumIR[],
): PrincipalClaim[] {
  const claims = testPrincipal(user, overrides, enums);
  const member = (name: string, value: PrincipalValue): PrincipalClaim => ({
    field: { name, type: { kind: "primitive", name: "string" }, optional: false },
    value,
  });
  const role = user.membershipRole
    ? overrides?.claims.find((c) => c.name === PRINCIPAL_ROLE)?.value
    : undefined;
  if (typeof role === "string") {
    claims.push(member(PRINCIPAL_ROLE, { kind: "text", value: role }));
  }
  if (user.operatingTenantFrom !== undefined) {
    const home = claims.find((c) => c.field.name === user.operatingTenantFrom)?.value;
    const named = home?.kind === "text" || home?.kind === "guid" || home?.kind === "id";
    claims.push(
      member(
        PRINCIPAL_OPERATING_TENANT,
        named ? home : { kind: "text", value: home?.kind === "int" ? "0" : "" },
      ),
    );
  }
  return claims;
}

/** TypeScript spelling of the shared test principal (`testPrincipal`,
 *  src/ir/plan/test-principal.ts) — an object literal of the declared claim
 *  shape, so the generated project's `tsc` checks every claim. */
export const TS_PRINCIPAL: PrincipalTarget = {
  text: (v) => JSON.stringify(v),
  guid: (v) => JSON.stringify(v),
  id: (targetName, v) => `${T.Ids}.${targetName}Id(${JSON.stringify(v)})`,
  int: "0",
  decimal: () => '"0"',
  bool: "false",
  datetime: "new Date(0)",
  date: '"1970-01-01"',
  enumMember: (_name, member) => JSON.stringify(member),
  list: (_element, items) => `[${items.join(", ")}]`,
  absent: "null",
  record: (claims) =>
    `{ ${claims.map((c) => `${escapeTsIdent(c.field.name)}: ${c.rendered}`).join(", ")} }`,
};

// ---------------------------------------------------------------------------
// `test "..." { ... }` DSL → vitest test file.
//
// Each test block becomes an `it("name", () => { ... })` case.  Statements
// inside use the same renderer as operation bodies, with two extra forms:
//
//   expect(x).toBe(y)       → vitest `expect(x).toBe(y)` (explicit matcher,
//                              including `.not.<matcher>` negation)
//   expect(call).toThrow()  → `expectDomainRejection(() => { <call>; })` — a
//                              file-local helper that passes only on a DOMAIN
//                              rejection (`DOMAIN_REJECTION_ERRORS`) and
//                              rethrows anything else (a ReferenceError from
//                              broken code fails the test, it does not pass it)
//   expect(call).toThrow(precondition)
//                           → `expectDomainRejection(() => { <call>; }, "precondition")`
//                              — the same helper, additionally requiring a
//                              `DomainError` whose structural `kind` is that rung
//
// The container is a plain test file colocated next to the domain class;
// it imports the aggregate / parts / value objects directly.
// ---------------------------------------------------------------------------

/** Aggregate unit-test file — colocated next to the aggregate's domain class,
 *  importing `<Agg>`/parts from the per-aggregate module. */
export function renderTestsFile(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  principal?: TsTestUser,
): string | null {
  return renderTestsCore(
    agg.name,
    agg.tests,
    ctx,
    {
      symbols: [agg.name, ...agg.parts.map((p) => p.name)],
      modulePath: aggregateModule(agg.name),
    },
    principal,
  );
}

/** Value-object unit-test file (test-placement.md).  The VO is a
 *  member of `ctx.valueObjects`, so it's imported from `./value-objects` by the
 *  shared narrowing — no dedicated subject import needed. */
export function renderVoTestsFile(
  vo: ValueObjectIR,
  ctx: BoundedContextIR,
  principal?: TsTestUser,
): string | null {
  return renderTestsCore(vo.name, vo.tests, ctx, null, principal);
}

/** Domain-service unit-test file (test-placement.md).  The service is
 *  emitted as a namespace in `./services`. */
export function renderServiceTestsFile(
  svc: DomainServiceIR,
  ctx: BoundedContextIR,
  principal?: TsTestUser,
): string | null {
  return renderTestsCore(
    svc.name,
    svc.tests,
    ctx,
    { symbols: [svc.name], modulePath: barrel("services") },
    principal,
  );
}

/** The non-aggregate domain imports a rendered test body needs, derived from
 *  the names that body actually spells: the value objects and enums it
 *  constructs or names (both live in `value-objects`), the `Ids` brand
 *  namespace, and `decimal.js` for a money literal (rendered `new Decimal("…")`).
 *  Shared by the aggregate-level unit tests and the context-level integration
 *  tests so the two cannot drift — a body is a body, wherever it is declared.
 *  `domainDir` is the relative path from the test file to `domain/`.  Narrowed
 *  to referenced names per the generated-code Biome gate (no unused imports). */
export function testBodyValueImports(
  bodyStr: string,
  ctx: BoundedContextIR,
): { decimal: string[]; domain: string[] } {
  const refs = (n: string): boolean => new RegExp(`\\b${n}\\b`).test(bodyStr);
  const voNames = valueObjectPool(ctx)
    .map((v) => v.name)
    .filter(refs);
  const enumNames = enumPool(ctx)
    .map((e) => e.name)
    .filter(refs);
  const domain: string[] = [];
  if (voNames.length > 0) {
    domain.push(`import { ${voNames.join(", ")} } from "${barrel("value-objects")}";`);
  }
  if (enumNames.length > 0) {
    domain.push(`import { ${enumNames.join(", ")} } from "${barrel("value-objects")}";`);
  }
  domain.push(tsImportSlot(barrel("ids")));
  domain.push(tsImportSlot(barrel("services")));
  const decimal = refsTsSymbol(bodyStr, "Decimal") ? [`import Decimal from "decimal.js";`] : [];
  return { decimal, domain };
}

/** Shared unit-test-file renderer for any test subject.  `subjectImport` names
 *  the module + symbols that carry the subject's own code (an aggregate's
 *  per-agg module, a service's `./services`); it's `null` for a value object,
 *  which the `./value-objects` narrowing already imports.  Value-object / enum
 *  / `Ids` imports are narrowed to names the rendered body actually references,
 *  per the generated-code Biome gate. */
function renderTestsCore(
  describeName: string,
  tests: TestIR[],
  ctx: BoundedContextIR,
  subjectImport: { symbols: string[]; modulePath: string } | null,
  principal: TsTestUser | undefined,
): string | null {
  if (tests.length === 0) return null;
  // Render the describe body first so the import set can be narrowed to
  // names actually referenced (per the generated-code Biome gate).
  const body: string[] = [];
  body.push(`describe("${describeName}", () => {`);
  let defaultPrincipal = false;
  const uses = collectTestHelperUses(() => {
    for (const t of tests) {
      const rendered = renderTest(t, ctx, principal);
      if (!t.principal && rendered.some((l) => l.includes(TEST_PRINCIPAL_CALL))) {
        defaultPrincipal = true;
      }
      body.push(...rendered.map((l) => `  ${l}`));
      body.push("");
    }
  });
  body.push(`});`);
  const bodyStr = body.join("\n");
  const refs = (n: string): boolean => new RegExp(`\\b${n}\\b`).test(bodyStr);
  const subjectNames = subjectImport ? subjectImport.symbols.filter(refs) : [];
  // …and every OTHER aggregate in the context the body names.  A test body may
  // legally reach for a sibling aggregate — the validator admits it, and it is
  // the only way to exercise a value object holding a CROSS-aggregate reference
  // (`Berth { ship: Ship id }` needs a `Ship` to get an id from).  Scoping the
  // import to the subject alone emitted `Ship.create(...)` with no `Ship` in
  // scope: `TS2304`.  Each sibling lives in its own per-aggregate module, so
  // this is one import line each, narrowed by the same body scan as everything
  // else here.  Freight audit D3 follow-up (#2881 left this open).
  const siblingAggs = ctx.aggregates
    .filter((a) => a.name !== describeName && refs(a.name))
    .map((a) => a.name)
    .sort();
  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  lines.push(`import { describe, it, expect } from "vitest";`);
  const value = testBodyValueImports(bodyStr, ctx);
  lines.push(...value.decimal);
  if (subjectImport && subjectNames.length > 0) {
    lines.push(`import { ${subjectNames.join(", ")} } from "${subjectImport.modulePath}";`);
  }
  for (const name of siblingAggs) {
    lines.push(`import { ${name} } from "${aggregateModule(name)}";`);
  }
  lines.push(...value.domain);
  const helpers = uses.rejection || uses.gate || uses.value;
  lines.push(...(helpers ? [...domainRejectionPrelude(uses), ""] : [""]));
  if (defaultPrincipal) {
    const rendered = renderTestPrincipal(
      tsPrincipalClaims(principal ?? testPrincipalShape(undefined), undefined, enumPool(ctx)),
      TS_PRINCIPAL,
    );
    lines.push(
      `function ${TEST_PRINCIPAL_CALL.slice(0, -2)}(): ${PRINCIPAL_TYPE} {`,
      `  return ${rendered};`,
      "}",
      "",
    );
  }
  lines.push(...body);
  return lines.join("\n") + "\n";
}

/** `expect(<call>).toThrow(…)` as a call of the file-local helper, in either
 *  tier (`rejectionPlan`).  A named rung pins WHICH rung rejected: the helper
 *  reads the error's structural `kind`, so a deleted `precondition` fails the
 *  test the moment an `invariant` throws in its place, whatever either rule's
 *  message says. */
export function renderRejection(
  s: Extract<TestStmtIR, { kind: "expect-throws" }>,
  ctx: BoundedContextIR,
  /** The statements of the call where it awaits (an integration test's acts). */
  awaited?: (call: ExprIR) => string,
): string {
  const plan = rejectionPlan(s);
  const call = awaited
    ? `async () => { ${awaited(plan.call)} }`
    : `() => { ${renderTestExpr(plan.call, ctx)}; }`;
  callsHelper("rejection");
  const expected = plan.accepts === "rung" ? `, ${JSON.stringify(plan.rung)}` : "";
  return `${awaited ? "await " : ""}expectDomainRejection(${call}${expected});`;
}

/** Which file-local helpers a rendered test body calls. */
export interface TestHelperUses {
  rejection: boolean;
  gate: boolean;
  value: boolean;
}

const NO_HELPERS: TestHelperUses = { rejection: false, gate: false, value: false };

/** Where the rendering under `collectTestHelperUses` records the helpers it calls. */
let recording: TestHelperUses | undefined;

function callsHelper(helper: keyof TestHelperUses): void {
  if (recording) recording[helper] = true;
}

/** Run `render`, and report which file-local helpers the text it rendered calls. */
export function collectTestHelperUses(render: () => void): TestHelperUses {
  const outer = recording;
  const uses = { ...NO_HELPERS };
  recording = uses;
  try {
    render();
    return uses;
  } finally {
    recording = outer;
  }
}

/** The import and file-local helpers a test file's body calls: `expectDomainRejection`
 *  when it asserts a rejection, `requireGate` when it calls an operation behind a
 *  route `requires` gate, `valueOfCall` when it asserts on what a domain call
 *  returns.  The error classes the helpers name are symbols, so the file imports
 *  exactly those. */
export function domainRejectionPrelude(uses: TestHelperUses, awaits = false): string[] {
  return [
    tsImportSlot(NODE_MODULES.errors),
    ...(uses.rejection ? ["", ...domainRejectionHelper(awaits)] : []),
    ...(uses.gate ? ["", ...requireGateHelper()] : []),
    ...(uses.value ? ["", ...valueOfCallHelper()] : []),
  ];
}

/** The file-local helper behind a value assertion on a domain call: a refused
 *  call throws before `expect` runs, so the failure names the assertion. */
function valueOfCallHelper(): string[] {
  return [
    "/** What `call` returns, for the assertion `assertion` to check. */",
    "function valueOfCall<T>(call: () => T, assertion: string): T {",
    "  try {",
    "    return call();",
    "  } catch (cause) {",
    "    throw new Error(`${assertion} was not reached: the call threw ${String(cause)}`, { cause });",
    "  }",
    "}",
  ];
}

/** The class a route `requires` gate refuses with, as an in-body `requires` does. */
const GATE_REFUSAL = T.ForbiddenError;

/** The file-local helper a unit test checks an operation's route gates with
 *  (`unitTestGateChecks`): the route runs them before the domain method, so a
 *  test calling the method runs them itself, against its test principal. */
function requireGateHelper(): string[] {
  return [
    "/** A route `requires` gate of the operation called next: refused as the route refuses it. */",
    "function requireGate(allowed: boolean, message: string): void {",
    `  if (!allowed) throw new ${GATE_REFUSAL}(message);`,
    "}",
  ];
}

/** The file-local helper `expect(<call>).toThrow()` / `.toThrow(<kind>)`
 *  lowers to.  vitest's `toThrow(Class)` takes ONE class and the domain floor
 *  refuses through three sibling classes (`DOMAIN_REJECTION_ERRORS`), so the
 *  union is an `instanceof` chain; a rung narrows it to a `DomainError` whose
 *  structural `kind` names that rung (never its message, which a rule's own
 *  text replaces).  A non-domain error is RETHROWN rather than
 *  reported, so the test fails with the real `ReferenceError` / `TypeError`
 *  and its stack. */
function domainRejectionHelper(awaits: boolean): string[] {
  const isDomain = DOMAIN_REJECTION_ERRORS.map(
    (n) => `err instanceof ${T[n as keyof typeof T]}`,
  ).join(" || ");
  return [
    "/** The call must be REFUSED by the domain floor (a precondition, an invariant, a",
    " *  `when` state gate or a `requires`) — by the named rung when `kind` is given.  Any",
    " *  other error is a defect in the code under test, not a rejection, and is rethrown. */",
    awaits
      ? 'async function expectDomainRejection(call: () => Promise<unknown>, kind?: "precondition" | "invariant"): Promise<void> {'
      : 'function expectDomainRejection(call: () => unknown, kind?: "precondition" | "invariant"): void {',
    "  try {",
    `    ${awaits ? "await " : ""}call();`,
    "  } catch (thrown) {",
    "    // An operation that breaks its aggregate's own rule raises it as a defect.",
    `    const err = thrown instanceof ${T.InvariantError} ? thrown.cause : thrown;`,
    `    if (kind !== undefined && err instanceof ${T.DomainError}) {`,
    "      if (err.kind === kind) return;",
    '      expect.fail(`expected the ${kind} rung to reject the call, but the ${err.kind ?? "unclassified"} rung did: ${err.message}`);',
    "    }",
    `    if (kind === undefined && (${isDomain})) return;`,
    "    throw err;",
    "  }",
    '  expect.fail("expected the call to be rejected by the domain, but it returned");',
    "}",
  ];
}

/** One test.  A head `as { … }` clause shadows the file's `testPrincipal()` with
 *  this test's principal, so its operation calls and their gates run as it. */
function renderTest(t: TestIR, ctx: BoundedContextIR, principal: TsTestUser | undefined): string[] {
  const body: string[] = [];
  for (const s of t.statements) {
    const rendered = renderTestStmt(s, ctx);
    if (rendered) body.push(...rendered.split("\n"));
  }
  const own =
    t.principal && body.some((l) => l.includes(TEST_PRINCIPAL_CALL))
      ? [
          `  const ${TEST_PRINCIPAL_CALL.slice(0, -2)} = (): ${PRINCIPAL_TYPE} =>`,
          `    (${renderTestPrincipal(tsPrincipalClaims(principal ?? testPrincipalShape(undefined), t.principal, enumPool(ctx)), TS_PRINCIPAL)});`,
        ]
      : [];
  return [`it(${JSON.stringify(t.name)}, () => {`, ...own, ...body, `});`];
}

/** The generated `User` type a test principal is built as. */
const PRINCIPAL_TYPE = `import("${authModule("user-types")}").User`;

/** Render a test-body expression, threading a synthetic actor into calls of
 *  currentUser-gated operations (whose method signature gained a trailing
 *  `currentUser` parameter).  Everything else defers to `renderTsExpr`. */
/** True when a member read yields a nullable type on the generated domain
 *  object — so a further access on it needs a non-null assertion under strict
 *  `tsc`.  Two cases: an OPTIONAL field (`X?` → getter returns `T | null`), and
 *  a SINGLE (non-collection) containment (`contains x: X` → `T | null` on the
 *  domain object even when required, since it's unset at create and set later by
 *  an op).  A collection containment is a (non-null) array, so it's excluded. */
function isNullableMemberRead(e: ExprIR, ctx: BoundedContextIR): boolean {
  if (e.kind !== "member") return false;
  if (e.memberType.kind === "optional") return true;
  if (e.receiverType.kind === "entity") {
    const typeName = e.receiverType.name;
    const member = e.member;
    const owner: { contains?: readonly ContainmentIR[] } | undefined =
      ctx.aggregates.find((a) => a.name === typeName) ??
      ctx.aggregates.flatMap((a) => a.parts ?? []).find((p) => p.name === typeName);
    const c = owner?.contains?.find((x) => x.name === member);
    if (c && !c.collection) return true;
  }
  return false;
}

export function renderTestExpr(e: ExprIR, ctx: BoundedContextIR): string {
  const service = withServiceMoneyArgs(e, ctx);
  if (service !== e) return renderTestExpr(service, ctx);
  // A member read whose RECEIVER is a nullable field (single containment or
  // optional field, both `T | null` on the domain object) needs a non-null
  // assertion under strict `tsc`: `o.shipment.carrier` → `o.shipment!.carrier`.
  // The op that sets the containment ran earlier in the test, so the read is
  // sound — the assertion just tells the compiler what the author knows.  Only
  // the `!` is injected; everything else defers to the shared renderer.
  if (e.kind === "member" && isNullableMemberRead(e.receiver, ctx)) {
    return `${renderTestExpr(e.receiver, ctx)}!.${e.member}`;
  }
  // `w.assign("…")` — coerce each argument to the operation's declared PARAM
  // type, the same rule `create({ … })` applies to its create-input fields
  // below: a bare string in an `X id` position brands to `Ids.XId(…)`, an
  // ISO-8601 string in a `datetime` position to `new Date(…)`.  Without this
  // the user-written test literal is passed raw against a branded/typed
  // signature — which vitest never notices (it does not typecheck) but the
  // generated project's own `tsc --noEmit` rejects with TS2345.
  if (e.kind === "method-call" && e.receiverType.kind === "entity" && !e.isCollectionOp) {
    const entityName = e.receiverType.name;
    const agg = ctx.aggregates.find((a) => a.name === entityName);
    const op = agg?.operations.find((o) => o.name === e.member);
    if (op) {
      const recv = renderTestExpr(e.receiver, ctx);
      const args = coerceTestArgs(
        op.params,
        e.args,
        (a) => renderTestExpr(a, ctx),
        TS_TEST_LITERAL,
      );
      // A currentUser-reading op's method signature carries a trailing
      // `currentUser` parameter; thread the test principal.
      if (operationBodyUsesCurrentUser(op)) args.push(TEST_PRINCIPAL_CALL);
      const call = `${recv}.${e.member}(${args.join(", ")})`;
      const gates = unitTestGateChecks(op, e).map(
        (c) =>
          `requireGate(${renderTsExpr(c.cond, GATE_CTX)}, ${JSON.stringify(`Forbidden: ${c.gate.source}`)})`,
      );
      if (gates.length === 0) return call;
      callsHelper("gate");
      return `(${[...gates, call].join(", ")})`;
    }
  }
  // `<Agg>.create({ … })` — coerce each create-input field of the literal
  // object to its declared domain type, the same way the route handler does
  // when mapping a request body: a bare string in an `X id` position brands
  // to `Ids.XId(…)`, a bare object in a value-object position constructs
  // `new VO(…)`, a string in a datetime position to `new Date(…)`.  Without
  // this the user-written test literal (raw guid string, untyped object)
  // doesn't type-check against the create factory's branded input.  The
  // static receiver carries no entity instance type, so it's matched by the
  // bare aggregate-name ref rather than `receiverType`.
  if (
    e.kind === "method-call" &&
    e.member === "create" &&
    e.receiver.kind === "ref" &&
    e.args.length === 1 &&
    e.args[0]!.kind === "object"
  ) {
    const agg = ctx.aggregates.find((a) => a.name === (e.receiver as { name: string }).name);
    if (agg) {
      // A currentUser-reading create body takes the test principal as its
      // trailing argument, as a currentUser-reading operation does.
      const user = createBodyUsesCurrentUser(agg) ? `, ${TEST_PRINCIPAL_CALL}` : "";
      return `${agg.name}.create(${renderCreateInput(e.args[0] as Extract<ExprIR, { kind: "object" }>, agg, ctx)}${user})`;
    }
  }
  return renderTsExpr(e);
}

/** Render a `create({ … })` input object with each field coerced to the
 *  aggregate's declared create-input type (see `renderTestExpr`).  Exported for
 *  the context-integration renderer (`integration-tests.ts`), which shares the
 *  same branded-create-input coercion. */
export function renderCreateInput(
  obj: Extract<ExprIR, { kind: "object" }>,
  agg: AggregateIR,
  ctx: BoundedContextIR,
): string {
  const declared = new Map(createInputFields(agg).map((f) => [f.name, f.type] as const));
  // Emit EXACTLY the fields the test author wrote.
  //
  // Filling each omission from `createOmissionValue` makes the assertion
  // vacuous: `test "an omitted default is applied at construction"` writes
  // `Item.create({ name: "N" })` and checks `qty == 1`, and the fill turns it
  // into `Item.create({ name: "N", qty: 1, … })` — passing the value it then
  // asserts, so the test cannot fail.
  //
  // The factory defaults omittable inputs itself (see `factoryDefault` in
  // emit/aggregate.ts), so an omission both compiles AND exercises the domain
  // rule the author is testing.
  const parts = obj.fields.map((f) => {
    const t = declared.get(f.name);
    // An unknown key isn't the emitter's to diagnose — it renders verbatim and
    // the generated project's own typecheck names it.
    return `${f.name}: ${t === undefined ? renderTestExpr(f.value, ctx) : coerceCreateValue(f.value, t, ctx)}`;
  });
  return parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`;
}

/** Coerce one create-input value to its declared type for a domain test —
 *  the shared rule (`_test/arg-coercion.ts`): VO literal → `new VO(…)`,
 *  `X id` / datetime literal → its strong type. */
function coerceCreateValue(value: ExprIR, type: TypeIR | undefined, ctx: BoundedContextIR): string {
  return coerceTestValue(type, value, ctx, (e) => renderTestExpr(e, ctx), TS_TEST_LITERAL);
}

/** vitest's matcher for each relation. */
const VITEST_RELATION: Readonly<Record<AssertionRelation, string>> = {
  eq: "toBe",
  gt: "toBeGreaterThan",
  ge: "toBeGreaterThanOrEqual",
  lt: "toBeLessThan",
  le: "toBeLessThanOrEqual",
};

const vitestTail = (negate: boolean, matcher: string): string =>
  negate ? `not.${matcher}` : matcher;

/** vitest leaves for the shared assertion plan.  `money` is a decimal.js
 *  `Decimal` and `datetime` a JS `Date` on this backend, both objects, so
 *  vitest's `toBe` (`Object.is`) is reference equality and its ordering
 *  matchers take only numbers: a decimal compares as canonical text or through
 *  `comparedTo`, an instant as epoch milliseconds, a calendar date (ISO text
 *  here) through `Date.parse`. */
const VITEST_ASSERTIONS: AssertionTarget = {
  compare: {
    scalar: ({ relation, negate, actual, expected }) =>
      `  expect(${actual}).${vitestTail(negate, VITEST_RELATION[relation])}(${expected});`,
    decimal: ({ relation, negate, actual, expected }) =>
      relation === "eq"
        ? `  expect(String(${actual})).${vitestTail(negate, "toBe")}(new ${T.Decimal}(${expected}).toString());`
        : `  expect(new ${T.Decimal}(${actual}).comparedTo(${expected})).${vitestTail(negate, VITEST_RELATION[relation])}(0);`,
    // A coerced ISO literal is already a `Date`; any other expected value is
    // wrapped, which also accepts an ISO string.
    instant: ({ relation, negate, actual, expected }) =>
      `  expect((${actual})?.getTime()).${vitestTail(negate, VITEST_RELATION[relation])}(${expected.startsWith("new Date(") ? expected : `new Date(${expected})`}.getTime());`,
    date: ({ relation, negate, actual, expected }) =>
      `  expect(Date.parse(String(${actual}))).${vitestTail(negate, VITEST_RELATION[relation])}(Date.parse(${expected}));`,
    structural: ({ negate, actual, expected }) =>
      `  expect(${actual}).${vitestTail(negate, "toEqual")}(${expected});`,
    sequence: ({ negate, actual, expected }) =>
      `  expect(${actual}).${vitestTail(negate, "toEqual")}(${expected});`,
  },
  // A returned union is a tagged object: its `type` names the arm.
  tag: (negate, actual, arm) =>
    `  expect(${actual}.type).${vitestTail(negate, "toBe")}(${JSON.stringify(arm.tag)});`,
  isNull: (negate, actual) => `  expect(${actual}).${vitestTail(negate, "toBeNull")}();`,
  // vitest's `toContain` already dispatches on the subject at run time:
  // element membership for an array, substring for a string.
  contain: (_within, negate, actual, expected) =>
    `  expect(${actual}).${vitestTail(negate, "toContain")}(${expected});`,
  literal: TS_TEST_LITERAL,
};

/** `expect(x).<matcher>(y)` / `expect(x).not.<matcher>(y)` as a vitest line, or
 *  null for a bare boolean assertion, which the caller wraps.  Exported for the
 *  context-integration renderer, whose let-bound-find constraint keeps the
 *  expression await-free. */
export function renderExplicitMatcher(expr: ExprIR, ctx: BoundedContextIR): string | null {
  const renderExpected = (e: ExprIR) => renderTestExpr(e, ctx);
  const line = (renderSubject: (e: ExprIR) => string) =>
    renderAssertion(expr, VITEST_ASSERTIONS, { renderSubject, renderExpected });
  return line((subject) => {
    const actual = renderTestExpr(subject, ctx);
    // An `await` cannot sit inside the arrow the helper takes.
    if (!callsDomain(subject, ctx) || /\bawait\b/.test(actual)) return actual;
    const assertion = line(() => "<call>")!
      .trim()
      .replace(/;$/, "");
    callsHelper("value");
    return `valueOfCall(() => ${actual}, ${JSON.stringify(assertion)})`;
  });
}

/** `e` calls into the domain — an operation, a `create` or a domain service —
 *  any of which the domain can refuse by throwing. */
function callsDomain(e: ExprIR, ctx: BoundedContextIR): boolean {
  let calls = false;
  walkExprDeep(e, (x) => {
    if (x.kind === "call" && x.callKind === "domain-service") calls = true;
    if (x.kind !== "method-call" || x.isCollectionOp) return;
    if (x.receiverType.kind === "entity") {
      const name = x.receiverType.name;
      const agg = ctx.aggregates.find((a) => a.name === name);
      if (agg?.operations.some((o) => o.name === x.member)) calls = true;
    }
    if (x.member === "create" && x.receiver.kind === "ref") {
      const name = x.receiver.name;
      if (ctx.aggregates.some((a) => a.name === name)) calls = true;
    }
  });
  return calls;
}

function renderTestStmt(s: TestStmtIR, ctx: BoundedContextIR): string {
  // The IR validator (`validateAggregateTestBodies` in
  // src/ir/validate/validate.ts) rejects mutating statements (`assign` /
  // `add` / `remove` / `emit` / `precondition`) and `call` to a
  // private operation — those need an aggregate instance which a
  // bare test block doesn't have.  By the time we reach the
  // generator, only `expect` / `expect-throws` / `let` / `expression`
  // and `call` to a pure function survive.
  if (s.kind === "expect") {
    const explicit = renderExplicitMatcher(s.expr, ctx);
    if (explicit) return explicit;
    // Every `expect` carries a matcher (validator: checkExpectMatcher); a bare
    // boolean reaching codegen is an invariant violation, not user input.
    throw new Error("expect requires a matcher (e.g. expect(x).toBe(y)); got a bare expression.");
  }
  if (s.kind === "expect-throws") return `  ${renderRejection(s, ctx)}`;
  if (s.kind === "let") {
    return `  const ${escapeTsIdent(s.name)} = ${renderTestExpr(s.expr, ctx)};`;
  }
  if (s.kind === "call") {
    // Only pure-function calls reach here (validator-rejected
    // private-operation calls).  Render as a real expression-stmt
    // call so the function fires.
    const args = s.args.map((a) => renderTestExpr(a, ctx)).join(", ");
    return `  ${s.name}(${args});`;
  }
  if (s.kind === "expression") {
    return `  ${renderTestExpr(s.expr, ctx)};`;
  }
  // Other StmtIR kinds (assign / add / remove / emit / precondition)
  // are guaranteed by the validator never to land here.  If they do,
  // it's an internal bug — fail loudly so the issue surfaces in CI.
  throw new Error(
    `internal: aggregate test body contains '${s.kind}' which the IR validator should have rejected`,
  );
}
