// Hand-written body the corpus ships for the node behavioural leg: it returns
// domain objects, as a user's implementation would; the generated wrapper owns
// their wire projection and the field masks.
import { AggregateNotFoundError } from "../kernel/errors";
import { Employee } from "./employee";
import type { User } from "../platform/auth/user-types";
import type { EmployeeRepository } from "./employee.repository";
import type * as Events from "./events";

/** What the hand-written body reaches: this context's repositories (inside the
 *  handler's unit of work), `emit` for its events, the caller. */
export interface XTakeCtx {
  repositories: { employees: EmployeeRepository };
  emit(event: Events.DomainEvent): void;
  currentUser?: User;
}

export async function xTakeImpl(request: { n: string }, ctx: XTakeCtx): Promise<Employee> {
  const [found] = await named(request.n, ctx);
  if (!found) throw new AggregateNotFoundError(`no employee is named ${request.n}`);
  return found;
}

async function named(n: string, ctx: XTakeCtx) {
  const all = await ctx.repositories.employees.all(1, 100, "id", "asc");
  return all.items.filter((e) => e.name === n);
}
