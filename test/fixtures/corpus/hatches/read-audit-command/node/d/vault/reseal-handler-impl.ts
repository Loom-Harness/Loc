// Hand-written body the corpus ships for the node behavioural leg: it changes a box,
// and answers either the box or an error, which keeps nothing.
import { relabelBox } from "./box.gates";
import type { ResealCtx, ResealRequest, ResealResult } from "./reseal-handler-contract";

export async function resealImpl(request: ResealRequest, ctx: ResealCtx): Promise<ResealResult> {
  const { boxes } = ctx.repositories;
  const changed = await relabelBox(ctx.work, await boxes.getById(request.box), request.label);
  await boxes.save(changed);
  if (request.label === "sealed") return { type: "Sealed", why: "it is sealed" };
  return { type: "Box", value: changed };
}
