// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import type { User } from "../platform/auth/user-types";
import type { EmployeeRepository } from "./employee.repository";

/** What the hand-written body reaches: this context's repositories (inside the
 *  handler's unit of work), the caller. */
export interface XEitherCtx {
  repositories: { employees: EmployeeRepository };
  currentUser?: User;
}

export async function xEitherImpl(request: { n: string }, ctx: XEitherCtx): Promise<({ type: "Employee"; id: string; name: string; salary: number; rowVersion: number } | { type: "Gone"; why: string })> {
  const [e] = await named(request.n, ctx);
  if (!e) return { type: "Gone", why: request.n };
  return { type: "Employee", id: e.id, name: e.name, salary: e.salary, rowVersion: 1 };
}

async function named(n: string, ctx: XEitherCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
