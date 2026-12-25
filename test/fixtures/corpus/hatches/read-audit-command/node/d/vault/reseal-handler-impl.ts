// Hand-written body the corpus ships for the node behavioural leg: it changes a box,
// and answers either the box or an error, which keeps nothing.
import type { ResealCtx, ResealRequest, ResealResult } from "./reseal-handler-contract";

export async function resealImpl(request: ResealRequest, ctx: ResealCtx): Promise<ResealResult> {
  const { boxes } = ctx.repositories;
  const box = await boxes.getById(request.box);
  box.relabel(request.label);
  await boxes.save(box);
  if (request.label === "sealed") return { type: "Sealed", why: "it is sealed" };
  return { type: "Box", value: box };
}
