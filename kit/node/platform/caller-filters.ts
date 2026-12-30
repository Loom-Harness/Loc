// Whose rows MikroORM's row filters answer.  The filters are declared on the
// tables (`entities.ts`), where no caller is in sight, so a repository hands its
// caller to the manager that runs its query, and each filter asks that manager:
//
//   const em = managerFor(sqlOf<EntityManager>(db), work.caller);              // the repository
//   cond: (_args, _type, em) => ({ tenantId: userOf<User>(em).tenantId })    // the filter
//
// A reader that names no caller is refused by a filter that asks for one, and so is a
// caller that is nobody.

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

/** The user a filter compares with: the one of the caller `managerFor` handed over. */
export function userOf<User>(em: { getFilterParams(name: string): unknown }): User {
  const given = em.getFilterParams(CALLER) as { readonly user?: User } | undefined;
  if (given === undefined) throw new Error("this read names no caller: open it with managerFor");
  if (given.user == null) throw new Error("this table answers its rows to a signed-in user only");
  return given.user;
}
