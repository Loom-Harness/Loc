// The `getById` forms of a repository: the plain load, and one per widened load the
// bodies make (`let o = Order.get(id) ignoring softDeletable`).  Each asks the write
// rules and answers not-found as the plain one does; only the read behind it differs.

import type { BypassRead } from "../../ir/enrich/bypass-read-finds.js";
import { widenedLoads } from "../../ir/enrich/widened-loads.js";
import type { BoundedContextIR, EnrichedAggregateIR } from "../../ir/types/loom-ir.js";
import { bypassLoadMethodName, bypassReadMethodName } from "../../util/repository-contract.js";

export interface GetByIdForm {
  /** The method's own name. */
  readonly get: string;
  /** The optional read it goes through. */
  readonly find: string;
  /** The filters a widened load passes by. */
  readonly ignoring?: BypassRead["read"];
}

/** `method` of every form of `agg`, a blank line between them. */
export function getByIdForms(
  agg: EnrichedAggregateIR,
  ctx: BoundedContextIR,
  method: (form: GetByIdForm) => readonly string[],
): string[] {
  const forms = new Map<string, GetByIdForm>([["getById", { get: "getById", find: "findById" }]]);
  for (const { repoName, read } of widenedLoads(ctx)) {
    const repo = ctx.repositories.find((r) => r.name === repoName);
    if (repo?.aggregateName !== agg.name) continue;
    const get = bypassLoadMethodName(read);
    forms.set(get, { get, find: bypassReadMethodName(read.source, read), ignoring: read });
  }
  return [...forms.values()].flatMap((f, i) => [...(i > 0 ? [""] : []), ...method(f)]);
}
