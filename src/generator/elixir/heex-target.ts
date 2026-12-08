// ---------------------------------------------------------------------------
// HEEx `WalkerTarget` — the Phoenix LiveView implementation of the
// cross-framework walker contract (`src/generator/_walker/target.ts`).
//
// A HEEx body runs on the shared walker core.  Primitives render through
// their shared `emit*` functions and the procedural `heex-pack.ts`, except the
// ones whose LiveView wiring (a changeset bound in `mount`, a hoisted
// `handle_event`, an assign the page loads) the shared emitters do not model:
// those render whole through the overrides below (`heex-form.ts`,
// `heex-table.ts`, `heex-display.ts`, …).  Every expression and text slot
// renders through the HEEx expression renderer (`heex-walker-core.ts`), so a
// value reads the same wherever it appears.
//
// `framework: "phoenixLiveView"` matches the IR enum.
// ---------------------------------------------------------------------------

import type { ExprIR, TypeIR } from "../../ir/types/loom-ir.js";
import { requireFrontendAxes } from "../../util/frontend-axes.js";
import { snake } from "../../util/naming.js";
import { ELIXIR_RUNTIME as RT } from "../_symbols/plan.js";
import { unreachableExprLeaves } from "../_walker/js-expr-leaves.js";
import { WALKER_PRIMITIVES } from "../_walker/registry.js";
import type { ApiCallSite, RenderPosition, StateRef, WalkerTarget } from "../_walker/target.js";
import type { WalkContext as SharedWalkContext, WalkContext } from "../_walker/walker-core.js";
import { renderHeexAction } from "./heex-action.js";
import { renderHeexUserComponent } from "./heex-component.js";
import {
  heexEnumBadgeText,
  renderChart,
  renderFileLink,
  renderFileUpload,
  renderIdLink,
  renderProvenanceInfo,
  renderTimeline,
} from "./heex-display.js";
import { bindStateInput, renderDestroyForm, renderForm } from "./heex-form.js";
import { hoistLambdaToHandler, storeActionEvent } from "./heex-handlers.js";
import { testIdAttr } from "./heex-markup.js";
import { renderModal } from "./heex-modal.js";
import { dedentTail, indentTail } from "./heex-pack.js";
import { bindHeexQueryView, queryViewDataContext } from "./heex-query.js";
import { renderTable, withRowType } from "./heex-table.js";
import {
  escapeHeexAttr,
  escapeHeexText,
  type WalkContext as HeexWalkContext,
  type HeexWalkSink,
  heexContextOf,
  matchArmContext,
  renderExpr,
  renderInTemplate,
  rendersMarkupBlock,
} from "./heex-walker-core.js";
import { pgettextCall } from "./i18n.js";
import { renderLocaleSelect } from "./locale.js";
import { ELIXIR_CTX_FREE_LEAVES } from "./render-expr.js";

