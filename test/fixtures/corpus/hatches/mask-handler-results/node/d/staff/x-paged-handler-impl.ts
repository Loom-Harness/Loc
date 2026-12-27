// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import type { XPagedCtx, XPagedRequest, XPagedResult } from "./x-paged-handler-contract";

export async function xPagedImpl(request: XPagedRequest, ctx: XPagedCtx): Promise<XPagedResult> {
  const items = await named(request.n, ctx);
  return { items, page: 1, pageSize: 20, total: items.length, totalPages: 1 };
}

async function named(n: string, ctx: XPagedCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
