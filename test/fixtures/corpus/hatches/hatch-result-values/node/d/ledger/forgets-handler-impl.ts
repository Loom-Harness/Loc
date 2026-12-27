// Hand-written body the corpus ships for the node behavioural leg: it saves an
// account and then answers one that is not there, as a `!` lets a body do.
import { newAccount, type ReadOnlyAccount } from "./account.gates";
import type { ForgetsCtx, ForgetsRequest, ForgetsResult } from "./forgets-handler-contract";

export async function forgetsImpl(request: ForgetsRequest, ctx: ForgetsCtx): Promise<ForgetsResult> {
  await ctx.repositories.accounts.insert(await newAccount(ctx.work, { owner: request.owner }));
  const found: ReadOnlyAccount[] = [];
  return found[0]!;
}
