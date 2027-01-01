// Hand-written body the corpus ships for the node behavioural leg: it hands
// `slots` on as it came, so a request that leaves it out gets the aggregate's
// default and one that sends null stores null.
import type {
  HandShelfNowCtx,
  HandShelfNowRequest,
  HandShelfNowResult,
} from "./hand-shelf-now-handler-contract";
import { newShelf } from "./shelf.gates";

export async function handShelfNowImpl(request: HandShelfNowRequest, ctx: HandShelfNowCtx): Promise<HandShelfNowResult> {
  const shelf = await newShelf(ctx.work, { label: request.label, slots: request.slots });
  return (await ctx.repositories.shelves.insert(shelf)).id;
}
