// What a store is opened with: the database as an opaque handle, and whose rows
// it may touch.  A store is the only module that reads or writes its rows.
//
//   openTotals(db, caller).all()                                     // a read
//   foldIntoTotals(db, tenantScope(org, "fold Paid into Totals"), …)  // one tenant's row
//   openOutbox(db, systemScope("outbox relay"))                      // a platform table
//
// Each store names the kind of scope it takes, so one opened at boot, where
// there is no caller, does not compile.  Every access without a caller gives its
// reason as a string: a search for `tenantScope(` and `systemScope(` lists them.
//
// A scope names one tenant, never one per tenancy: a deployable serves a single
// tenancy, so a caller works in one org at a time.

/** The database as code outside a store holds it.  A connection and a
 *  transaction, drizzle's or MikroORM's, are both one; it has no query method. */
export type Db = { readonly transaction: unknown } | { readonly transactional: unknown };

/** The queryable handle behind a `Db`.  Only a store module may import it. */
export function sqlOf<Handle>(db: Db): Handle {
  return db as unknown as Handle;
}

// The mark is a PRIVATE class member, not a symbol key: object spread keeps a
// symbol key, so `{ ...scope, tenant: other }` would still pass as a scope.
declare class Minted {
  private readonly minted: true;
}

/** The signed-in caller of a request, working in `tenant`: the tenant in use,
 *  which is not always the one the caller's token names.  Null without tenancy. */
export type PrincipalScope<User> = {
  readonly kind: "principal";
  readonly user: User;
  readonly tenant: string | null;
  /** The tenant this caller entered `tenant` from (`with currentTenant = …`). */
  readonly enteredFrom?: string | null;
  /** The tenant the entry began in, before any block; absent outside one. */
  readonly beganIn?: string | null;
} & Minted;

/** A body an event or a timer started: it runs as the system user of the
 *  event's tenant.  A command such a body sends runs as a `principal`, because
 *  its handler's own gates apply. */
export type ReactionScope<User> = {
  readonly kind: "reaction";
  readonly user: User;
  readonly tenant: string | null;
  readonly why: string;
  readonly enteredFrom?: string | null;
  readonly beganIn?: string | null;
} & Minted;

/** A request with no signed-in user.  No store of tenant-owned rows takes it. */
export type AnonymousScope = { readonly kind: "anonymous" } & Minted;

/** One tenant's rows, for code that runs as nobody. */
export type TenantScope = {
  readonly kind: "tenant";
  readonly tenant: string;
  readonly why: string;
} & Minted;

/** Platform rows, which belong to no tenant. */
export type SystemScope = { readonly kind: "system"; readonly why: string } & Minted;

/** Whoever a body runs for.  The entry point makes it and hands it to the body. */
export type Caller<User> = PrincipalScope<User> | ReactionScope<User> | AnonymousScope;

const settled = new WeakSet<object>();

const dateSetters = Object.getOwnPropertyNames(Date.prototype).filter((n) => n.startsWith("set"));

/** `date` as a value that is read only.  Freezing alone leaves its setters working, since
 *  a date's time is not a property. */
function readOnlyDate(date: Date): Date {
  for (const name of Object.isExtensible(date) ? dateSetters : []) {
    Object.defineProperty(date, name, {
      value: () => {
        throw new TypeError(`${name}: this date is read only; change a copy, new Date(date)`);
      },
    });
  }
  return Object.freeze(date);
}

/** `value` as nobody can change it any more, the objects, lists and dates in it included.
 *  A caller is who the entry said, for as long as its work lasts.  An instance of another
 *  class (a `Decimal`) is left as it is. */
function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null || settled.has(value)) return value;
  if (value instanceof Date) {
    settled.add(readOnlyDate(value));
    return value;
  }
  const made: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && made !== Object.prototype && made !== null) return value;
  settled.add(value);
  Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

export function principalScope<User extends object>(
  user: User,
  tenant: string | null,
  enteredFrom?: string | null,
  beganIn?: string | null,
): PrincipalScope<User> {
  return Object.freeze({ kind: "principal", user: frozen(user), tenant, enteredFrom, beganIn }) as PrincipalScope<User>;
}

export function reactionScope<User extends object>(
  user: User,
  tenant: string | null,
  why: string,
  enteredFrom?: string | null,
  beganIn?: string | null,
): ReactionScope<User> {
  return Object.freeze({ kind: "reaction", user: frozen(user), tenant, why, enteredFrom, beganIn }) as ReactionScope<User>;
}

export function anonymousScope(): AnonymousScope {
  return Object.freeze({ kind: "anonymous" }) as AnonymousScope;
}

export function tenantScope(tenant: string, why: string): TenantScope {
  return Object.freeze({ kind: "tenant", tenant, why }) as TenantScope;
}

export function systemScope(why: string): SystemScope {
  return Object.freeze({ kind: "system", why }) as SystemScope;
}
