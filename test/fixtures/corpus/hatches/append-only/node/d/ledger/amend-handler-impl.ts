// Hand-written body the corpus ships for the node behavioural leg: it loads an
// entry and saves it with a changed memo.  The aggregate is `appendOnly`, so
// the store refuses the UPDATE and the handler answers `Immutable` (409).
import type * as Ids from "./ids";
import type { EntryRepository } from "./entry.repository";
import type * as Events from "./events";
import { Entry } from "./entry";

export interface AmendCtx {
  repositories: { entries: EntryRepository };
  emit(event: Events.DomainEvent): void;
}

export async function amendImpl(request: { entryId: Ids.EntryId; memo: string }, ctx: AmendCtx): Promise<Ids.EntryId> {
  const entry = await ctx.repositories.entries.getById(request.entryId);
  await ctx.repositories.entries.save(
    Entry._rehydrate({ id: entry.id, memo: request.memo, amount: entry.amount, rowVersion: entry.rowVersion }),
  );
  return entry.id;
}
