// Holds D-STORES (docs/decisions/D-STORES.md).
// The node kit's store vocabulary (`kit/node/platform/store`).  What must NOT
// compile is stated with `@ts-expect-error`: `npm run test:typecheck` (project
// `kit/node/tsconfig.json`) fails when one of those lines starts to compile.
import { describe, expect, it } from "vitest";
import {
  anonymousScope,
  type Caller,
  type Db,
  type PrincipalScope,
  principalScope,
  reactionScope,
  type SystemScope,
  sqlOf,
  systemScope,
  type TenantScope,
  tenantScope,
} from "~/platform/store";

interface User {
  readonly id: string;
}
const ana: User = { id: "ana" };

// The three shapes of store: a reader for a caller, one tenant's rows, platform rows.
const readRows = (_db: Db, within: PrincipalScope<User>) => within.tenant;
const foldRow = (_db: Db, within: TenantScope) => within.tenant;
const relay = (_db: Db, within: SystemScope) => within.why;
const db: Db = { transaction: () => undefined };

describe("the opaque handle", () => {
  it("is what the store gets back, unchanged", () => {
    const real = { transaction: () => undefined, select: () => 1 };
    expect(sqlOf<typeof real>(real)).toBe(real);
  });

  it("takes either library's connection, and queries nothing", () => {
    // The shapes of drizzle's database (its transaction is one too) and of
    // MikroORM's EntityManager; the kit's tests install neither library.
    interface Drizzle {
      select(): unknown;
      transaction<T>(body: (tx: Drizzle) => Promise<T>): Promise<T>;
    }
    interface Mikro {
      find(): unknown;
      transactional<T>(body: (em: Mikro) => Promise<T>): Promise<T>;
    }
    const given = [(real: Drizzle): Db => real, (real: Mikro): Db => real];
    expect(given).toHaveLength(2);
    // @ts-expect-error the handle has no query method
    expect(() => db.select()).toThrow();
    // @ts-expect-error nor may a caller open a transaction on it
    const open = () => db.transaction(async () => undefined);
    expect(open).toBeTypeOf("function");
  });
});

describe("whose rows a store opens over", () => {
  it("each kind says who it is for", () => {
    expect(principalScope(ana, "acme")).toEqual({ kind: "principal", user: ana, tenant: "acme" });
    expect(reactionScope(ana, null, "Paid")).toEqual({
      kind: "reaction",
      user: ana,
      tenant: null,
      why: "Paid",
    });
    expect(anonymousScope()).toEqual({ kind: "anonymous" });
    expect(tenantScope("acme", "fold")).toEqual({ kind: "tenant", tenant: "acme", why: "fold" });
    expect(systemScope("relay")).toEqual({ kind: "system", why: "relay" });
    expect(readRows(db, principalScope(ana, "acme"))).toBe("acme");
  });

  it("a store refuses the kinds it does not name", () => {
    // @ts-expect-error a store of a caller's rows cannot be opened for the system
    readRows(db, systemScope("boot"));
    // @ts-expect-error nor for nobody
    readRows(db, anonymousScope());
    // @ts-expect-error a fold writes one tenant's row, not every tenant's
    foldRow(db, systemScope("fold"));
    // @ts-expect-error platform rows are not opened for a caller
    relay(db, principalScope(ana, "acme"));
    const user = null as User | null;
    // @ts-expect-error boot has no user to give
    expect(principalScope(user, null).kind).toBe("principal");
  });

  it("only the makers make one", () => {
    // @ts-expect-error an object of the right shape is not a scope
    const made: TenantScope = { kind: "tenant", tenant: "acme", why: "x" };
    // @ts-expect-error and a copy of a scope is not one either
    const moved: TenantScope = { ...tenantScope("acme", "x"), tenant: "globex" };
    // @ts-expect-error a request's caller cannot pass as a reaction
    const weaker: Caller<User> = { ...principalScope(ana, "acme"), kind: "reaction", why: "x" };
    expect([made.tenant, moved.tenant, weaker.kind]).toEqual(["acme", "globex", "reaction"]);
    const scope = tenantScope("acme", "x");
    expect(() => {
      // @ts-expect-error the tenant of a scope does not change
      scope.tenant = "globex";
    }).toThrow(TypeError);
  });
});
