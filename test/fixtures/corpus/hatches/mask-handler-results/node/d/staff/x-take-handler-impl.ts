// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import { AggregateNotFoundError } from "../kernel/errors";
import type { XTakeCtx, XTakeRequest, XTakeResult } from "./x-take-handler-contract";

export async function xTakeImpl(request: XTakeRequest, ctx: XTakeCtx): Promise<XTakeResult> {
  const [found] = await named(request.n, ctx);
  if (!found) throw new AggregateNotFoundError(`no employee is named ${request.n}`);
  return found;
}

async function named(n: string, ctx: XTakeCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