export const heexTarget: WalkerTarget = {
  /** A translated rich sentence: `rich_text/2` formats the holes, escapes the
   *  text and turns the `<b>`/`<i>`/`<code>` tags into elements, so a locale
   *  can reorder the parts. */
  renderRichText({ key, message, values }) {
    const bindings = (values ?? []).map((v) => `${v.name}: ${v.expr}`).join(", ");
    return `<%= ${RT.richText}(${pgettextCall(key, message)}, [${bindings}]) %>`;
  },
  framework: "phoenixLiveView",
  axes: requireFrontendAxes("phoenixLiveView"),

  // --- Walk-scope seams ---------------------------------------------------

  /** A `For` item, a block `match` arm and a `QueryView` `data:` body render
   *  under their own HEEx walk context: the item's row aggregate, the arm's
   *  load gate, the data param's assign. */
  scopeSink(sink, scope): HeexWalkSink | undefined {
    const heex = heexContextOf(sink);
    if (!heex) return undefined;
    switch (scope.kind) {
      case "row":
        return { heex: withRowType(heex, scope.collection, scope.param) };
      case "match-arm":
        return { heex: matchArmContext(scope.match, scope.index, heex) };
      case "query-data":
        return { heex: queryViewDataContext(scope.query, scope.param, heex) };
      case "tab-group":
        // Number the group on entry, before its panels walk, so a nested
        // group gets a later id than its parent (see `tabSeq`).  The panels
        // walk under the same context.
        heex.tabSeq.value += 1;
        heex.tabSeq.reserved = [...(heex.tabSeq.reserved ?? []), heex.tabSeq.value];
        return undefined;
    }
  },

  /** A `QueryView` reads an assign its LiveView loads in `handle_params`; the
   *  load is registered here, after the view's branches registered theirs. */
  bindQueryView(spec, ctx) {
    const heex = heexContextOf(ctx.sink);
    return heex ? bindHeexQueryView(spec.call, heexWalkContext(heex, ctx)) : undefined;
  },

  /** A LiveView handler body lives in a `handle_event/3` clause, apart from
   *  the markup: an inline lambda is hoisted into one, a named page action or
   *  a store action already has its own, a bound input writes its field back
   *  through one, and the use site names the event. */
  bindEventHandler(source, ctx) {
    const heex = heexContextOf(ctx.sink);
    if (!heex) return undefined;
    switch (source.kind) {
      case "lambda":
        return hoistLambdaToHandler(source.lambda, heexWalkContext(heex, ctx));
      case "action":
        return snake(source.actionName);
      case "store-action":
        return storeActionEvent(source.storeName, source.actionName);
      case "input":
        return bindStateInput(source.stateName, source.control, heexWalkContext(heex, ctx));
    }
  },

  /** A handler the core would render at the use site.  Every LiveView
   *  handler is bound through `bindEventHandler`, so what reaches here is a
   *  button's `to:` navigation — which the pack renders as a link — and the
   *  click binds nothing. */
  renderEventHandler: () => "",

  /** `Slot()` in a component body: the caller's children when the component
   *  is inlined at its call site, otherwise the function component's
   *  `@inner_block`, which the component emitter then declares. */
  renderChildrenSlot(ctx, depth) {
    const heex = heexContextOf(ctx.sink);
    if (!heex) {
      throw new Error("heexTarget.renderChildrenSlot: no HEEx walk context in the sink");
    }
    if (heex.inlineSlot) return indentTail(heex.inlineSlot(), depth);
    heex.slotUsed.value = true;
    return "{render_slot(@inner_block)}";
  },

  /** An absent `QueryView` branch: the pack fills in its default markup. */
  emptyChild: "",

  /** Every expression a shared emitter renders goes through the HEEx
   *  expression renderer, in template position — a primitive's `testid:`
   *  binding, `style:` value or ICU hole reads as any other Elixir value. */
  renderExprOverride(expr, ctx) {
    const heex = heexContextOf(ctx.sink);
    if (!heex) return undefined;
    return renderExpr(expr, { ...heexWalkContext(heex, ctx), position: "template" });
  },

  /** A non-literal TEXT — a value child, or a primitive's caption — renders as
   *  a template slot: `<%= expr %>`, a `label(…)` as its gettext call or
   *  escaped English.  Markup (a primitive or component call, a `match` over
   *  markup) and a string literal take the shared path, which walks the one
   *  and escapes the other with `escapeText`. */
  renderTextContentOverride(expr, ctx) {
    const heex = heexContextOf(ctx.sink);
    if (!heex || (expr.kind === "literal" && expr.lit === "string")) return undefined;
    const walkCtx = heexWalkContext(heex, ctx);
    if (rendersAsMarkup(expr, walkCtx)) return undefined;
    return renderInTemplate(expr, walkCtx);
  },

  /** An `EnumBadge`'s text, through the HEEx enum-label lookup (which
   *  also resolves a table row's field type). */
  renderEnumBadgeText(value, ctx) {
    const heex = heexContextOf(ctx.sink);
    return heex ? heexEnumBadgeText(value, heexWalkContext(heex, ctx)) : undefined;
  },

  /** A call into the Gettext runtime: `pgettext(<key>, <English>)`, wrapped in
   *  `icu/2` with a keyword list of the holes for an interpolated message.
   *  The context is Loom's catalog key, so the `.po` entry and the other
   *  frontends' catalogs stay the same message. */
  renderTranslate({ key, message, values }) {
    const call = pgettextCall(key, message);
    if (!values || values.length === 0) return call;
    return `${RT.icu}(${call}, [${values.map((v) => `${v.name}: ${v.expr}`).join(", ")}])`;
  },

  // Expression-syntax leaves.  Every expression a shared emitter renders goes
  // through `renderExprOverride` to the HEEx expression renderer, so the JS-shaped leaves
  // stay unreachable and throw if that ever regresses — except the literal,
  // which the shared emitters also spell directly (a nav destination).
  ...unreachableExprLeaves,
  exprLiteral: (lit, value) => ELIXIR_CTX_FREE_LEAVES.literal(lit, value),

  // --- State seam ---------------------------------------------------------

  /** HEEx differentiates template (`@field`) from handler
   *  (`socket.assigns.field`).  Mirrors heex-walker.ts:253-259 and
   *  the ref-case branch at :366. */
  renderStateRead(ref: StateRef, position: RenderPosition): string {
    const snakeName = snakeLocal(ref.name);
    return position === "template" ? `@${snakeName}` : `socket.assigns.${snakeName}`;
  },

  /** Pipe step: `|> assign(:field, value)`.  The caller pipes the
   *  socket through these as part of handler-body composition.
   *  Mirrors `case "assign"` at heex-walker.ts:1566-1572. */
  renderStateWrite(ref: StateRef, value: string): string {
    return `|> assign(:${snakeLocal(ref.name)}, ${value})`;
  },

  /** Unreachable: HEEx writes state in hoisted `handle_event` clauses
   *  (`heex-handlers.ts`), never through the shared `stateWrite`. */
  renderNestedStateWrite(): never {
    throw new Error(
      "heexTarget.renderNestedStateWrite: HEEx writes state in its hoisted handle_event clauses; this should never be called.",
    );
  },

  // --- Data-access seam ----------------------------------------------------

  /** LiveView keeps page state in the session process, so a body's data
   *  access is an in-process call to the aggregate's Phoenix context module:
   *  `<App>.<Context>.<op>_<aggregate_snake>!(args)`.  The binding IS that
   *  call — there is no client handle to declare — and its arguments render
   *  through the HEEx expression renderer under the walk context in `ctx.sink`, since the
   *  shared expression renderer does not speak Elixir. */
  bindDataAccess(access, _renderArg, ctx) {
    const heex = heexContextOf(ctx?.sink);
    if (!heex) {
      throw new Error("heexTarget.bindDataAccess: no HEEx walk context in the sink");
    }
    const contextModule = heex.contextModuleByAggName.get(access.aggregateName) ?? heex.appModule;
    const fn = codeInterfaceFnName(access.aggregateName, access.operation);
    const argsRendered = access.args.map((a) => renderExpr(a, heex));
    return {
      varName: `${contextModule}.${fn}(${argsRendered.join(", ")})`,
      hookName: fn,
      importFrom: contextModule,
      argsRendered,
    };
  },

  /** The in-process context call, written at the site.  A site the shared
   *  core binds carries the whole call as `varName`; the HEEx expression renderer passes
   *  the bare operation and prepends the context module itself. */
  renderApiCall(call: ApiCallSite, renderedArgs: string, ctx?: WalkContext): string {
    if (ctx !== undefined && call.varName !== undefined) return call.varName;
    const fn = codeInterfaceFnName(call.aggregateName, call.operation);
    return renderedArgs.length === 0 ? `${fn}()` : `${fn}(${renderedArgs})`;
  },

  /** Empty — LiveView reads in `mount/3` / `handle_params/3` and writes from
   *  `handle_event/3`; a page declares no per-page binding. */
  renderDataBindings(_uses: ApiCallSite[]): string[] {
    return [];
  },

  // --- Match expression seam ----------------------------------------------

  /** Elixir `cond do … true -> fallback end`.  Caller wraps in
   *  `<%= … %>` when in template position — this method emits the
   *  bare cond.  Mirrors `renderMatch` at heex-walker.ts:543-552
   *  (without the position-dependent wrap). */
  renderMatch(
    arms: ReadonlyArray<{ predicate: string; value: string }>,
    elseArm: string | undefined,
  ): string {
    const armLines = arms.map((a) => `      ${a.predicate} -> ${a.value}`).join("\n");
    const fallback = elseArm !== undefined ? `\n      true -> ${elseArm}` : "";
    return `cond do\n${armLines}${fallback}\n    end`;
  },

  /** A `match` whose arms are markup: the `cond` BLOCK form, each arm's
   *  markup under its `<% p -> %>` clause.  `cond` raises `CondClauseError`
   *  when no arm matches, so a match without an authored `else` renders
   *  nothing (`<%= nil %>`) rather than crashing at request time. */
  renderMatchChild(
    arms: ReadonlyArray<{ predicate: string; value: string }>,
    elseArm: string | undefined,
    depth: number,
  ): string {
    const lines = ["<%= cond do %>"];
    for (const a of arms) {
      lines.push(`  <% ${a.predicate} -> %>`, `    ${dedentTail(a.value, depth + 1)}`);
    }
    lines.push(
      "  <% true -> %>",
      elseArm !== undefined ? `    ${dedentTail(elseArm, depth + 1)}` : "    <%= nil %>",
      "<% end %>",
    );
    return indentTail(lines.join("\n"), depth);
  },

  // --- Navigation seam ----------------------------------------------------

  /** `push_navigate(socket, to: ~p"/route?k=v")`.  Mirrors
   *  `renderNavigate` at heex-walker.ts:690-715.  Query-string
   *  composition is the contract's `args` set; the WalkerTarget
   *  expects them rendered already by the caller. */
  renderNavigate(
    routeTemplate: string,
    args: ReadonlyArray<{ name: string; value: string }>,
    _stateExpr?: string,
  ): string {
    // HEEx cannot embed an arbitrary expression into a `~p` sigil's
    // query string — the sigil is compile-time interpolated against
    // a known route template.  When the contract supplies
    // `stateExpr` (TSX escape hatch), Phoenix falls back to the
    // args-empty `push_navigate`; the source's pre-built state
    // object is opaque to the route.  Callers needing a richer
    // shape route through `handle_event` instead.
    if (args.length === 0) {
      return `push_navigate(socket, to: ~p"${routeTemplate}")`;
    }
    const queryPairs = args.map((a) => `${snakeLocal(a.name)}=#{${a.value}}`).join("&");
    return `push_navigate(socket, to: ~p"${routeTemplate}?${queryPairs}")`;
  },

  // --- Type-default seam --------------------------------------------------

  defaultInitFor(type: TypeIR): string {
    return defaultInitForHeex(type);
  },

  // --- Markup seams ---------------------------------------------------------
  //
  // The shared emitters render through these.

  /** HEEx template comment. */
  renderComment(text: string): string {
    return `<%!-- ${text} --%>`;
  },

  /** An Elixir expression in HEEx text position: `<%= expr %>`. */
  renderInterpolation(expr: string): string {
    return `<%= ${expr} %>`;
  },

  /** HEEx dynamic attribute: ` attr={expr}`. */
  renderAttrBinding(name: string, jsExpr: string): string {
    return ` ${name}={${jsExpr}}`;
  },

  /** A ternary whose branches are markup: the `if` BLOCK form, `<%= if c do
   *  %> … <% else %> … <% end %>`.  The expression form `if c, do: a, else: b`
   *  takes Elixir terms, and markup there is not valid HEEx. */
  renderConditionalChild(cond: string, thenS: string, elseS: string, depth: number): string {
    const fragment = [
      `<%= if ${cond} do %>`,
      indentLines(dedentTail(thenS, depth + 1), 1),
      "<% else %>",
      indentLines(dedentTail(elseS, depth + 1), 1),
      "<% end %>",
    ].join("\n");
    return indentTail(fragment, depth);
  },

  // Whole-primitive overrides.  A LiveView form binds an Ecto changeset in
  // `mount` and posts to a hoisted `handle_event`; a table re-runs its read
  // from a hoisted sort/page clause; an upload rides `allow_upload/3`; a
  // modal, a file link, a provenance disclosure, an audit timeline, a
  // reference link's label and a chart's rows read assigns the page loads.
  // None of that fits the client-handle shape the shared emitters produce, so
  // these render their HEEx whole, as Feliz's and Flutter's overrides do, and
  // record their bindings on the HEEx walk context the LiveView emitter reads.
  renderCreateForm: wholePrimitive(renderForm),
  renderOperationForm: wholePrimitive(renderForm),
  renderWorkflowForm: wholePrimitive(renderForm),
  renderDestroyForm: wholePrimitive(renderDestroyForm),
  renderModal: wholePrimitive(renderModal),
  renderFileLink: wholePrimitive(renderFileLink),
  renderProvenanceInfo: wholePrimitive(renderProvenanceInfo),
  renderTimeline: wholePrimitive(renderTimeline),
  renderTable: wholePrimitive(renderTable),
  renderFileUpload: wholePrimitive(renderFileUpload),
  renderIdLink: wholePrimitive(renderIdLink),
  renderChart: wholePrimitive(renderChart),

  /** `Action(<instance>.<operation>)` — a LiveView runs the operation from a
   *  hoisted `handle_event` clause, not through a client mutation handle, so
   *  the whole primitive renders here (`heex-action.ts`). */
  renderAction(call, ctx, depth) {
    const heex = heexContextOf(ctx.sink);
    if (!heex || call.kind !== "call") return null;
    return indentTail(renderHeexAction(call, heexWalkContext(heex, ctx)), depth);
  },

  /** A user `component` call: a function-component invocation, a
   *  `<.live_component>` for an `extern` one, or the body inlined into the
   *  caller when it needs host-LiveView state (`heex-component.ts`). */
  renderUserComponent(call, ctx, depth) {
    const heex = heexContextOf(ctx.sink);
    if (!heex || call.kind !== "call") return null;
    const comp = heex.ui.components.find((c) => c.name === call.name);
    if (!comp) return null;
    return indentTail(renderHeexUserComponent(call, comp, heexWalkContext(heex, ctx)), depth);
  },

  /** `LocaleSwitcher {}` → a `<select>` over the shipped locales, each under
   *  its own generate-time name (`Deutsch`, `Français`).  Choosing one writes
   *  the `<namespace>_locale` cookie and reloads under `?lang=<tag>`, the two inputs
   *  the server-side negotiation reads first (the URL, then the cookie). */
  // `Apps {}` lists the apps of the gateway in front of this ui, and renders
  // nothing outside one.  A LiveView ui renders inside its backend, which no
  // gateway gathers, so it is always outside one: the page says so in a HEEx
  // comment, which reaches no browser.
  renderApps(_call, _ctx, depth) {
    return `${"  ".repeat(depth)}<%!-- Apps: no gateway serves a LiveView ui, so there are no apps to list --%>`;
  },

  renderLocaleSwitcher(call, ctx, depth) {
    const heex = heexContextOf(ctx.sink);
    if (!heex || call.kind !== "call") {
      throw new Error("heexTarget.renderLocaleSwitcher: no HEEx walk context in the sink");
    }
    const walkCtx = heexWalkContext(heex, ctx);
    const testid = testIdAttr(call, walkCtx) || ' data-testid="locale-switcher"';
    return indentTail(renderLocaleSelect(walkCtx.appModule, walkCtx.locales ?? [], testid), depth);
  },

  /** `For` → LiveView's for-comprehension block, `<%= for x <- coll do %> …
   *  <% end %>`.  No keyed wrapper: LiveView tracks a comprehension's items
   *  itself.  `for` has no else clause, so an `empty:` arm wraps the loop in
   *  an `Enum.empty?/1` guard, reading the collection twice. */
  renderForEach(
    coll: string,
    itemVar: string,
    _indexVar: string,
    _keyExpr: string,
    body: string,
    depth: number,
    emptyBody?: string,
  ): string {
    const loop = [
      `<%= for ${snake(itemVar)} <- ${coll} do %>`,
      indentLines(dedentTail(body, depth + 1), 1),
      "<% end %>",
    ].join("\n");
    const fragment =
      emptyBody === undefined
        ? loop
        : [
            `<%= if Enum.empty?(${coll}) do %>`,
            indentLines(dedentTail(emptyBody, depth + 1), 1),
            "<% else %>",
            indentLines(loop, 1),
            "<% end %>",
          ].join("\n");
    return indentTail(fragment, depth);
  },

  /** Flat quoted CSS string — the HEEx spelling of the `style: {…}`
   *  escape hatch: string-literal values verbatim, other values via their
   *  rendered expression, `"` entity-escaped so the attribute stays
   *  well-formed. */
  renderStyleAttr(
    entries: ReadonlyArray<{ key: string; rendered: string; literal?: string }>,
  ): string {
    if (entries.length === 0) return "";
    const css = entries
      .map(({ key, rendered, literal }) => `${key}: ${literal ?? rendered}`)
      .join("; ")
      .replace(/"/g, "&quot;");
    return ` style="${css}"`;
  },

  /** HEEx text escaping.  Delegates to the one funnel the HEEx renderers use
   *  (`escapeHeexText`), so the shared emitters and the whole-primitive
   *  overrides can never disagree on escaping (a standalone copy here would
   *  drift from `renderChild` / `renderInTemplate`). */
  escapeText(text: string): string {
    return escapeHeexText(text);
  },

  /** HEEx attribute escaping.  Delegates to the LIVE funnel
   *  (`escapeHeexAttr`) every real `attr="…"` emit site already shares
   *  (the HEEx renderers and `heex-walker-core.ts`), same discipline as
   *  `escapeText` above. */
  escapeAttr(text: string): string {
    return escapeHeexAttr(text);
  },
};

// ---------------------------------------------------------------------------
// Store seam (Stage 5) — HEEx-specific.
//
// The cross-framework `WalkerTarget.renderStoreFieldRead`/`…ActionCall`
// signatures are shaped for a client-state frontend (`{ storeName, field }` /
// a shell-bound `local`).  Phoenix LiveView needs a position-aware read + an
// `update/3` call form, so the store seams live as standalone helpers the HEEx
// expression renderer calls directly.  Keeping them off the `WalkerTarget`
// object keeps `heexTarget` byte-conformant to the shared contract.
//
// A `store Cart { … }` mounted on a LiveView page is seeded as one per-page
// assign — `assign(:cart, %Cart{})` — and rendered as a dedicated
// `<App>Web.Stores.Cart` module (defstruct + pure action fns).  The seams:
//
//   - read,  template position: `@cart.count`
//   - read,  handler  position: `socket.assigns.cart.count`
//   - call,  0 args: `update(socket, :cart, &Cart.clear/1)`
//   - call,  N args: `update(socket, :cart, fn c -> Cart.add(c, sku) end)`
//
// Namespaced through the `:<store_snake>` assign so a page `state { count }`
// and a `Cart.count` read never collide — there is no flat `@count`.

/** `Cart.count` read → `@cart.count` (template) / `socket.assigns.cart.count`
 *  (handler).  `store` is the PascalCase store name; the assign key is its
 *  snake form. */
export function renderHeexStoreFieldRead(
  store: string,
  field: string,
  position: RenderPosition,
): string {
  const assign = snakeLocal(store);
  const f = snakeLocal(field);
  return position === "template" ? `@${assign}.${f}` : `socket.assigns.${assign}.${f}`;
}

/** `Cart.clear()` / `Cart.add(sku)` call → an `update/3` over the store's
 *  per-page assign applying the store module's pure fn.  0 args → a captured
 *  `&Cart.clear/1`; N args → a `fn c -> … end` so the draft struct flows in
 *  as the first argument.  Emits handler-position Elixir (a `handle_event`
 *  body) — it pipes/returns a new socket. */
export function renderHeexStoreActionCall(
  store: string,
  action: string,
  renderedArgs: string,
): string {
  const assign = snakeLocal(store);
  const module = upperFirstLocal(store);
  const fn = snakeLocal(action);
  if (renderedArgs.length === 0) {
    return `update(socket, :${assign}, &${module}.${fn}/1)`;
  }
  return `update(socket, :${assign}, fn c -> ${module}.${fn}(c, ${renderedArgs}) end)`;
}

// ---------------------------------------------------------------------------
// Internals.
// ---------------------------------------------------------------------------

/** The HEEx walk context a seam renders under: the sink's state, entered from
 *  `shared`, at the shared walk's heading depth. */
function heexWalkContext(heex: HeexWalkContext, shared: SharedWalkContext): HeexWalkContext {
  return { ...heex, sharedWalk: shared, headingDepth: shared.headingDepth };
}

/** Whether `expr` is markup the shared core renders: a primitive or user
 *  component call (a value object sharing a primitive's name, `Money`, is a
 *  construction instead), or a `match` / ternary whose branches are markup. */
function rendersAsMarkup(expr: ExprIR, ctx: HeexWalkContext): boolean {
  if (expr.kind === "call") {
    // A bare call in text/child position is a child, never a value: a value
    // object sharing a primitive's name (the built-in `Money`) is the
    // primitive here, as in the shared walker's text path.
    if (ctx.valueObjectsByName.has(expr.name) && WALKER_PRIMITIVES[expr.name] === undefined) {
      return false;
    }
    return (
      WALKER_PRIMITIVES[expr.name] !== undefined ||
      ctx.ui.components.some((c) => c.name === expr.name)
    );
  }
  return rendersMarkupBlock(expr, ctx);
}

/** Indent every non-empty line by `depth` levels. */
function indentLines(fragment: string, depth: number): string {
  const pad = "  ".repeat(depth);
  return fragment
    .split("\n")
    .map((line) => (line.length > 0 ? pad + line : line))
    .join("\n");
}

/** A whole-primitive override that renders `call` with `render` under the HEEx
 *  walk context in the sink, placed at the shared core's indent.  `null` (the
 *  shared path) only for a walk with no HEEx context. */
function wholePrimitive(
  render: (call: ExprIR & { kind: "call" }, ctx: HeexWalkContext) => string,
): (call: ExprIR, ctx: SharedWalkContext, depth: number) => string | null {
  return (call, ctx, depth) => {
    const heex = heexContextOf(ctx.sink);
    if (!heex || call.kind !== "call") return null;
    return indentTail(render(call, heexWalkContext(heex, ctx)), depth);
  };
}

/** Elixir literal-zero per type.  HEEx walker doesn't have a
 *  centralized version of this today (state inits in Phoenix are
 *  rare — `state {}` blocks lower into `mount/3` assigns).  Values
 *  match the spec §6 zero-value table in Elixir flavour. */
function defaultInitForHeex(type: TypeIR): string {
  if (type.kind === "primitive") {
    switch (type.name) {
      case "int":
      case "long":
        return "0";
      case "decimal":
      case "money":
        // Both are Decimal structs — zero is `Decimal.new("0")`, not `0`.
        return 'Decimal.new("0")';
      case "bool":
        return "false";
      case "string":
      case "date":
      case "datetime":
      case "guid":
        return '""';
    }
  }
  if (type.kind === "id" || type.kind === "enum") return '""';
  if (type.kind === "optional") return "nil";
  if (type.kind === "array") return "[]";
  return "nil";
}

/** Context module function name: `<op>_<aggregate_snake>!` (plural for
 *  list ops, singular otherwise).  Matches `renderApiCall` at
 *  `heex-walker.ts:693-712` byte-for-byte — same crude `<single>s`
 *  pluralisation, same `delete`/`destroy` aliasing, same `!` suffix
 *  on every non-list op. */
function codeInterfaceFnName(aggregate: string, op: string): string {
  const single = snakeLocal(aggregate);
  if (op === "create") return `create_${single}!`;
  if (op === "update") return `update_${single}!`;
  if (op === "delete" || op === "destroy") return `destroy_${single}!`;
  if (op === "all") return `list_${single}s!`; // crude plural — matches walker
  if (op === "byId") return `get_${single}!`;
  return `${snakeLocal(op)}_${single}!`;
}

// Self-contained naming helpers — same behaviour as util/naming.ts
// for the inputs the walker produces; keeps the target file
// independent of the wider toolchain.
function snakeLocal(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

/** PascalCase the first character — the Elixir module-name spelling of a
 *  store (`cart` / `Cart` → `Cart`).  Store names are already PascalCase in
 *  source, so this is just a defensive upper-first. */
function upperFirstLocal(s: string): string {
  return s.length === 0 ? s : s[0]!.toUpperCase() + s.slice(1);
}
