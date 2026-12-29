// A create parameter that is input only: the canonical create of a state-based
// aggregate takes it on its request, and its body or its `requires` reads it,
// but it names no field, so it is never stored by itself.  The registry's
// `owner` is one: the founder's e-mail rides the create request into
// `<Registry>Founded` and nowhere else.
//
// A parameter naming no field that nothing reads is refused
// (`loom.create-param-not-a-field`).  Every target that renders a create reads
// this one fact for the parameters its request record and factory add beyond
// the create-input fields.

import type { ParamIR } from "../types/loom-ir.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import type { CreateBodyHost } from "../util/op-gates.js";
import { createReadParams } from "./create-body.js";

/** The canonical create's input-only parameters, in declaration order. */
export function inputOnlyCreateParams(agg: CreateBodyHost): ParamIR[] {
  if (agg.persistedAs === "eventLog") return [];
  const read = createReadParams(agg);
  const fields = new Set(agg.fields.map((f) => f.name));
  return (canonicalCreate(agg)?.params ?? []).filter(
    (p) => read.has(p.name) && !fields.has(p.name),
  );
}
