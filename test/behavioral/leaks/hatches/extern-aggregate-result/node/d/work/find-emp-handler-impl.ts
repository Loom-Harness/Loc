// The extern body a user would write: load the row and answer it.

import type { User } from "../platform/auth/user-types";
import type { Emp } from "./emp";
import type { EmpRepository } from "./emp.repository";
import type * as Ids from "./ids";
import type { OrgRepository } from "./org.repository";

/** What the hand-written body reaches: this context's repositories (inside the
 *  handler's unit of work), the caller. */
export interface FindEmpCtx {
  repositories: { orgs: OrgRepository; emps: EmpRepository };
  currentUser?: User;
}

export async function findEmpImpl(request: { emp: Ids.EmpId }, ctx: FindEmpCtx): Promise<Emp> {
  return ctx.repositories.emps.getById(request.emp);
}
