// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import { Employee } from "./employee";
import type { User } from "../platform/auth/user-types";
import type { EmployeeRepository } from "./employee.repository";

/** What the hand-written body reaches: this context's repositories (inside the
 *  handler's unit of work), the caller. */
export interface XPagedCtx {
  repositories: { employees: EmployeeRepository };
  currentUser?: User;
}

export async function xPagedImpl(request: { n: string }, ctx: XPagedCtx): Promise<{ items: Employee[]; page: number; pageSize: number; total: number; totalPages: number }> {
  const items = await named(request.n, ctx);
  return { items, page: 1, pageSize: 20, total: items.length, totalPages: 1 };
}

async function named(n: string, ctx: XPagedCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
