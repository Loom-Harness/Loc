// The extern body a user would write: load the row and answer it.

import type { FindEmpCtx, FindEmpRequest, FindEmpResult } from "./find-emp-handler-contract";

export async function findEmpImpl(
  request: FindEmpRequest,
  ctx: FindEmpCtx,
): Promise<FindEmpResult> {
  return ctx.repositories.emps.getById(request.emp);
}
