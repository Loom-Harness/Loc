// ---------------------------------------------------------------------------
// TSX `WalkerTarget` — React-flavoured implementation of the
// cross-framework walker contract.  See `src/generator/_walker/target.ts`
// for the contract definition and scope.
//
// This module is the *standalone* impl: it lifts the seams the
// inline React walker (`src/generator/react/body-walker.ts`) already
// implements into the `WalkerTarget` interface so callers — and the
// cross-target conformance test — can consume them directly.  The
// walker itself still inlines these seams; the extraction is gated
// on the byte-identical fixture suite.
//
// Mapping (file:line at time of extraction):
//   renderStateRead   — body-walker.ts:625-633 (ref-case path)
//   renderStateWrite  — body-walker.ts:980-1011 (assign / add / remove)
//   renderApiCall     — body-walker.ts:594-597 + walker/api-hooks.ts:60-103
//   renderDataBindings — walker/page-shell.ts:220-226 (apiHookDecls)
//   renderMatch       — body-walker.ts:635-645 (ternary chain — match
//                       lowers to ternary in `src/ir/lower/lower-expr.ts`)
//   renderNavigate    — walker/primitives/controls.ts:199-213 (emitActionThen)
//   defaultInitFor    — walker/page-shell.ts:705-725 (zeroValueForType)
// ---------------------------------------------------------------------------

