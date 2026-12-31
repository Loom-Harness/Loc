// The params of an aggregate's operation that change what its record stores.
//
// A form that shows no value for one hides what is stored, so it never sends a
// blank over it (`refusedBlanks`, `src/generator/_frontend/form-spec.ts`).  A
// merge-patch update keeps what its body leaves out, so the form leaves such a
// field out there.

import type { AggregateIR, OperationIR, PayloadIR } from "../types/loom-ir.js";
import { declaredResponseFor } from "../util/declared-response.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import { maskedPatchParams } from "../util/op-gates.js";
import { storedParams } from "../util/same-value-type.js";

export interface StoredParamFacts {
  /** The body params that change a stored field of the same name and type. */
  storedParams?: string[];
  /** Those a merge-patch update may leave out to keep what is stored: the
   *  optional ones, and the ones the aggregate's response does not carry. */
  keptParams?: string[];
}

export function storedParamFacts(
  agg: Pick<AggregateIR, "name" | "fields">,
  op: OperationIR,
  payloads: readonly PayloadIR[],
): StoredParamFacts {
  const stored = storedParams(agg.fields, op.params);
  if (stored.length === 0) return {};
  const answered = new Set(
    declaredResponseFor(payloads, agg as AggregateIR)?.fields.map((f) => f.name) ?? [],
  );
  const masked = maskedPatchParams(op);
  const kept = isMergePatchUpdate(op)
    ? op.params
        .filter((p) => stored.includes(p.name) && !masked.has(p.name))
        .filter((p) => p.type.kind === "optional" || !answered.has(p.name))
        .map((p) => p.name)
    : [];
  return { storedParams: stored, ...(kept.length > 0 ? { keptParams: kept } : {}) };
}
