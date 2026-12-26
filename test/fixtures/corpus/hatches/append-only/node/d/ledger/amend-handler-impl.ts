// Hand-written body the corpus ships for the node behavioural leg: it loads an
// entry and saves it with a changed memo.  The aggregate is `appendOnly`, so
// the store refuses the UPDATE and the handler answers `Immutable` (409).
import type { AmendCtx, AmendRequest, AmendResult } from "./amend-handler-contract";

export async function amendImpl(request: AmendRequest, ctx: AmendCtx): Promise<AmendResult> {
  const { entries } = ctx.repositories;
  const entry = await entries.getById(request.entryId);
  // No operation changes an entry, so nothing makes what `save` takes: the cast is
  // what a body has to write to get this far.
  await entries.save(entry as never);
  return entry.id;
}
