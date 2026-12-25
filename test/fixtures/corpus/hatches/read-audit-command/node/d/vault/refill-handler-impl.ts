// Hand-written body the corpus ships for the node behavioural leg: it changes a box
// and answers it.  The generated wrapper records the read.
import type { RefillCtx, RefillRequest, RefillResult } from "./refill-handler-contract";

export async function refillImpl(request: RefillRequest, ctx: RefillCtx): Promise<RefillResult> {
  const { boxes } = ctx.repositories;
  const box = await boxes.getById(request.box);
  box.relabel(request.label);
  await boxes.save(box);
  return box;
}
