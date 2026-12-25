// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import type { XListCtx, XListRequest, XListResult } from "./x-list-handler-contract";

export async function xListImpl(request: XListRequest, ctx: XListCtx): Promise<XListResult> {
  return await named(request.n, ctx);
}

async function named(n: string, ctx: XListCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
