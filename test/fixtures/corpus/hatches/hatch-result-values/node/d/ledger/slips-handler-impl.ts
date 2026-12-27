// Hand-written body the corpus ships for the node behavioural leg: it changes a loaded
// row through an `any`, which compiles, and hands it to the store.
import type { SlipsCtx, SlipsRequest, SlipsResult } from "./slips-handler-contract";

export async function slipsImpl(request: SlipsRequest, ctx: SlipsCtx): Promise<SlipsResult> {
  // biome-ignore lint/suspicious/noExplicitAny: the way around the types under test.
  const row: any = await ctx.repositories.accounts.getById(request.account);
  row._owner = request.owner;
  await ctx.repositories.accounts.save(row);
  return row.id;
}
