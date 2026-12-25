// Hand-written body the corpus ships for the node behavioural leg: it saves an
// account and then answers one that is not there, as a `!` lets a body do.
import { Account } from "./account";
import type { ForgetsCtx, ForgetsRequest, ForgetsResult } from "./forgets-handler-contract";

export async function forgetsImpl(request: ForgetsRequest, ctx: ForgetsCtx): Promise<ForgetsResult> {
  await ctx.repositories.accounts.save(Account.create({ owner: request.owner }));
  const found: Account[] = [];
  return found[0]!;
}
