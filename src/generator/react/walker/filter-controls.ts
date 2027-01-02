// The controls that change a page's state outside a form, and `FilterBar`
// (`src/ir/plan/filter-controls.ts`).  Their components are the pack's
// `components-ui-filter-controls`; this writes the calls.
//
// Inside a `FilterBar` every change also puts the list back on its first page,
// in the same handler, so the address takes both as one entry of the history.
// An input there that is typed into keeps its text and hands it on once the
// typing pauses, so it writes through the plain setter.

import {
  boundState,
  controlArg,
  filterStates,
  heldValue,
  isPlainSelect,
  picksSeveral,
} from "../../../ir/plan/filter-controls.js";
import type { ExprIR, TypeIR } from "../../../ir/types/loom-ir.js";
import { enumPool } from "../../../ir/util/reachable-types.js";
import { bindAccess } from "../../_walker/data-access.js";
import { localizedPageChromeText, localizedPageChromeValue } from "../../_walker/i18n-emit.js";
import { enumBadgeValueExpr, selectOptionLabelExpr } from "../../_walker/model-text-sites.js";
import { pickerFailure } from "../../_walker/picker-failure.js";
import { renderPrimitive } from "../../_walker/render-primitive.js";
import {
  emitExpr,
  positionalChildren,
  testidAttr,
  type WalkContext,
} from "../../_walker/walker-core.js";
import { R, routeParamRef, urlStateRef } from "../react-symbols.js";
import { reactStateSetter } from "./state-setter.js";

type Call = ExprIR & { kind: "call" };

/** The pieces every labelled control shares: its label, and its `error:`. */
export interface ControlHead {
  readonly labelText: string;
  readonly error: string | undefined;
  readonly errorId: string | undefined;
}

/** The markup of a control `call` where the page needs more than the input
 *  every frontend has; `undefined` leaves it to that one. */
export function renderFilterControl(
  call: Call,
  ctx: WalkContext,
  depth: number,
  head: ControlHead,
): string | undefined {
  switch (call.name) {
    case "FilterBar":
      return filterBar(call, ctx, depth);
    case "Field":
    case "NumberField":
      return ctx.filterBar ? typedField(call, ctx, head) : undefined;
    case "DateField":
      return typedField(call, ctx, head);
    case "DateRangeField":
      return dateRange(call, ctx, head);
    case "SelectField":
      return ctx.filterBar || !isPlainSelect(call) ? choice(call, ctx, head) : undefined;
    default:
      return undefined;
  }
}

/** What sets `state`: its setter, and in a `FilterBar` the page number too. */
function change(state: string, ctx: WalkContext): string {
  const set = reactStateSetter(state);
  const first = ctx.filterBar?.page;
  return first ? `(v) => { ${set}(v); ${reactStateSetter(first)}(1); }` : `(v) => ${set}(v)`;
}

const isPrimitive = (t: TypeIR, name: string): boolean => t.kind === "primitive" && t.name === name;

/** How the text of an input becomes a value of type `t`, and where `String`
 *  does not do it, a value its text. */
function typing(t: TypeIR): { read: string; spell?: string; input: string; zero: string } {
  const name = t.kind === "primitive" ? t.name : undefined;
  const digits = ' inputMode="numeric"';
  switch (name) {
    case "int":
      return { read: routeParamRef("intParam"), input: ' type="number"', zero: "0" };
    case "long":
      return { read: routeParamRef("longParam"), input: digits, zero: "0n" };
    case "decimal":
      return {
        read: routeParamRef("decimalParam"),
        input: ' type="number" step="any"',
        zero: "0",
      };
    case "money":
      return {
        read: `(text) => (${routeParamRef("amountParam")}(text) === undefined ? undefined : new ${R.Decimal}(text))`,
        spell: "(value) => value.toFixed()",
        input: ' inputMode="decimal"',
        zero: `new ${R.Decimal}(0)`,
      };
    case "date":
      return { read: routeParamRef("dateParam"), input: ' type="date"', zero: '""' };
    default:
      return { read: "(text) => text", input: "", zero: '""' };
  }
}

function typedField(call: Call, ctx: WalkContext, head: ControlHead): string | undefined {
  const state = boundState(call, "bind");
  if (!state?.type) return undefined;
  ctx.usesState = true;
  const { optional, one } = heldValue(state.type);
  const { read, spell, input, zero } = typing(one);
  return renderPrimitive(ctx, "primitive-draft-field", {
    ...head,
    value: state.name,
    none: optional ? "null" : zero,
    read,
    spell,
    inputAttrs: input,
    onChange: change(state.name, ctx),
    testidAttr: testidAttr(call, ctx),
  });
}

