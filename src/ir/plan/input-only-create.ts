// A create parameter that is input only: the canonical create of a state-based
// aggregate takes it on its request and its body reads it, but it names no
// field, so it is never stored.  The registry's `owner` is one: the founder's
// e-mail rides the create request into `<Registry>Founded` and nowhere else.
//
// A parameter naming no field that the body does not read has nowhere to land
// (`loom.create-param-not-a-field`).  Every target that renders a create reads
// this one fact for the parameters its request record and factory add beyond
// the create-input fields.

import type { AggregateIR, ParamIR } from "../types/loom-ir.js";
import { createBodyParams } from "../util/op-gates.js";

/** The canonical create's input-only parameters, in declaration order. */
export function inputOnlyCreateParams(agg: {
  readonly fields: AggregateIR["fields"];
  readonly creates?: AggregateIR["creates"];
  readonly persistedAs?: string;
}): ParamIR[] {
  const fields = new Set(agg.fields.map((f) => f.name));
  return createBodyParams(agg).filter((p) => !fields.has(p.name));
}
