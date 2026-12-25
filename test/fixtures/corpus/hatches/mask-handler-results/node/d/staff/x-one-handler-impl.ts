// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import { AggregateNotFoundError } from "../kernel/errors";
import { Employee } from "./employee";
import type { User } from "../platform/auth/user-types";
import type { EmployeeRepository } from "./employee.repository";

/** What the hand-written body reaches: this context's repositories (inside the
 *  handler's unit of work), the caller. */
export interface XOneCtx {
  repositories: { employees: EmployeeRepository };
  currentUser?: User;
}

export async function xOneImpl(request: { n: string }, ctx: XOneCtx): Promise<Employee> {
  const [found] = await named(request.n, ctx);
  if (!found) throw new AggregateNotFoundError(`no employee is named ${request.n}`);
  return found;
}

async function named(n: string, ctx: XOneCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
