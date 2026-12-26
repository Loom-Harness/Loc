// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import type { XFirstCtx, XFirstRequest, XFirstResult } from "./x-first-handler-contract";

export async function xFirstImpl(request: XFirstRequest, ctx: XFirstCtx): Promise<XFirstResult> {
  const found = await named(request.n, ctx);
  return found[0] ?? null;
}

async function named(n: string, ctx: XFirstCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
