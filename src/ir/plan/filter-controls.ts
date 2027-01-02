// The controls that change a page's state outside a form, and the `FilterBar`
// that holds them.
//
//   FilterBar { page: pageNum,
//     Field { "Search", bind: q },
//     SelectField { "Status", bind: status, multiple: true },
//     DateRangeField { "Due", from: dueFrom, before: dueBefore } }
//
// Which state a control changes, what a select offers and whether it may hold
// nothing follow from the bindings.  The checks and the page both ask here.

import type { ExprIR, TypeIR } from "../types/loom-ir.js";
import { walkExprDeep } from "../util/walk.js";

type Call = ExprIR & { kind: "call" };
type StateRef = ExprIR & { kind: "ref" };

/** The arguments a control binds a state field with, by primitive. */
const BINDINGS: Readonly<Record<string, readonly string[]>> = {
  Field: ["bind"],
  NumberField: ["bind"],
  SelectField: ["bind"],
  Toggle: ["bind"],
  DateField: ["bind"],
  DateRangeField: ["from", "to", "before"],
};

/** The inputs that stand in a form and not in a `FilterBar`. */
export const FORM_ONLY_INPUTS: ReadonlySet<string> = new Set([
  "FileUpload",
  "MultilineField",
  "PasswordField",
]);

/** The argument `name` of `call`. */
export const controlArg = (call: Call, name: string): ExprIR | undefined =>
  call.args[(call.argNames ?? []).indexOf(name)];

/** The state field `name:` of `call` names. */
export function boundState(call: Call, name: string): StateRef | undefined {
  const arg = controlArg(call, name);
  return arg?.kind === "ref" ? arg : undefined;
}

/** The state fields the controls inside `bar` change, each once. */
export function filterStates(bar: Call): StateRef[] {
  const states = new Map<string, StateRef>();
  for (const child of bar.args)
    walkExprDeep(child, (e) => {
      if (e.kind !== "call") return;
      for (const name of BINDINGS[e.name] ?? []) {
        const state = boundState(e, name);
        if (state) states.set(state.name, state);
      }
    });
  return [...states.values()];
}

export interface HeldValue {
  /** The state may hold no value. */
  readonly optional: boolean;
  readonly list: boolean;
  /** The type of one value. */
  readonly one: TypeIR;
}

/** What a state field of type `t` holds. */
export function heldValue(t: TypeIR): HeldValue {
  const optional = t.kind === "optional";
  const held = optional ? t.inner : t;
  return held.kind === "array"
    ? { optional, list: true, one: held.element }
    : { optional, list: false, one: held };
}

/** Whether a select over values of type `t` knows its options by itself. */
export const offersOwnOptions = (t: TypeIR): boolean =>
  t.kind === "enum" || t.kind === "id" || (t.kind === "primitive" && t.name === "bool");

/** Whether a `SelectField` picks one of the written options and always holds
 *  one: the select every frontend has. */
export function isPlainSelect(call: Call): boolean {
  const type = boundState(call, "bind")?.type;
  if (type && heldValue(type).optional) return false;
  return controlArg(call, "options") !== undefined && !picksSeveral(call);
}

/** Whether a `SelectField` picks several values. */
export function picksSeveral(call: Call): boolean {
  const arg = controlArg(call, "multiple");
  return arg?.kind === "literal" && arg.lit === "bool" && arg.value === "true";
}

/** The pack templates the controls of `body` render with, each with the name of
 *  one that does. */
export function controlTemplates(body: ExprIR): [primitive: string, template: string][] {
  const out: [string, string][] = [];
  const visit = (e: ExprIR, inBar: boolean): void => {
    walkExprDeep(e, (c) => {
      if (c.kind !== "call") return;
      if (c.name === "FilterBar") {
        out.push([c.name, "primitive-filter-bar"]);
        if (!inBar) for (const arg of c.args) visit(arg, true);
      } else if (c.name === "DateField" || (inBar && TYPED.has(c.name)))
        out.push([c.name, "primitive-draft-field"]);
      else if (c.name === "DateRangeField") out.push([c.name, "primitive-date-range-field"]);
      else if (c.name === "SelectField" && (inBar || !isPlainSelect(c)))
        out.push([c.name, "primitive-choice-field"]);
    });
  };
  visit(body, false);
  return out;
}

const TYPED: ReadonlySet<string> = new Set(["Field", "NumberField"]);
