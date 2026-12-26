// Whose rows MikroORM's row filters answer.  The filters are declared on the
// tables (`entities.ts`), where no caller is in sight, so a repository hands its
// caller to the manager that runs its query, and each filter asks that manager:
//
//   const em = managerFor(sqlOf<EntityManager>(db), work.caller);              // the repository
//   cond: (_args, _type, em) => ({ tenantId: userOf(em, ambient).tenantId })    // the filter
//
// A reader that has no `work` yet names no caller, and its filters compare with the
// ambient user.  A caller that is nobody stays nobody: it never becomes that user.

/** The parameter's name.  No filter has it: a capability's name has no space. */
const CALLER = "caller of a work";

interface Manager<Em> {
  fork(options: { keepTransactionContext: true }): Em;
  setFilterParams(name: string, args: Record<string, unknown>): void;
}

/** A manager of its own for one call to the database, in the transaction `em` is in.
 *  Its row filters answer the rows `caller` may see. */
export function managerFor<Em extends Manager<Em>>(em: Em, caller: object): Em {
  const own = em.fork({ keepTransactionContext: true });
  own.setFilterParams(CALLER, { user: "user" in caller ? caller.user : undefined });
  return own;
}

/** The user a filter compares with: the one of the caller `managerFor` handed over, or
 *  the `ambient` one where nobody did. */
export function userOf<User>(em: { getFilterParams(name: string): unknown }, ambient: () => User): User {
  const given = em.getFilterParams(CALLER) as { readonly user?: User } | undefined;
  if (given === undefined) return ambient();
  if (given.user == null) throw new Error("this table answers its rows to a signed-in user only");
  return given.user;
}
