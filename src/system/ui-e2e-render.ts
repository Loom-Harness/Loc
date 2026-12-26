import { nullishOperand } from "../generator/_expr/coalesce.js";
import { groupedOperand, groupedOperands } from "../generator/_expr/grouping.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  ExprIR,
  OperationIR,
  SubdomainIR,
  TestE2EIR,
  TestStmtIR,
  WorkflowIR,
} from "../ir/types/loom-ir.js";
import { walkTestStmtExprsDeep } from "../ir/util/walk.js";
import { intrinsicMatcherSig } from "../util/intrinsic-matchers.js";
import { escapeTsIdent, lowerFirst, plural, snake, upperFirst } from "../util/naming.js";
import { routeSegmentFor } from "../util/storage-names.js";
import { DURATION_UNIT_MS } from "../util/temporal.js";
import { e2eLongBinary, e2eLongNegation } from "./e2e-long.js";
import { arrowBody, renderExpectStmt } from "./expect-stmt.js";

// ---------------------------------------------------------------------------
// UI e2e renderer.
//
// Lowers a system's `test e2e ui "..." against <web-deployable> { … }`
// blocks to a Playwright spec at
// `<web-deployable>/e2e/<systemName>.ui.spec.ts`, driving the
// auto-generated page objects under `<web-deployable>/e2e/pages/`.
//
// The DSL surface is intentionally identical to the api e2e renderer
// (same `ui.<aggregate>.<verb>(...)` shape) — only the lowering
// differs.  Each call routes through a page object instead of a
// fetch:
//
//   ui.orders.create({...})
//     → ListPage.goto → click "create" → fill → submit
//   ui.orders.<op>(target, body?)
//     → DetailPage.goto(target.id) → call op (opens modal, fills,
//        submits)
//   ui.orders.getById(target)
//     → DetailPage.goto(target.id) → eagerly read every primitive /
//        VO field via `field("name")` / `field("vo.sub")`, plus a
//        `lines.length`-style accessor per contained collection.
// ---------------------------------------------------------------------------

interface RenderCtx {
  deployable: DeployableIR;
  contexts: BoundedContextIR[];
  /** Locals introduced by `let`. */
  locals: Set<string>;
  /** Locals bound to a `ui.<agg>.getById(...)` result — i.e. a navigated
   *  detail page-object handle.  Member access on these lowers to
   *  locator-based reads (`.field("x")` / `.<coll>Rows()`) and equality
   *  assertions on them lower to web-first matchers. */
  detailHandles: Set<string>;
  /** Locals bound to a `ui.<agg>.create(...)` result, mapped to that
   *  aggregate's capitalised name.  The value is `{ id }` — the row the form
   *  just created — so a field read on one is every bit as meaningful as one
   *  on a `getById` handle; it just has to navigate first.  See
   *  `pageHandleExpr`. */
  createHandles: Map<string, string>;
  /** Write a `create` as the steps a tester takes, one statement each.  Off
   *  for a frozen target, whose spec is locked to the one-expression form. */
  steps: boolean;
  /** Creates written as steps so far in this test, to number their locals. */
  creates: number;
}

