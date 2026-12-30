// Hand-written body the corpus ships for the node behavioural leg: it stores the reference
// its request carries, and the save checks it.
import { newDeal } from "./deal.gates";
import type { HandDealCtx, HandDealRequest, HandDealResult } from "./hand-deal-handler-contract";

export async function handDealImpl(request: HandDealRequest, ctx: HandDealCtx): Promise<HandDealResult> {
  const deal = await newDeal(ctx.work, { party: request.party, employer: null });
  await ctx.repositories.deals.insert(deal);
  return deal.id;
}