import { numericOpPlan } from "../../../ir/plan/numeric-op.js";
import type { BinOp, ExprIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { sizeOf } from "../../../ir/util/codec.js";
import { exactOperandText } from "../../../util/exact-decimal.js";
import { requireFrontendAxes } from "../../../util/frontend-axes.js";
import { optionalChainedMemberRead } from "../../_frontend/optional-member.js";
import { routeHookName, routeWriteHookName } from "../../_frontend/routes-module.js";
import { S } from "../../_frontend/ts-frontend-symbols.js";
import { isBuiltinFrozenPack } from "../../_packs/pack-defects.js";
import { escapeHtmlAttr } from "../../_walker/a11y-emit.js";
import type { DetectedApiCall } from "../../_walker/api-hook-detector.js";
import { renderJsAbsentOrdering, renderJsMoneyBinary } from "../../_walker/js-expr-leaves.js";
import {
  defaultInitForJs,
  escapeJsFamilyText,
  hookFnName,
  jsRichTranslateCall,
  lowerFirstName,
  queryLocal,
  referencesIdent,
  renderJsMatch,
  renderJsNavigate,
  renderJsVariantMatch,
  renderLiveVariantMatch,
  storeHookName,
  upperFirstName,
} from "../../_walker/js-target-helpers.js";
import { nameFrom } from "../../_walker/name-from.js";
import { isReferencePair } from "../../_walker/reference-pair.js";
import { addImport } from "../../_walker/render-primitive.js";
import type {
  ApiCallSite,
  DataBinding,
  LiveWalkerTarget,
  RenderPosition,
  StateRef,
  VariantMatchSpec,
} from "../../_walker/target.js";
import {
  componentRef,
  externFunctionRef,
  NAVIGATE,
  oneHopRef,
  oneHopTypeRef,
  R,
  storeHookRef,
} from "../react-symbols.js";
import {
  admitsBothAbsences,
  isJson,
  readsCell,
  readsEmptyCell,
  startsEmpty,
} from "../state-type.js";
import { renderReactDataGridChild } from "./data-grid-child.js";
import { renderFilterControl } from "./filter-controls.js";
import { reactLeavesFor } from "./long-leaves.js";
import { reactStateNow, reactStateSetter } from "./state-setter.js";

/** The clock read `now()` renders as. */
export const CLOCK_READ_JS = "new Date().toISOString()";

function primitiveName(t: TypeIR | undefined): string | undefined {
  const inner = t?.kind === "optional" ? t.inner : t;
  return inner?.kind === "primitive" ? inner.name : undefined;
}

function renderTsxTemporalBinary(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
): string | null {
  const operand = primitiveName(e.leftType);
  const result = primitiveName(e.resultType);
  const millis = (text: string, t: TypeIR | undefined): string =>
    `Date.parse(${t?.kind === "optional" ? `${text} ?? ""` : text})`;
  const instant = (sum: string): string =>
    `((ms: number) => (Number.isNaN(ms) ? "" : new Date(ms).toISOString()))(${sum})`;
  if (operand === "datetime" && result === "duration" && e.op === "-") {
    return `(${millis(left, e.leftType)} - ${millis(right, e.rightType)})`;
  }
  if (operand === "datetime" && result === "datetime") {
    return instant(`${millis(left, e.leftType)} ${e.op} (${right})`);
  }
  if (operand === "duration" && result === "datetime" && e.op === "+") {
    return instant(`(${left}) + ${millis(right, e.rightType)}`);
  }
  return null;
}

const DECIMAL_STATIC: Partial<Record<BinOp, string>> = {
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "div",
  "%": "mod",
};

function renderTsxMoneyArithmetic(
  left: string,
  right: string,
  e: Extract<ExprIR, { kind: "binary" }>,
): string | null {
  const method = DECIMAL_STATIC[e.op];
  if (method === undefined) return null;
  const plan = numericOpPlan(e);
  if (plan.kind !== "money") return null;
  const side = (text: string, optional: boolean) =>
    optional ? `(${text}) ?? "NaN"` : exactOperandText(text);
  return `${R.Decimal}.${method}(${side(left, plan.left.optional)}, ${side(right, plan.right.optional)})`;
}

/** TSX-flavoured `WalkerTarget`.  Stateless and pure — no walker
 *  context is captured; every method takes the data it needs.  Consumed
 *  by the cross-target conformance test
 *  (`walker-target-contract.test.ts`) that exercises the contract
 *  shared with `heexTarget`. */
/** A conditional arm and a `return` stand in expression position, where a
 *  child's `{footer}` would read as an object literal: a fragment holds it. */
export function asExpression(rendered: string): string {
  return rendered.startsWith("{") && rendered.endsWith("}") ? `<>${rendered}</>` : rendered;
}

/** Whether `t` is an exact decimal of this size. */
function isSize(t: TypeIR | undefined, precision: number, scale: number): boolean {
  if (t?.kind === "optional") return isSize(t.inner, precision, scale);
  if (t?.kind !== "primitive" || t.name !== "money") return false;
  const own = sizeOf(t);
  return own.precision === precision && own.scale === scale;
}
const LEAVES = reactLeavesFor(R.Decimal);

export const tsxTarget: LiveWalkerTarget = {
  framework: "react",
  axes: requireFrontendAxes("react"),
  // A failed call through the HTTP API client throws its `ApiError`.
  dataErrorType: { from: "../api/client", name: "ApiError" },
  // The React packs read the identity-keyed form label / enum option / submit
  // tokens (`_walker/model-text-sites.ts`).
  modelTextImplicitSites: true,

  // --- Expression-syntax leaves (JS) — shared by all JSX-family frontends --
  ...LEAVES,

  /** `now()` is the current instant in the form a datetime has on this side of
   *  the wire: its ISO text.  (A store initializer refuses it, and the shell
   *  holds one value per mount for a read's arguments — `CLOCK_READ_JS`.) */
  exprLiteral(lit, value) {
    return lit === "now" ? CLOCK_READ_JS : LEAVES.exprLiteral(lit, value);
  },

  /** A datetime is ISO text here, so `+`/`-` with a duration (milliseconds)
   *  goes through the epoch and back to text, and `datetime - datetime` is the
   *  difference of the two instants.  A value that is no instant yet (an empty
   *  input, an absent field) stays the empty text rather than throwing. */
  exprTemporalBinary(left, right, e) {
    return renderTsxTemporalBinary(left, right, e);
  },

  /** Money is a `Decimal`: its arithmetic goes through the static methods,
   *  which take a `Decimal`, a number or the wire text alike.  Comparisons are
   *  the shared leaf's, and an ordering with an absent side is false for every
   *  number. */
  exprMoneyBinary(left, right, e) {
    return (
      renderTsxMoneyArithmetic(left, right, e) ??
      renderJsMoneyBinary(left, right, e, R.Decimal) ??
      renderJsAbsentOrdering(left, right, e)
    );
  },

  /** A `Decimal` cell is edited as text (`src/lib/money-draft.tsx`): a number
   *  input hands back a `number`.  A frozen pack keeps its template. */
  moneyInput(bound, ctx) {
    if (isBuiltinFrozenPack(ctx.pack.manifest.name)) return undefined;
    const type = bound.kind === "ref" ? bound.type : undefined;
    if (primitiveName(type) !== "money") return undefined;
    addImport(ctx, "../lib/money-draft", "MoneyDraft");
    return { empty: type?.kind === "optional" ? "null" : `new ${R.Decimal}(0)` };
  },

  // --- State seam ---------------------------------------------------------

  /** TSX `useState` reads identically at any render position: the
   *  destructured local (`step`) is in scope inside JSX braces and
   *  inside event handlers.  Position is ignored. */
  renderStateRead(ref: StateRef, _position: RenderPosition): string {
    return ref.name;
  },

  stateSetter: reactStateSetter,

  componentTag: componentRef,

  reference: (from, name, kind) =>
    kind === "type" ? oneHopTypeRef(from, name) : oneHopRef(from, name),

  importedCallee(name, extern) {
    if (extern) return externFunctionRef(name);
    return name === "toast" || name === "signOut" || name === "signIn" ? R[name] : undefined;
  },

  /** `setStep(value)` — the `set<Pascal>` convention React's
   *  `useState` destructure produces (see `renderUseState`
   *  at `walker/page-shell.ts:631`). */
  renderStateWrite(ref: StateRef, value: string): string {
    const name = ref.name;
    const setter = reactStateSetter(name);
    return `${setter}(${value})`;
  },

  renderStateNow: (name) => `${reactStateNow(name)}.current`,

  renderStateUpdate: (name, value) => `${reactStateSetter(name)}((${name}) => ${value})`,

  renderStoreFieldNow: (ref) => `${storeHookRef(ref.storeName)}.getState().${ref.field}`,

  /** Immutable nested update: build the spread inside-out, then call the
   *  root's setter — `setOrder({ ...order, shipping: { ...order.shipping,
   *  zip: v } })`.  React state can't be mutated in place or it won't
   *  re-render. */
  renderNestedStateWrite(segments: readonly string[], valueJs: string): string {
    let value = valueJs;
    for (let i = segments.length - 1; i >= 1; i--) {
      value = `{ ...${segments.slice(0, i).join(".")}, ${segments[i]!}: ${value} }`;
    }
    const root = segments[0]!;
    const setter = reactStateSetter(root);
    return `${setter}(${value})`;
  },

  /** `currentUser.<claim>` reads the verified session user the page /
   *  component shell binds (`const currentUser = useSession().user as
   *  Record<string, any>`).  The walker sets `usesCurrentUser` on entering
   *  this seam, which is what makes the shell emit that binding; an `auth: ui`
   *  deployable mounts every page under the AuthGate, so the user is present
   *  by the time the body renders. */
  renderCurrentUserAccess(field: string): string {
    return `currentUser.${field}`;
  },

  // --- Interactive-table seam (M-T1.1) ------------------------------------

  /** A clickable header that drives client-side sort: clicking an
   *  inactive column selects it ascending; clicking the active column
   *  toggles the direction.  A ↑/↓ glyph marks the active column. */
  renderSortableHeader(spec) {
    const { header, field, sortKey, sortDir } = spec;
    const k = sortKey.name;
    const d = sortDir.name;
    const setK = reactStateSetter(k);
    const setD = reactStateSetter(d);
    const q = JSON.stringify(field);
    if (spec.component) {
      const onSort = `(key, dir) => { ${setK}(key); ${setD}(dir); }`;
      return `<${spec.component} field=${q} sortKey={${k}} sortDir={${d}} onSort={${onSort}}>${header}</${spec.component}>`;
    }
    const onClick =
      `() => { if (${k} === ${q}) { ${setD}(${d} === "asc" ? "desc" : "asc"); } ` +
      `else { ${setK}(${q}); ${setD}("asc"); } }`;
    const arrow = `{${k} === ${q} ? (${d} === "asc" ? " ↑" : " ↓") : ""}`;
    // A real `<button>` (not a `<span onClick>`) so the sort control is
    // keyboard-focusable and carries an implicit ARIA role — the a11y gates
    // (svelte-check `--fail-on-warnings`, axe) reject a clickable span.  The
    // style resets the native button chrome so it still reads as a header.
    const style = `{ background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", userSelect: "none" }`;
    return `<button type="button" style={${style}} onClick={${onClick}}>${header}${arrow}</button>`;
  },

  /** Sort the rows array by the active `sortKey` column in `sortDir`
   *  order.  Copies first (`[...]`) so the source array isn't mutated;
   *  the `as number` casts satisfy the type-checker while relational
   *  `<` compares strings and numbers correctly at runtime. */
  renderSortedRows({ rowsExpr, sortKey, sortDir }) {
    // `columns` is unused here: JS indexes the row by the runtime sort key
    // directly, so the sortable-column list a statically-typed target needs is
    // information this target already has at runtime.
    const k = sortKey.name;
    const d = sortDir.name;
    // `sv` unwraps a decimal-like value before comparing: a `money`/`decimal`
    // cell is a decimal.js Decimal OBJECT whose `valueOf()` returns a STRING, so
    // a bare `<` compares the decimal text and sorts [10, 100, 9].  `Number()`
    // goes through that same `valueOf`, which is what makes it the correct
    // numeric read.  Non-objects, arrays and NaN pass through untouched, so
    // string and boolean columns keep their existing ordering.  Same rule as the
    // shared `sortRows` helper the strict-template frontends call.
    const sv =
      `const sv = (v: unknown) => ` +
      `(v === null || typeof v !== "object" || Array.isArray(v)) ? v : ` +
      `(Number.isNaN(Number(v)) ? v : Number(v)); `;
    return (
      `[...(${rowsExpr})].sort((a, b) => { if (!${k}) { return 0; } ` +
      sv +
      `const av = sv((a as Record<string, unknown>)[${k}]); ` +
      `const bv = sv((b as Record<string, unknown>)[${k}]); ` +
      `const c = av === bv ? 0 : (av as number) < (bv as number) ? -1 : 1; ` +
      `return ${d} === "desc" ? -c : c; })`
    );
  },

  /** Prev / "Page N of M" / Next pager, wired to the `page` state field.
   *  Prev disables on page 1; Next disables once the window reaches the
   *  total.  Inline-styled so it stays pack-agnostic (like the sort header). */
  renderPager(spec) {
    const p = spec.page.name;
    const setP = reactStateSetter(p);
    const pages = spec.totalPagesExpr;
    const style = `{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "0.5rem", marginTop: "0.75rem" }`;
    return (
      `<div style={${style}} data-testid="pager">` +
      `<button type="button" disabled={${p} <= 1} onClick={() => ${setP}(${p} - 1)}>${spec.chrome.prevText}</button>` +
      `<span>${spec.chrome.pageOfText(p, pages)}</span>` +
      `<button type="button" disabled={${p} >= ${pages}} onClick={() => ${setP}(${p} + 1)}>${spec.chrome.nextText}</button>` +
      `</div>`
    );
  },

  /** A controlled search box driving the client-side filter.  `value`/`onChange`
   *  is React's two-way idiom; inline-styled so it stays pack-agnostic. */
  renderFilterInput(filter, labels) {
    const n = filter.name;
    const setN = reactStateSetter(n);
    const style = `{ marginBottom: "0.75rem", padding: "0.375rem 0.5rem" }`;
    return (
      `<input type="search" ${labels.placeholderAttr} ${labels.ariaAttr} ` +
      `value={${n}} onChange={(e) => ${setN}(e.target.value)} ` +
      `style={${style}} data-testid="table-filter" />`
    );
  },

  /** Inline case-insensitive substring filter across every row value.  `Object
   *  .values` hits the `{}` overload (→ `any[]`), so no per-value cast; the row
   *  cast satisfies strict indexing.  An empty query passes all rows. */
  renderFilteredRows({ rowsExpr, filter }) {
    // `columns` unused: `Object.values` enumerates the row at runtime, so the
    // searchable field list a statically-typed target needs is redundant here.
    const q = filter.name;
    return (
      `((${rowsExpr}) ?? []).filter((r) => { const __q = (${q}).trim().toLowerCase(); ` +
      `return __q === "" || Object.values(r as Record<string, unknown>)` +
      `.some((v) => v != null && String(v).toLowerCase().includes(__q)); })`
    );
  },

  /** Wrap a multi-root table (filter box / pager siblings) in a JSX fragment so
   *  it's a single element in a `QueryView`'s `{cond && ( … )}` slot.  The
   *  `<>…</>` shorthand needs no import. */
  wrapMultiRoot(markup) {
    return `<>${markup}</>`;
  },

  // --- DataGrid seam ------------------------------------------------------

  /** TSX puts the grid's child component at MODULE scope in the page's own
   *  file — legal here, impossible on Vue/Svelte (one component per file). */
  /** React's `cell` callback destructures `{ row }`; the child binds
   *  `row.original` to this local through one cast (the child is generic over
   *  the row type, so `row.original.name` would not typecheck). */
  dataGridRowVar: "__loomRow",

  renderDataGridChild(spec, ctx) {
    return renderReactDataGridChild(spec, ctx);
  },

  /** `<RefLabel>` from `src/lib/ref-label.tsx` (`react/ref-label-runtime.ts`)
   *  — the pack's `IdValue` becomes its children, i.e. the fallback. */
  renderRefLabelWrap(spec, ctx) {
    const tag = nameFrom(ctx, "../lib/ref-label", "RefLabel");
    return {
      open: `<${tag} path=${JSON.stringify(spec.apiPath)} id={ ${spec.idExpr} }>`,
      close: `</${tag}>`,
    };
  },

  // --- API binding seam ---------------------------------------------------

  /** Turn a detected api call into React-Query naming + import.
   *  `Customer.create` → `{ varName: "__createCustomer__0", hookName:
   *  "useCreateCustomer", importFrom: "../api/customer", argsRendered: [] }`.
   *  Mirrors the formula at
   *  `walker/api-hooks.ts:60-103` pre-extraction. */
  bindDataAccess(detected: DetectedApiCall, renderArg: (e: ExprIR) => string): DataBinding {
    if (detected.kind === "workflow-instance") {
      // `Fulfillment.instances.all` → useAllFulfillmentInstances();
      // `Fulfillment.instances.byId(id)` → useFulfillmentInstanceById(id).
      // Both live in the shared `../api/workflows` module.
      const wf = upperFirstName(detected.aggregateName);
      const isAll = detected.operation === "all";
      return {
        varName: isAll ? `all${wf}Instances` : `${lowerFirstName(detected.aggregateName)}Instance`,
        hookName: isAll ? `use${wf}InstanceList` : `use${wf}InstanceById`,
        importFrom: "../api/workflows",
        argsRendered: detected.args.map(renderArg),
      };
    }
    if (detected.kind === "route" && detected.operation === "send") {
      // `match await SalesApi.importOrder(…)` → useSendImportOrder(), in `../api/routes`.
      return {
        varName: `__send${upperFirstName(detected.aggregateName)}__0`,
        hookName: routeWriteHookName(detected.aggregateName),
        importFrom: "../api/routes",
        argsRendered: [],
      };
    }
    if (detected.kind === "route") {
      // `SalesApi.getOrderHistory(id: x)` → useGetOrderHistory(x), in `../api/routes`.
      return {
        varName: lowerFirstName(detected.aggregateName),
        hookName: routeHookName(detected.aggregateName),
        importFrom: "../api/routes",
        argsRendered: detected.args.map(renderArg),
      };
    }
    if (detected.kind === "projection") {
      // `Sales.SalesTotals` → useSalesTotals().  A singleton projection read
      // takes no arguments and no id — the projection IS the row — so there is
      // no operation in the name, unlike an aggregate's `useAll…` / `use…ById`.
      // Lives in the shared `../api/projections` module.
      const proj = upperFirstName(detected.aggregateName);
      return {
        varName: lowerFirstName(proj),
        hookName: `use${proj}`,
        importFrom: "../api/projections",
        argsRendered: [],
      };
    }
    const aggregate = detected.aggregateName;
    const op = detected.operation;
    return {
      varName: queryLocal(aggregate, op),
      hookName: detected.shortName
        ? `use${upperFirstName(detected.shortName)}`
        : hookFnName(aggregate, op),
      importFrom: `../api/${lowerFirstName(upperFirstName(aggregate))}`,
      argsRendered: detected.args.map(renderArg),
    };
  },

  /** TSX rewrites the IR call site to the local hook variable
   *  produced by `renderDataBindings`.  See the contract docs at
   *  `src/generator/_walker/target.ts` for the full rationale —
   *  the short version: React Query hoists `useXxx()` ONCE per
   *  component, every call site references the resulting var, and
   *  any chained access (`.data`, `.mutate(args)`, `.isPending`)
   *  comes from the surrounding IR walk via the standard
   *  member / method-call codepath.  The contract returns ONLY
   *  the var name — the IR-node-level emission.
   *
   *  `renderedArgs` is unused (TSX never invokes the hook at the
   *  call site).  Kept in the signature for cross-target shape
   *  symmetry with HEEx. */
  renderApiCall(call: ApiCallSite, _renderedArgs: string): string {
    return call.varName ?? queryLocal(call.aggregateName, call.operation);
  },

  /** Hoist one `const <var> = useXxx(args);` line per unique hook
   *  usage.  When `varName`/`hookName`/`argsRendered` are supplied
   *  on the ApiCallSite (the delegating walker passes DataBinding
   *  fields through), the target uses them verbatim — this
   *  preserves the View-hook shape (`useXxxView`) that the
   *  aggregate+op formula can't capture.  When absent (standalone
   *  test usage), the target falls back to recomputing from
   *  aggregate+op with empty args.
   *
   *  Iteration order preserves the caller's input order so the
   *  hoisted block reflects whatever ordering the walker tracks —
   *  pages today register hooks in the order they're discovered
   *  during the body walk (Map insertion order). */
  renderDataBindings(uses: ApiCallSite[]): string[] {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const u of uses) {
      const varName = u.varName ?? queryLocal(u.aggregateName, u.operation);
      if (seen.has(varName)) continue;
      seen.add(varName);
      const hookName = u.hookName ?? hookFnName(u.aggregateName, u.operation);
      const args = u.argsRendered ?? [];
      lines.push(`const ${varName} = ${hookName}(${args.join(", ")});`);
    }
    return lines;
  },

  // --- Match expression seam ----------------------------------------------

  /** Chain ternaries — `(p1) ? v1 : (p2) ? v2 : fallback`.  Match
   *  lowers via `src/ir/lower/lower-expr.ts` to a `match` IR node; the
   *  React walker emits the chained form (no native switch
   *  expression in JS).  When `elseArm` is undefined we emit
   *  `null` as the terminal — JSX renders nothing. */
  renderMatch(
    arms: ReadonlyArray<{ predicate: string; value: string }>,
    elseArm: string | undefined,
  ): string {
    return renderJsMatch(arms, elseArm);
  },

  /** Child-position match — the flat ternary chain, brace-wrapped
   *  below depth 0 (JSX-child syntax).  Byte-identical to the inline
   *  form the walker carried before the seam. */
  renderMatchChild(
    arms: ReadonlyArray<{ predicate: string; value: string }>,
    elseArm: string | undefined,
    depth: number,
  ): string {
    const inner = tsxTarget.renderMatch(
      arms.map((a) => ({ ...a, value: asExpression(a.value) })),
      elseArm === undefined ? undefined : asExpression(elseArm),
    );
    return depth === 0 ? inner : `{${inner}}`;
  },

  // --- List-comprehension seam --------------------------------------------

  /** `coll.map((item, idx) => (<Fragment key={key}>body</Fragment>))`.
   *  The keyed Fragment satisfies `useJsxKeyInIterable` without
   *  introducing a wrapper DOM node; the index binding is emitted only
   *  when referenced (else `noUnusedFunctionParameters` fires).
   *
   *  With an `empty:` arm the `.map` becomes the false branch of a
   *  `coll.length === 0 ? (empty) : (.map(…))` ternary.
   *
   *  Below depth 0 the result is wrapped as `<>{…}</>`, NOT as a bare
   *  `{…}`: a nested `For` lands in two different kinds of slot and the
   *  brace-only form is legal in just one of them.  In JSX CHILD position
   *  (`<Stack> … </Stack>`) both spellings work; in EXPRESSION position —
   *  a `QueryView { data: rows => For { … } }` body, which the pack
   *  template drops straight into `{query.data && ( … )}` — a bare `{…}`
   *  parses as an OBJECT LITERAL with an invalid property and the page
   *  never compiles (F2-CFE-3).  The fragment is self-contained, so it is
   *  valid in both. */
  renderMaybeAbsentList: (list) => `(${list} ?? [])`,

  renderForEach(
    coll: string,
    itemVar: string,
    indexVar: string,
    keyExpr: string,
    body: string,
    depth: number,
    emptyBody?: string,
  ): string {
    const usesIdx = referencesIdent(keyExpr, indexVar) || referencesIdent(body, indexVar);
    const params = usesIdx ? `(${itemVar}, ${indexVar})` : `(${itemVar})`;
    const inner = "  ".repeat(depth + 1);
    const close = "  ".repeat(depth);
    const mapExpr = [
      `${coll}.map(${params} => (`,
      `${inner}<${R.Fragment} key={${keyExpr}}>`,
      `${inner}  ${body}`,
      `${inner}</${R.Fragment}>`,
      `${close}))`,
    ].join("\n");
    const expr =
      emptyBody === undefined
        ? mapExpr
        : [
            `${coll}.length === 0 ? (`,
            `${inner}${emptyBody}`,
            `${close}) : (`,
            `${inner}${mapExpr}`,
            `${close})`,
          ].join("\n");
    return depth === 0 ? expr : `<>{${expr}}</>`;
  },

  // --- Navigation seam ----------------------------------------------------

  /** `navigate("/route", { state: { ...args } })` — React Router v6
   *  shape.  When `args` is empty, the second arg is omitted.
   *  `routeTemplate` is the target page's route path with `:param`
   *  placeholders left in place; the walker is responsible for
   *  interpolating param values into the route string before
   *  passing it in (React Router consumes literal paths). */
  renderNavigate(
    routeTemplate: string,
    args: ReadonlyArray<{ name: string; value: string }>,
    stateExpr?: string,
  ): string {
    return renderJsNavigate(routeTemplate, args, stateExpr, NAVIGATE);
  },

  renderComputedNavigate: (path: string): string => `${NAVIGATE}(${path})`,
  navigator: NAVIGATE,

  /** The magic route `id` reads the local `id` the shell destructures from
   *  `useParams<{ id: string }>()` (gated on `usesRouteId`). */
  renderRouteId(): string {
    return "id";
  },

  /** An OPTIONAL field's member read is null-safe (`p.budget?.amount`).  A
   *  `Budget?` ships `null` on the wire, so the verbatim read is a runtime
   *  `TypeError` on every record without one — invisible here until #2749 made
   *  the generated `build` script type-check the pages it bundles.
   *  Non-optional receivers fall through to the walker's verbatim emit. */
  /** A cell with no value to start from reads as nothing until it is set, so a
   *  read off it is null-safe like one off an optional.  The `!` keeps the
   *  field's declared type, which the model reads it as. */
  renderMemberRead(spec) {
    const chained = optionalChainedMemberRead(spec);
    if (!readsEmptyCell(spec.receiverExpr, spec.ctx)) return chained;
    const hop = spec.receiverExpr?.kind === "ref" ? "?." : ".";
    const read = chained ?? `${spec.receiver}${hop}${spec.member}`;
    return spec.memberType?.kind === "optional" ? read : `${read}!`;
  },

  /** An empty cell is `undefined`, a cleared one `null`, and a component's
   *  optional prop either: `!= null` is false for both.  So is a record's field,
   *  whose schema admits an answer that leaves it out. */
  exprNullTest(left, right, e, ctx) {
    const either = (x: ExprIR): boolean => x.kind === "member" || admitsBothAbsences(x, ctx);
    return either(e.left) || either(e.right) ? `(${left} ${e.op} ${right})` : null;
  },

  /** The callee declares the value; the model hands it a cell that may be
   *  empty still, or cleared (`null`) where the callee admits only `undefined`. */
  renderArgument(value, e, ctx) {
    if (e.kind !== "ref" || !e.type || !readsCell(e, ctx)) return value;
    if (e.type.kind === "optional" && !isJson(e.type.inner)) return `${value} ?? undefined`;
    return startsEmpty(e.type) ? `${value}!` : value;
  },

  /** A required `File` or value object read from a cell that may hold nothing
   *  yet is sent as the cell has it; the server refuses a missing one, and the
   *  refusal reaches the call's error arm. */
  renderRequestArgument(value, e, param, ctx) {
    const emptyCell =
      param.kind !== "optional" &&
      e.kind === "ref" &&
      e.type !== undefined &&
      readsCell(e, ctx) &&
      startsEmpty(e.type.kind === "optional" ? e.type.inner : e.type);
    const given = emptyCell ? `${value}!` : value;
    const held = param.kind === "optional" ? param.inner : param;
    if (!isReferencePair(ctx) || held.kind !== "primitive" || held.name !== "money") return given;
    const { precision, scale } = sizeOf(held);
    // A record's own value has the digits of its type; any other may have more.
    if (e.kind === "member" && isSize(e.memberType, precision, scale)) return given;
    return `${S.sentDecimal}(${given}, ${precision}, ${scale})`;
  },

  // --- Type-default seam --------------------------------------------------

  defaultInitFor(type: TypeIR): string {
    return defaultInitForJs(type, R.Decimal);
  },

  /** `LocaleSwitcher {}` → the generated `src/lib/locale-switcher.tsx`
   *  component, a named export the walker's import map carries. */
  renderLocaleSwitcher(_call, ctx) {
    return `<${nameFrom(ctx, "../lib/locale-switcher", "LocaleSwitcher")} />`;
  },

  renderCurrentUser() {
    return "currentUser";
  },

  renderOrgSwitch(_call, ctx) {
    return `<${nameFrom(ctx, "../components/OrgSwitch", "OrgSwitch")} />`;
  },

  renderFilterControl,

  renderApps(_call, ctx) {
    return `<${nameFrom(ctx, "../lib/apps", "Apps")} />`;
  },

  // --- Markup seams ---------------------------------------------------------

  /** JSX expression-comment in child position. */
  renderComment(text: string): string {
    return `{/* ${text} */}`;
  },

  /** A comment-only body: `return ( {/* … *​/} )` is the empty object `{}`,
   *  not a ReactNode — an empty fragment carries the comment instead. */
  wrapCommentOnlyRoot(comment: string): string {
    return `<>${comment}</>`;
  },

  /** JSX child-position interpolation — the brace wrap. */
  renderInterpolation(jsExpr: string): string {
    return `{${jsExpr}}`;
  },

  renderJsonText(jsExpr: string): string {
    return `JSON.stringify(${jsExpr} ?? undefined)`;
  },

  /** A rich-text sentence: the runtime's escaped HTML as inner HTML. */
  renderRichText(spec): string {
    return `<span dangerouslySetInnerHTML={{ __html: ${jsRichTranslateCall(spec)} }} />`;
  },

  /** JSX dynamic attribute — `name={expr}`, leading space included. */
  renderAttrBinding(name: string, jsExpr: string): string {
    return ` ${name}={${jsExpr}}`;
  },

  /** Parenthesised ternary.  Depth 0 sits directly inside the
   *  component's `return ( … )` parens; nested child positions need
   *  the JSX brace wrap.  Verbatim lift of the walk()-ternary case. */
  renderConditionalChild(cond: string, thenS: string, elseS: string, depth: number): string {
    const [yes, no] = [asExpression(thenS), asExpression(elseS)];
    const inner = `${cond} ? (\n${"  ".repeat(depth + 1)}${yes}\n${"  ".repeat(depth)}) : (\n${"  ".repeat(depth + 1)}${no}\n${"  ".repeat(depth)})`;
    return depth === 0 ? inner : `{${inner}}`;
  },

  /** JSX object-literal style attribute with camelCased CSS keys. */
  renderStyleAttr(
    entries: ReadonlyArray<{ key: string; rendered: string; literal?: string }>,
  ): string {
    if (entries.length === 0) return "";
    const parts = entries.map(({ key, rendered }) => {
      const camelKey = key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      return `${JSON.stringify(camelKey)}: ${rendered}`;
    });
    return ` style={{ ${parts.join(", ")} }}`;
  },

  /** JSX text escaping — entity-escape the expression / tag
   *  delimiters (and `&` first so entity refs don't double-escape).
   *  Behaviour-identical to `walker/shared/args.ts:escapeJsxText`
   *  (kept local so this module stays self-contained). */
  escapeText(text: string): string {
    return escapeJsFamilyText(text);
  },

  /** JSX static-attribute escaping — the same rule every real static-attr
   *  emit site in this backend already shares (`_walker/a11y-emit.ts`'s
   *  `escapeHtmlAttr`, consumed by `ariaLabelAttr` / `localizedAriaLabelAttr`
   *  / a static `label:`/`title:` hint), declared on the contract (Wave 2
   *  packet 2.2). */
  escapeAttr(text: string): string {
    return escapeHtmlAttr(text);
  },

  // --- Store seam (Stage 5) -----------------------------------------------

  /** A `<Store>.<field>` read → the Zustand selector the page shell binds:
   *  `useCart((s) => s.lines)`.  The shell binds it to a local named after
   *  the field; the body references that bare local. */
  renderStoreFieldRead(ref: { storeName: string; field: string }): string {
    return `${storeHookName(ref.storeName)}((s) => s.${ref.field})`;
  },

  /** A `<Store>.<action>(args)` call.  The shell binds the action via
   *  `useCart((s) => s.clear)` to a local named after the action; the call
   *  site invokes that bare local. */
  renderStoreActionCall(
    ref: { storeName: string; action: string; local: string },
    renderedArgs: string,
  ): string {
    return `${ref.local}(${renderedArgs})`;
  },

  /** Render a `variant-match` (async-actions-and-effects.md Stage 2) as
   *  React's async envelope: `await` the hoisted mutation (`mutateAsync`),
   *  reify a caught `ApiError` into the union's error variant (its `type`
   *  overwritten server-side by the ProblemDetails URI, re-stamped here to the
   *  statically-known error tag), then a discriminant `switch (result.type)`
   *  binding each arm's narrowed local.  walker-core resolved every piece —
   *  this only assembles the TSX skeleton. */
  renderVariantMatch(spec: VariantMatchSpec): string {
    const mutate = spec.mutationVar
      ? spec.mutateTarget === undefined
        ? `${spec.mutationVar}.mutateAsync(${spec.mutateArgs})`
        : `${spec.mutationVar}.press(${spec.mutateTarget}).send(${spec.mutateArgs})`
      : // Degenerate: no detected remote op (walker-core still delegates so the
        // statement is never dropped) — leave a typed placeholder await.
        `Promise.reject(new Error("no remote op for variant-match"))`;
    return spec.live ? renderLiveVariantMatch(spec, mutate) : renderJsVariantMatch(spec, mutate);
  },
};