export function renderUIE2EFile(
  sys: DeclaredSystemIR,
  modulesByName: Map<string, SubdomainIR>,
  reactDeployable: DeployableIR,
  steps: boolean,
  /** How the frontend spells its page-object paths. */
  spellPath: (path: string) => string,
): string | null {
  // Only emit a spec for the UI tests that target THIS frontend.
  const uiTests = sys.e2eTests.filter(
    (t) => t.kind === "ui" && t.deployableName === reactDeployable.name,
  );
  if (uiTests.length === 0) return null;
  // The frontend's targeted backend determines which aggregates are
  // reachable — `targets:` already populated `moduleNames` during
  // lowering, so this is the same set the api hooks know about.
  const contexts = collectContextsFor(reactDeployable, modulesByName);
  // Page-object imports per aggregate / workflow referenced
  // anywhere in the bodies.
  const aggregates = collectReferencedAggregates(uiTests, contexts);
  const workflows = collectReferencedWorkflows(uiTests, contexts);

  // Render every test body first, then derive imports from what actually
  // appears — keeps `<Agg>ListPage` / `<Agg>DetailPage` out of the import
  // line when the test never references that page-object (per the
  // generated-code Biome gate).
  const bodyLines: string[] = [];
  for (const t of uiTests) {
    const ctx: RenderCtx = {
      deployable: reactDeployable,
      contexts,
      locals: new Set(),
      detailHandles: new Set(),
      createHandles: new Map(),
      steps,
      creates: 0,
    };
    bodyLines.push(...renderTest(t, ctx));
    bodyLines.push("");
  }
  const body = bodyLines.join("\n");
  const refs = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(body);

  const lines: string[] = [];
  lines.push("// Auto-generated.  Do not edit by hand.");
  // `./fixtures` re-exports Playwright's `test`/`expect` with an auto
  // console-capture fixture that attaches the browser console + page
  // errors to the report on failure.
  lines.push(`import { test, expect } from "./fixtures";`);
  for (const a of aggregates) {
    const cap = upperFirst(a.name);
    const used = [`${cap}ListPage`, `${cap}DetailPage`].filter(refs);
    if (used.length > 0) {
      lines.push(`import { ${used.join(", ")} } from "./pages/${lowerFirst(a.name)}";`);
    }
  }
  for (const wf of workflows) {
    const cap = upperFirst(wf.name);
    if (refs(`${cap}WorkflowPage`)) {
      lines.push(
        `import { ${cap}WorkflowPage } from "./pages/workflows/${spellPath(snake(wf.name))}";`,
      );
    }
  }
  lines.push("");
  lines.push(...bodyLines);
  return lines.join("\n") + "\n";
}

function collectContextsFor(
  d: DeployableIR,
  modulesByName: Map<string, SubdomainIR>,
): BoundedContextIR[] {
  const want = new Set(d.contextNames);
  const out: BoundedContextIR[] = [];
  for (const m of modulesByName.values()) {
    for (const c of m.contexts) if (want.has(c.name)) out.push(c);
  }
  return out;
}

function collectReferencedAggregates(
  tests: TestE2EIR[],
  contexts: BoundedContextIR[],
): AggregateIR[] {
  const seen = new Set<string>();
  const out: AggregateIR[] = [];
  walkAllExprs(tests, (e) => {
    const call = matchUiCall(e);
    if (call && call.kind === "aggregate") {
      const agg = findAggregateBySlug(call.aggregateSlug, contexts);
      if (agg && !seen.has(agg.name)) {
        seen.add(agg.name);
        out.push(agg);
      }
    }
  });
  return out;
}

function collectReferencedWorkflows(
  tests: TestE2EIR[],
  contexts: BoundedContextIR[],
): WorkflowIR[] {
  const seen = new Set<string>();
  const out: WorkflowIR[] = [];
  walkAllExprs(tests, (e) => {
    const call = matchUiCall(e);
    if (call && call.kind === "workflow") {
      const wf = findWorkflowByName(call.workflowName, contexts);
      if (wf && !seen.has(wf.name)) {
        seen.add(wf.name);
        out.push(wf);
      }
    }
  });
  return out;
}

/** Every expression in the tests' bodies, at any depth: an assertion's
 *  expression through `walkExprDeep`, every other statement (a `StmtIR`)
 *  through `walkStmtExprsDeep`, which also reaches nested blocks. */
function walkAllExprs(tests: TestE2EIR[], visit: (e: ExprIR) => void): void {
  for (const t of tests) {
    for (const s of t.statements) {
      walkTestStmtExprsDeep(s, visit);
    }
  }
}