function dateRange(call: Call, ctx: WalkContext, head: ControlHead): string | undefined {
  const from = boundState(call, "from");
  const before = boundState(call, "before");
  const last = before ?? boundState(call, "to");
  if (!from || !last) return undefined;
  ctx.usesState = true;
  return renderPrimitive(ctx, "primitive-date-range-field", {
    labelText: head.labelText,
    from: from.name,
    last: last.name,
    instants: before !== undefined,
    onFrom: change(from.name, ctx),
    onLast: change(last.name, ctx),
    fromLabel: localizedPageChromeValue(ctx, "rangeFrom"),
    toLabel: localizedPageChromeValue(ctx, "rangeTo"),
    testidAttr: testidAttr(call, ctx),
  });
}

/** The options of a select over values of type `one`, and the read they come
 *  from where there is one. */
function options(call: Call, one: TypeIR, ctx: WalkContext): { options: string; read?: string } {
  const written = controlArg(call, "options");
  if (written)
    return {
      options: `(${emitExpr(written, ctx)}).map((v) => ({ value: v, label: ${selectOptionLabelExpr(ctx, call, "v")} }))`,
    };
  if (isPrimitive(one, "bool")) {
    const word = (name: string) => localizedPageChromeValue(ctx, name);
    return {
      options: `[{ value: true, label: ${word("yes")} }, { value: false, label: ${word("no")} }]`,
    };
  }
  if (one.kind === "enum") {
    const values = ctx.model.homes
      .flatMap((h) => enumPool(h))
      .find((e) => e.name === one.name)?.values;
    return {
      options: `${JSON.stringify(values ?? [])}.map((v) => ({ value: v, label: ${enumBadgeValueExpr(ctx, one.name, "v")} }))`,
    };
  }
  if (one.kind !== "id") throw new Error("internal: a select without options to offer");
  const access = {
    kind: "aggregate" as const,
    aggregateName: one.targetName,
    operation: "all",
    args: [],
  };
  const read = bindAccess(access, ctx, () => "", { everyRow: true }).varName;
  return { options: `(${read}.data ?? []).map((o) => ({ value: o.id, label: o.display }))`, read };
}

function choice(call: Call, ctx: WalkContext, head: ControlHead): string | undefined {
  const state = boundState(call, "bind");
  if (!state?.type) return undefined;
  const { optional, one } = heldValue(state.type);
  // A record with nothing to show it by is named by its id, as in a form.
  if (one.kind === "id" && !controlArg(call, "options")) {
    if (!ctx.aggregatesByName.get(one.targetName)?.display) return idText(call, ctx, head);
  }
  ctx.usesState = true;
  const several = picksSeveral(call);
  const offer = options(call, one, ctx);
  const none = ctx.filterBar ? localizedPageChromeValue(ctx, "anyOption") : '"—"';
  return renderPrimitive(ctx, "primitive-choice-field", {
    ...head,
    several,
    value: state.name,
    options: offer.options,
    // Nothing chosen says so; a state that always holds a value has no such option.
    none: optional || several ? none : undefined,
    emptyList: several && optional,
    placeholder: localizedPageChromeValue(ctx, "selectPlaceholder"),
    onChange: change(state.name, ctx),
    failure: offer.read && pickerFailure(ctx, offer.read, `${state.name}-options`),
    testidAttr: testidAttr(call, ctx),
  });
}

function idText(call: Call, ctx: WalkContext, head: ControlHead): string | undefined {
  const state = boundState(call, "bind")!;
  ctx.usesState = true;
  const { optional } = heldValue(state.type!);
  return renderPrimitive(ctx, "primitive-draft-field", {
    ...head,
    value: state.name,
    none: optional ? "null" : '""',
    read: urlStateRef("guidText"),
    inputAttrs: "",
    onChange: change(state.name, ctx),
    testidAttr: testidAttr(call, ctx),
  });
}

function filterBar(call: Call, ctx: WalkContext, depth: number): string {
  const page = boundState(call, "page")?.name;
  const around = ctx.filterBar;
  ctx.filterBar = { page };
  const children = positionalChildren(call, ctx, depth + 1);
  ctx.filterBar = around;
  ctx.usesState = true;
  const states = filterStates(call).map((s) => {
    const start = ctx.stateNow?.starts.get(s.name);
    const init = start?.init
      ? emitExpr(start.init, ctx)
      : ctx.target.defaultInitFor(s.type ?? { kind: "primitive", name: "string" });
    return { name: s.name, init };
  });
  return renderPrimitive(ctx, "primitive-filter-bar", {
    label: localizedPageChromeValue(ctx, "filters"),
    clearLabel: localizedPageChromeText(ctx, "clearFilters"),
    states,
    onClear: `() => { ${[
      ...states.map((s) => `${reactStateSetter(s.name)}(${s.init});`),
      ...(page ? [`${reactStateSetter(page)}(1);`] : []),
    ].join(" ")} }`,
    childrenBlock: children.join(`\n${"  ".repeat(depth + 1)}`),
    indent: "  ".repeat(depth + 1),
    closeIndent: "  ".repeat(depth),
    testidAttr: testidAttr(call, ctx),
  });
}
