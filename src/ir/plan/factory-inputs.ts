// What a factory call `Agg.create(…)` in a command body (a handler or a
// workflow) takes as arguments.
//
// A state-based aggregate's factory takes its create-input fields.  An
// event-sourced aggregate is born by its `create` action, so the call issues
// that command: the arguments are the action's parameters, and none of the
// aggregate's folded fields.  Both answers are decided here so a backend that
// renders the call asks one place which names it passes and which it must fill
// with an omission value, instead of re-deriving the split.

import { createInputFields } from "../enrich/wire-projection.js";
import type { AggregateIR, FieldIR, ParamIR } from "../types/loom-ir.js";

/** The create action's parameters when the factory call issues a creation
 *  command (an event-sourced aggregate), else `undefined`. */
export function createActionParams(agg: AggregateIR): readonly ParamIR[] | undefined {
  return agg.persistedAs === "eventLog" ? agg.creates[0]?.params : undefined;
}

/** The names a factory call takes, in the order the emitted factory declares
 *  them. */
export function factoryInputNames(agg: AggregateIR): string[] {
  const action = createActionParams(agg);
  return action ? action.map((p) => p.name) : createInputFields(agg).map((f) => f.name);
}

/** The create-input fields a call may leave out, each of which the emitted
 *  factory still needs an explicit omission value for.  A creation command
 *  has none: every parameter is supplied. */
export function factoryOmittableFields(agg: AggregateIR): readonly FieldIR[] {
  return createActionParams(agg) ? [] : createInputFields(agg);
}