function findWorkflowByName(name: string, contexts: BoundedContextIR[]): WorkflowIR | undefined {
  for (const c of contexts) {
    for (const w of c.workflows) {
      if (lowerFirst(w.name) === name) return w;
      if (snake(w.name) === name) return w;
    }
  }
  return undefined;
}

function renderTest(t: TestE2EIR, ctx: RenderCtx): string[] {
  const out: string[] = [];
  out.push(`test(${JSON.stringify(t.name)}, async ({ page }) => {`);
  for (const s of t.statements) {
    const rendered = renderUIStmt(s, ctx);
    if (rendered) out.push(...rendered.split("\n").map((l) => `  ${l}`));
  }
  out.push(`});`);
  return out;
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

function renderUIStmt(s: TestStmtIR, ctx: RenderCtx): string {
  if (s.kind === "expect") {
    // Explicit, typed matchers — `expect(<x>).toHaveText("…")` — are
    // resolved in the IR (isIntrinsicMatcher) and rendered directly to the
    // native Playwright matcher. Anything else (bare bool expr) falls
    // through to the shared `expect(<x>).toBe(true)` form.
    const explicit = renderExplicitMatcher(s.expr, ctx);
    if (explicit) return explicit;
    return renderExpectStmt(s.expr, (e) => renderUIExpr(e, ctx));
  }
  if (s.kind === "expect-throws") {
    // Unreachable from a validated model: `checkExpectMatcher`
    // (`src/language/validators/match.ts`) rejects BOTH forms of `toThrow` in a
    // block that lowers to this renderer, with `loom.e2e-ui-throw-invalid`
    // at the author's own source span.  This is the backstop for an IR built
    // some other way, and it follows the same rule as the unsupported-statement
    // throw below: fail generation loudly rather than emit a weaker assertion.
    //
    // The old behaviour was the defect (audit 2026-09-13 F7): `s.status` was
    // dropped on the floor and a bare `.rejects.toThrow()` emitted, so an author
    // who wrote `toThrow(422)` got a strictly weaker assertion with no
    // diagnostic — and one that could not fire anyway, because `submit()`
    // awaits the detail page's testid that an invalid form never renders.
    // There is no HTTP status to pin here in the first place: the emitted form
    // validates client-side, so an invalid submit issues no request at all.
    throw new Error(
      `ui e2e: 'toThrow(${s.status ?? ""})' is not runnable in a ui test body — ` +
        "there is no HTTP response to assert against. Assert the DOM state with a " +
        "locator matcher (toHaveText / toHaveCount / toBeVisible), or move the " +
        "negative case to a block targeting a backend deployable.",
    );
  }
  if (s.kind === "let") {
    ctx.locals.add(s.name);
    // A `let read = ui.<agg>.getById(...)` binds a navigated detail
    // handle — track it so member reads / assertions lower to locators.
    const call = matchUiCall(s.expr);
    if (call && call.kind === "aggregate" && call.method === "getById") {
      ctx.detailHandles.add(s.name);
    }
    // A `let x = ui.<agg>.create({…})` local binds `{ id }`, not a page
    // object — so `x.<field>` used to render as a property read on an object
    // that has no such property, and `expect(x.<field>).toHaveText(…)` found
    // no locator at all and reached `renderExpectStmt`'s
    // compiler-invariant throw.  Remember which aggregate the row belongs to:
    // the id is enough to navigate to its detail page on demand.
    if (call && call.kind === "aggregate" && call.method === "create") {
      const agg = findAggregateBySlug(call.aggregateSlug, ctx.contexts);
      if (agg) ctx.createHandles.set(s.name, upperFirst(agg.name));
      if (agg && ctx.steps) {
        const { before, page } = createSteps(agg, call.args, ctx);
        return [...before, `const ${escapeTsIdent(s.name)} = ${page};`].join("\n");
      }
    }
    return `const ${escapeTsIdent(s.name)} = ${renderUIExpr(s.expr, ctx)};`;
  }
  if (s.kind === "expression") {
    const call = ctx.steps ? matchUiCall(s.expr) : null;
    if (call?.kind === "aggregate" && call.method === "create") {
      const agg = findAggregateBySlug(call.aggregateSlug, ctx.contexts);
      if (agg) {
        const { before, page } = createSteps(agg, call.args, ctx);
        return [...before, `${page};`].join("\n");
      }
    }
    return `${renderUIExpr(s.expr, ctx)};`;
  }
  if (s.kind === "call") {
    return `${renderUIExpr({ kind: "call", callKind: "free", name: s.name, args: s.args }, ctx)};`;
  }
  // Fail generation loudly rather than emitting a comment: a silently dropped
  // statement would ship a green-but-empty Playwright spec.  Only expect /
  // expect-throws / let / expression / call are valid in a ui e2e test body.
  throw new Error(
    `ui e2e: unsupported statement '${s.kind}' in a ui test body — ` +
      `only expect, expect-throws, let, expression, and call are supported.`,
  );
}

/** Render an explicit, typed matcher call — `expect(<x>).toHaveText("…")`
 *  — straight to its Playwright form. The matcher (resolved into the IR as
 *  `isIntrinsicMatcher`) drives the locator kind: `toHaveCount` reads a
 *  collection (`…Rows()`), the other web-first matchers read a field
 *  locator (`field("…")`), and `toBe` compares a one-shot value. Returns
 *  null when the receiver isn't a recognised detail-handle read, so the
 *  caller can fall back. */
function renderExplicitMatcher(expr: ExprIR, ctx: RenderCtx): string | null {
  if (expr.kind !== "method-call" || !expr.isIntrinsicMatcher) return null;
  const sig = intrinsicMatcherSig(expr.member);
  if (!sig) return null;
  const args = expr.args.map((a) => renderUIExpr(a, ctx));
  // In source `expect(<inner>).toHaveText(…)`, the matcher's receiver is the
  // parenthesised asserted expression.
  const inner = expr.receiver.kind === "paren" ? expr.receiver.inner : expr.receiver;

  if (sig.on === "value") {
    // Unreachable from a validated model: `checkExpectMatcher` rejects both
    // absence matchers in a block that lowers to this renderer, with
    // `loom.e2e-ui-absence-invalid` at the author's own source span.  This is
    // the backstop for an IR built some other way, and it follows the same rule
    // as the `expect-throws` throw above: fail generation loudly rather than
    // emit an assertion that cannot pass.
    //
    // A ui value matcher lands on `(await <handle>.field("x").innerText())`,
    // which is ALWAYS a string — so `toBeNull()` can never hold, and
    // `toBeAbsent()` is not a matcher the test runtime defines at all (the
    // emitted spec would TypeError before asserting anything).  `toContain` is
    // fine here and deliberately not listed: a substring of the rendered text
    // is a real claim.
    if (expr.member === "toBeNull" || expr.member === "toBeAbsent") {
      throw new Error(
        `ui e2e: '${expr.member}()' is not runnable in a ui test body — its assertions ` +
          "read rendered text off a locator, which is always a string. Assert what the " +
          'page shows (toHaveText("") / toBeVisible()), or move the absence assertion to ' +
          "a block targeting a backend deployable.",
      );
    }
    return `expect(${renderUIExpr(inner, ctx)}).${expr.member}(${args.join(", ")});`;
  }

  // Locator matcher: the inner must be `<detailHandle>.<member>`.
  const dm = matchDetailField(inner, ctx);
  if (!dm) return null;
  const locator =
    expr.member === "toHaveCount"
      ? `${dm.handle}.${dm.field}Rows()`
      : `${dm.handle}.field("${dm.field}")`;
  return `await expect(${locator}).${expr.member}(${args.join(", ")});`;
}

/** The page-object expression a detail read hangs off, or null when `name`
 *  is not a local that names a row on screen.
 *
 *  A `getById` local IS a navigated handle, so it is its own expression.  A
 *  `create` local is the `{ id }` the submitted form returned — the same
 *  identity, one navigation away — so reading a field off it lowers to
 *  exactly what `let read = ui.<agg>.getById(<local>)` produces, inlined.
 *  Re-navigating (rather than reusing the detail page the submit landed on)
 *  is deliberate: intervening statements drive the browser elsewhere, and
 *  `.goto()` is what makes the read independent of where the test currently
 *  is. */
function pageHandleExpr(name: string, ctx: RenderCtx): string | null {
  if (ctx.detailHandles.has(name)) return escapeTsIdent(name);
  const cap = ctx.createHandles.get(name);
  if (cap) return `(await new ${cap}DetailPage(page, ${escapeTsIdent(name)}.id).goto())`;
  return null;
}

/** `<handle>.<field>` where `<handle>` is a detail-handle or create-result
 *  local — and the member is a real field, not the page object's own `id`
 *  property.  `handle` is an EXPRESSION, not a name (see `pageHandleExpr`). */
function matchDetailField(e: ExprIR, ctx: RenderCtx): { handle: string; field: string } | null {
  if (e.kind !== "member" || e.member === "id") return null;
  if (e.receiver.kind !== "ref") return null;
  const handle = pageHandleExpr(e.receiver.name, ctx);
  if (!handle) return null;
  return { handle, field: e.member };
}

/** `<handle>.<collection>.length` on a detail-handle or create-result local. */
function matchDetailCollectionLength(
  e: ExprIR,
  ctx: RenderCtx,
): { handle: string; collection: string } | null {
  if (e.kind !== "member" || e.member !== "length") return null;
  const inner = e.receiver;
  if (inner.kind !== "member" || inner.receiver.kind !== "ref") return null;
  const handle = pageHandleExpr(inner.receiver.name, ctx);
  if (!handle) return null;
  return { handle, collection: inner.member };
}

// ---------------------------------------------------------------------------
// Expressions — most are inert; method-calls rooted at `ui` route
// through the page-object library.
// ---------------------------------------------------------------------------

function renderUIExpr(e: ExprIR, ctx: RenderCtx): string {
  const uiCall = matchUiCall(e);
  if (uiCall) return renderUiCall(uiCall, ctx);

  switch (e.kind) {
    case "literal":
      return renderLiteral(e.lit, e.value);
    case "ref":
      // Escaped exactly like the `let` binding (and lambda param) it names.
      return escapeTsIdent(e.name);
    case "this":
      return "this";
    case "id":
      return "this._id";
    case "paren":
      return `(${renderUIExpr(e.inner, ctx)})`;
    case "unary": {
      const operand = groupedOperand(e, (x) => renderUIExpr(x, ctx));
      return e2eLongNegation(operand, e) ?? `${e.op}${operand}`;
    }
    case "binary": {
      const op = e.op === "==" ? "===" : e.op === "!=" ? "!==" : e.op;
      const [l, r] = groupedOperands(e, (x) => renderUIExpr(x, ctx));
      return e2eLongBinary(l, r, e, "Number") ?? `${l} ${op} ${r}`;
    }
    case "ternary":
      return `${renderUIExpr(e.cond, ctx)} ? ${renderUIExpr(e.then, ctx)} : ${renderUIExpr(e.otherwise, ctx)}`;
    case "coalesce":
      return `${nullishOperand(renderUIExpr(e.left, ctx))} ?? ${nullishOperand(renderUIExpr(e.fallback, ctx))}`;
    case "lambda":
      // Lambda body is now optional (block-body lambdas were
      // added for page event handlers).  UI E2E tests don't currently
      // use block-body lambdas — fall back to a stub for the future
      // case.
      if (e.body) return `(${escapeTsIdent(e.param)}) => ${arrowBody(renderUIExpr(e.body, ctx))}`;
      return `(${escapeTsIdent(e.param)}) => { /* block-body lambdas not supported in UI e2e tests */ }`;
    case "member": {
      // Detail-handle reads used as plain values (the one-shot fallback,
      // for assertions web-first can't express — e.g. `<`/`>=`).  The
      // common `==` / `!=` cases are upgraded to web-first in
      // renderUIStmt; this keeps everything else total and honest.
      const coll = matchDetailCollectionLength(e, ctx);
      if (coll) return `(await ${coll.handle}.${coll.collection}Rows().count())`;
      const fld = matchDetailField(e, ctx);
      if (fld) return `(await ${fld.handle}.field("${fld.field}").innerText())`;
      return `${renderUIExpr(e.receiver, ctx)}.${e.member}`;
    }
    case "method-call": {
      const recv = renderUIExpr(e.receiver, ctx);
      const args = e.args.map((a) => renderUIExpr(a, ctx));
      return `${recv}.${e.member}(${args.join(", ")})`;
    }
    case "call":
      return `${e.name}(${e.args.map((a) => renderUIExpr(a, ctx)).join(", ")})`;
    case "new":
    case "object": {
      const literal = `{ ${e.fields.map((f) => `${f.name}: ${renderUIExpr(f.value, ctx)}`).join(", ")} }`;
      return ctx.steps ? literal : `(${literal})`;
    }
    case "convert": {
      // Same TS coercion shape as `e2e-render.ts` and the domain
      // renderer — UI tests build payloads the same way the e2e
      // suite does, so the per-(from, target) emit stays uniform.
      // A `money` here is the wire string (see `renderLiteral`), not a
      // decimal.js `Decimal` — the emitted spec imports none.
      const v = renderUIExpr(e.value, ctx);
      if (e.target === "string") return `String(${v})`;
      if (e.target === "long") return `String(${v})`;
      if (e.target === "decimal") {
        if (e.from === "money") return `Number(${v})`;
        return v;
      }
      if (e.target === "money") {
        if (e.from === "money") return v;
        return `String(${v})`;
      }
      return v;
    }
    case "duration": {
      // A5 temporal — same absolute-ms representation as the TS domain
      // renderer (every unit has a fixed millisecond width).
      const amt = renderUIExpr(e.amount, ctx);
      return `((${amt}) * ${DURATION_UNIT_MS[e.unit]})`;
    }
    case "modelText":
      // `label(…)` / `plural(…)` — the English default text.
      return JSON.stringify(e.defaultText);
    case "i18nFormat":
      // Transparent i18n wrapper (M-T1.11) — render the wrapped operand.
      return renderUIExpr(e.inner, ctx);
    case "match": {
      // Lower match to chained ternary.  Same approach as
      // e2e-render.ts; UI tests are unlikely to evaluate match
      // expressions in v0 but staying total avoids a ts-exhaustive
      // gap.
      const arms = [...e.arms].reverse();
      const tail = e.otherwise ? renderUIExpr(e.otherwise, ctx) : "undefined";
      let out = tail;
      for (const arm of arms) {
        out = `(${renderUIExpr(arm.cond, ctx)} ? ${renderUIExpr(arm.value, ctx)} : ${out})`;
      }
      return out;
    }
    case "list":
      // List literals are walker-config sugar.  UI E2E tests don't
      // currently consume them, but keep the renderer total.
      return `[${e.elements.map((el) => renderUIExpr(el, ctx)).join(", ")}]`;
    case "action-ref":
      // Named-action references are a UI-handler-arg form — not reached by
      // the UI e2e (page-object) renderer; keep the switch total.
      return `/* action:${e.actionName} */`;
    case "authz-filter":
      // Authorization/tenancy query-filter sentinel (M-T9.9) — a repository
      // filter node, never reached by the UI e2e (page-object) renderer; keep
      // the switch total.
      return `/* authz-filter:${e.filter.kind} */`;
    case "exists":
      // A query predicate (`loom.exists-outside-query` keeps it out of every
      // test body); keep the switch total.
      return `/* exists:${e.aggregate} */`;
    default: {
      // Wave 2 packet 2.3 — every `ExprIR` kind is already listed above;
      // this turns that into a compile-time guarantee.
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

function renderLiteral(lit: string, value: string): string {
  if (lit === "string") return JSON.stringify(value);
  if (lit === "now") return "new Date().toISOString()";
  if (lit === "null") return "null";
  // `money` rides as its exact decimal STRING (RS-12): a bare literal becomes a
  // JS number (`42.00` -> `42`), losing the written scale before it is typed
  // into the form.  `decimal` stays a bare number.
  if (lit === "money" || lit === "long") return JSON.stringify(value);
  return value;
}

// ---------------------------------------------------------------------------
// UI call resolution
//
// Three call shapes share the `ui.<X>.<Y>(...)` syntax — disambiguated
// by the first segment:
//
//   ui.<aggregateSlug>.<method>(...)   — aggregate operation / verb
//   ui.workflows.<name>({...})         — workflow form invocation
//
// The workflow form reserves `workflows` as a slug name; the validator
// should already reject an aggregate declared with that name (the
// reservation list should be extended to cover it if it doesn't already).
// ---------------------------------------------------------------------------

type UiCallShape =
  | { kind: "aggregate"; aggregateSlug: string; method: string; args: ExprIR[] }
  | { kind: "workflow"; workflowName: string; args: ExprIR[] };

/** Resolve `ui.<X>.<Y>(...)` into a tagged shape, or `null` when the
 *  expression isn't a UI call. */
function matchUiCall(e: ExprIR): UiCallShape | null {
  if (e.kind !== "method-call") return null;
  if (e.receiver.kind !== "member") return null;
  const r = e.receiver;
  if (r.receiver.kind !== "ref" || r.receiver.name !== "ui") return null;
  if (r.member === "workflows") {
    return { kind: "workflow", workflowName: e.member, args: e.args };
  }
  return {
    kind: "aggregate",
    aggregateSlug: r.member,
    method: e.member,
    args: e.args,
  };
}

function renderUiCall(call: UiCallShape, ctx: RenderCtx): string {
  if (call.kind === "workflow") return renderWorkflowCall(call, ctx);
  return renderAggregateCall(call, ctx);
}

function renderWorkflowCall(
  call: { workflowName: string; args: ExprIR[] },
  ctx: RenderCtx,
): string {
  const wf = findWorkflowByName(call.workflowName, ctx.contexts);
  if (!wf) {
    const known = ctx.contexts
      .flatMap((c) => c.workflows.map((w) => lowerFirst(w.name)))
      .sort()
      .join(", ");
    throw new Error(
      `ui e2e: unknown workflow 'ui.workflows.${call.workflowName}' on this deployable. ` +
        `Available workflows: ${known || "(none)"}.`,
    );
  }
  const cap = upperFirst(wf.name);
  const body = call.args[0] ? renderUIExpr(call.args[0], ctx) : "{}";
  return `await new ${cap}WorkflowPage(page).run(${body})`;
}

function renderAggregateCall(
  call: { aggregateSlug: string; method: string; args: ExprIR[] },
  ctx: RenderCtx,
): string {
  const agg = findAggregateBySlug(call.aggregateSlug, ctx.contexts);
  if (!agg) {
    const known = ctx.contexts
      .flatMap((c) => c.aggregates.map((a) => routeSegmentFor(a.name)))
      .sort()
      .join(", ");
    throw new Error(
      `ui e2e: unknown aggregate 'ui.${call.aggregateSlug}' on this deployable. ` +
        `Available aggregates: ${known || "(none)"}.`,
    );
  }
  const cap = upperFirst(agg.name);

  if (call.method === "create") {
    // ListPage.goto → create → fill → submit.  Returns
    // `{ id: <DetailPage>.id }` so callers can chain like the api
    // version (`prod.id` works).  Wrap in `await (async () => {})()`
    // so a `let prod = ui.x.create({...})` binds to the resolved
    // value, not a Promise.
    const body = call.args[0] ? renderUIExpr(call.args[0], ctx) : "{}";
    return [
      "await (async () => {",
      `  const __list = await new ${cap}ListPage(page).goto();`,
      `  const __new = await __list.create();`,
      `  await __new.fill(${body});`,
      `  const __detail = await __new.submit();`,
      `  return { id: __detail.id };`,
      "})()",
    ].join(" ");
  }
  if (call.method === "getById") {
    if (call.args.length < 1) {
      throw new Error(
        `ui e2e: ui.${call.aggregateSlug}.getById(target) requires a target argument`,
      );
    }
    const idExpr = renderIdArg(call.args[0], ctx);
    // Bind to the navigated detail page-object handle (NOT an eager
    // snapshot).  Member reads (`read.status`, `read.lines.length`) and
    // equality assertions lower against this handle's live locators —
    // web-first where possible — so the read retries against the DOM
    // exactly like real Playwright (see renderUIStmt / member handling).
    return `await new ${cap}DetailPage(page, ${idExpr}).goto()`;
  }
  const op = agg.operations.find((o) => o.visibility === "public" && o.name === call.method);
  if (op) return renderOperationCall(op, agg, call.args, ctx);

  const ops = agg.operations.filter((o) => o.visibility === "public").map((o) => o.name);
  throw new Error(
    `ui e2e: unknown method 'ui.${call.aggregateSlug}.${call.method}'. ` +
      `Available: create, getById, ${ops.join(", ")}.`,
  );
}

/** Create a row through the form: the statements up to the submit, and the
 *  submit itself, which answers the new row's detail page (its `id` included).
 *  `__` names are settled by `spellLocals`. */
function createSteps(
  agg: AggregateIR,
  args: ExprIR[],
  ctx: RenderCtx,
): { before: string[]; page: string } {
  const cap = upperFirst(agg.name);
  const nth = ctx.creates++;
  const list = `__${lowerFirst(agg.name)}List__${nth}`;
  const form = `__new${cap}__${nth}`;
  const body = args[0] ? renderUIExpr(args[0], ctx) : "{}";
  return {
    before: [
      `const ${list} = await new ${cap}ListPage(page).goto();`,
      `const ${form} = await ${list}.create();`,
      `await ${form}.fill(${body});`,
    ],
    page: `await ${form}.submit()`,
  };
}

function renderOperationCall(
  op: OperationIR,
  agg: AggregateIR,
  args: ExprIR[],
  ctx: RenderCtx,
): string {
  if (args.length < 1) {
    throw new Error(
      `ui e2e: ui.${routeSegmentFor(agg.name)}.${op.name}(target, body?) requires a target argument`,
    );
  }
  const cap = upperFirst(agg.name);
  const idExpr = renderIdArg(args[0], ctx);
  const body = args.length >= 2 ? renderUIExpr(args[1], ctx) : "{}";
  if (ctx.steps) {
    const input = op.params.length === 0 ? "" : body;
    return `await (await new ${cap}DetailPage(page, ${idExpr}).goto()).${lowerFirst(op.name)}(${input})`;
  }
  if (op.params.length === 0) {
    return `await new ${cap}DetailPage(page, ${idExpr}).goto().then((__d) => __d.${lowerFirst(op.name)}())`;
  }
  return `await new ${cap}DetailPage(page, ${idExpr}).goto().then((__d) => __d.${lowerFirst(op.name)}(${body}))`;
}

function renderIdArg(arg: ExprIR, ctx: RenderCtx): string {
  // Same convention as the api renderer: a let-bound name carries
  // the create-result shape `{ id }`, so append `.id`.
  const rendered = renderUIExpr(arg, ctx);
  if (arg.kind === "ref" && ctx.locals.has(arg.name)) {
    return `${rendered}.id`;
  }
  return rendered;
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
