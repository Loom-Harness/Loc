// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import type { XEitherCtx, XEitherRequest, XEitherResult } from "./x-either-handler-contract";

export async function xEitherImpl(request: XEitherRequest, ctx: XEitherCtx): Promise<XEitherResult> {
  const [e] = await named(request.n, ctx);
  if (!e) return { type: "Gone", why: request.n };
  return { type: "Employee", value: e };
}

async function named(n: string, ctx: XEitherCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
