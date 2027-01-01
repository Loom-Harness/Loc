// What a statement of a `work` runs as under `rowSecurity: on` (`kit/node/platform/work.ts`,
// `row-seat.ts`), on a database with the policies: the caller's tenant alone, the platform
// role for the system, and nothing of either left on the connection (D-ROW-SECURITY).
//
// There is one connection, so what one piece of work left on it the next would have.

import { createRequire } from "node:module";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Db, principalScope, sqlOf, systemScope, tenantScope } from "~/platform/store";
import { callAs, type Delivery, type Work, withWork } from "~/platform/work";
import { dependencySet, ensureModules, fastCacheDir } from "../../src/cli/fast/modules.js";

vi.mock("~/platform/obs/service", () => ({
  SERVICE_NAME: "test",
  ROWS_SECURED: true,
  ROW_CLAIMS: ["id"],
}));
const logged = vi.hoisted(() => [] as unknown[]);
vi.mock("~/platform/obs/log", () => ({
  baseLogger: { error: (line: unknown) => logged.push(line) },
}));

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const acme = principalScope({ id: "ann" }, A);
const globex = principalScope({ id: "bo" }, B);
const system = systemScope("a test");

interface PGlite {
  query(statement: string): Promise<{ rows: unknown[] }>;
  close(): Promise<void>;
}
/** What a store does with its handle. */
type Handle = { execute(statement: string): Promise<unknown[]> };

let pg: PGlite;
/** Every statement, in the order it reached the database. */
let sent: string[];

/** A handle as drizzle's: a transaction, and a savepoint inside one. */
function handle(depth = 0): Db {
  const execute = async (statement: string): Promise<unknown[]> => {
    sent.push(statement);
    return (await pg.query(statement)).rows;
  };
  const transaction = async (
    body: (tx: Db) => Promise<unknown>,
    options?: { isolationLevel?: string; accessMode?: string },
  ): Promise<unknown> => {
    const point = `s${depth}`;
    const level = options?.isolationLevel ? ` isolation level ${options.isolationLevel}` : "";
    await execute(
      depth === 0 ? `begin${level} ${options?.accessMode ?? ""}` : `savepoint ${point}`,
    );
    try {
      const answer = await body(handle(depth + 1));
      await execute(depth === 0 ? "commit" : `release ${point}`);
      return answer;
    } catch (error) {
      await execute(depth === 0 ? "rollback" : `rollback to ${point}`);
      throw error;
    }
  };
  return { transaction, execute } as unknown as Db;
}

const delivery: Delivery = {
  record: async (raised) => raised,
  deliver: async () => undefined,
  failed: (_, error) => {
    throw error;
  },
  unwritten: (_, error) => {
    throw error;
  },
};

const entry = <C, T>(caller: C, body: (work: Work<C>) => Promise<T>): Promise<T> =>
  withWork(handle(), caller, delivery, body);
const notes = (work: Work<unknown>): Promise<unknown[]> =>
  work.run(async (db) =>
    (await sqlOf<Handle>(db).execute("select note from app.rows order by note")).map(
      (row) => (row as { note: string }).note,
    ),
  );
const sql = (work: Work<unknown>, statement: string): Promise<unknown[]> =>
  work.run((db) => sqlOf<Handle>(db).execute(statement));
/** What the connection is left with. */
const left = async (): Promise<unknown> =>
  (
    await pg.query(
      "select current_user as role, current_setting('app.tenant', true) as tenant, current_setting('app.claim.id', true) as id",
    )
  ).rows[0];
const boom = new Error("boom");

beforeAll(async () => {
  const deps = { "@electric-sql/pglite": dependencySet(new Map(), [])["@electric-sql/pglite"]! };
  const modules = await ensureModules(deps, fastCacheDir(), () => undefined);
  const { PGlite } = createRequire(join(modules, "package.json"))("@electric-sql/pglite") as {
    PGlite: new () => PGlite;
  };
  pg = new PGlite();
  const own = "tenant_id = nullif(current_setting('app.tenant', true), '')::uuid";
  for (const statement of [
    "create role app login",
    "create role app_platform nologin",
    "grant app_platform to app with inherit false, set true",
    "create schema app",
    "create table app.rows (tenant_id uuid, note text unique)",
    "alter table app.rows enable row level security",
    `create policy row_security_tenant on app.rows to app using (${own}) with check (${own})`,
    "create policy row_security_platform on app.rows to app_platform using (true) with check (true)",
    // A row its holder sees from any tenant, as a membership is.
    "create table app.held (tenant_id uuid, holder text)",
    "alter table app.held enable row level security",
    `create policy row_security_tenant on app.held to app using (${own}) with check (${own})`,
    "create policy row_security_shared on app.held for select to app using (holder = nullif(current_setting('app.claim.id', true), ''))",
    "create policy row_security_platform on app.held to app_platform using (true) with check (true)",
    `insert into app.held values ('${A}', 'ann'), ('${B}', 'ann'), ('${B}', 'bo'), ('${B}', '')`,
    "grant select on app.held to app, app_platform",
    "grant usage on schema app to app, app_platform",
    "grant select, insert, update, delete, truncate on app.rows to app, app_platform",
    "set session authorization app",
  ])
    await pg.query(statement);
}, 120_000);
afterAll(() => pg.close());

beforeEach(async () => {
  await pg.query("truncate app.rows");
  sent = [];
  logged.length = 0;
  await callAs(handle(), system, (db) =>
    sqlOf<Handle>(db).execute(`insert into app.rows values ('${A}', 'a'), ('${B}', 'b')`),
  );
  sent = [];
});

describe("a statement runs as the caller of its work", () => {
  it("outside a transaction, in a short one of its own", async () => {
    expect(await entry(acme, notes)).toEqual(["a"]);
    expect(await entry(tenantScope(B, "a test"), notes)).toEqual(["b"]);
    expect(await entry(system, notes)).toEqual(["a", "b"]);
    expect(await entry(principalScope({ id: "cy" }, null), notes)).toEqual([]);
    expect(sent.filter((s) => s.startsWith("begin"))).toHaveLength(4);
  });

  it("in a request that only reads", async () => {
    const answer = await entry(acme, (outer) =>
      outer.request(async (work) => [await notes(work), await notes(work.as(system))], {
        reads: true,
      }),
    );
    expect(answer).toEqual([["a"], ["a", "b"]]);
  });

  it("in a transaction that several callers share, and sets it only when it changes", async () => {
    const answer = await entry(acme, (outer) =>
      outer.transaction(async (work) => {
        const own = [await notes(work), await notes(work)];
        const other = await work.as(globex).join(notes);
        return [...own, other, await notes(work)];
      }),
    );
    expect(answer).toEqual([["a"], ["a"], ["b"], ["a"]]);
    expect(sent.filter((s) => s.includes("set_config"))).toHaveLength(3);
  });

  it("when statements of two callers start at once", async () => {
    const answer = await entry(acme, (outer) =>
      outer.transaction((work) =>
        Promise.all([work, work.as(globex), work, work.as(system), work.as(globex)].map(notes)),
      ),
    );
    expect(answer).toEqual([["a"], ["b"], ["a"], ["a", "b"], ["b"]]);
  });

  it("for all the statements of one store call", async () => {
    const twice = (work: Work<unknown>): Promise<unknown[]> =>
      work.run(async (db) => {
        const read = () => sqlOf<Handle>(db).execute("select note from app.rows order by note");
        return [...(await read()), ...(await read())].map((row) => (row as { note: string }).note);
      });
    const answer = await entry(acme, (outer) =>
      outer.transaction((work) => Promise.all([twice(work), twice(work.as(globex))])),
    );
    expect(answer).toEqual([
      ["a", "a"],
      ["b", "b"],
    ]);
  });

  it("a read across tenants sees every row, and the next one its own again", async () => {
    const answer = await entry(acme, (outer) =>
      outer.transaction(async (work) => [await notes(work.across()), await notes(work)]),
    );
    expect(answer).toEqual([["a", "b"], ["a"]]);
  });

  it("with the claims the policies ask for, each caller its own", async () => {
    const held = async (work: Work<unknown>): Promise<number> =>
      (await sql(work, "select from app.held")).length;
    const answer = await entry(acme, (outer) =>
      outer.transaction(async (work) => [
        await held(work),
        // Of one tenant, and not one person.
        await held(work.as(principalScope({ id: "cy" }, A))),
        await held(work.as(principalScope({ id: null }, A))),
        await held(work.as(tenantScope(A, "a test"))),
        await held(work.as(principalScope({ id: "ann" }, null))),
        await held(work.as(system)),
        await held(work),
      ]),
    );
    expect(answer).toEqual([2, 1, 1, 1, 2, 4, 2]);
  });

  /** A store call that asks as `other` in its middle, as a save that checks a reference. */
  const asking = (work: Work<unknown>, other: Work<unknown>): Promise<unknown[]> =>
    work.run(async (db) => {
      const read = () => sqlOf<Handle>(db).execute("select note from app.rows order by note");
      const names = (rows: unknown[]) => rows.map((row) => (row as { note: string }).note).join("");
      return [names(await read()), (await notes(other)).join(""), names(await read())];
    });

  it("when a store call makes one for another caller, and goes on as its own", async () => {
    const answer = await entry(acme, (outer) =>
      outer.transaction((work) => asking(work, work.across())),
    );
    expect(answer).toEqual(["a", "ab", "a"]);
  });

  it("when several such calls start at once, among others", async () => {
    const answer = await entry(acme, (outer) =>
      outer.transaction((work) => {
        const other = work.as(globex);
        return Promise.all([
          asking(work, work.across()),
          asking(other, work),
          notes(work),
          asking(work, work),
          asking(work.as(system), other),
        ]);
      }),
    );
    expect(answer).toEqual([
      ["a", "ab", "a"],
      ["b", "a", "b"],
      ["a"],
      ["a", "a", "a"],
      ["ab", "b", "ab"],
    ]);
  });

  it("when a store call makes several at once, for its own caller and for others", async () => {
    const thrice = (work: Work<unknown>): Promise<string> =>
      work.run(async (db) => {
        const seen: string[] = [];
        for (let i = 0; i < 3; i++) {
          const rows = await sqlOf<Handle>(db).execute("select note from app.rows order by note");
          seen.push(rows.map((row) => (row as { note: string }).note).join(""));
        }
        return seen.join("/");
      });
    const answer = await entry(acme, (outer) =>
      outer.transaction((work) =>
        work.run(async (db) => {
          const inner = await Promise.all([
            thrice(work),
            thrice(work.across()),
            // Two deep, so a call that waits for its own holds nobody up.
            work.run(() => Promise.all([thrice(work.across()), thrice(work)])),
            thrice(work.as(globex)),
            work.run(() => thrice(work.as(globex))),
          ]);
          const own = await sqlOf<Handle>(db).execute("select note from app.rows");
          return [...inner, own.length];
        }),
      ),
    );
    const [acmes, all, globexes] = ["a/a/a", "ab/ab/ab", "b/b/b"];
    expect(answer).toEqual([acmes, all, [all, acmes], globexes, globexes, 1]);
  });

  it("when the call in the middle fails, and the error is its own", async () => {
    const run = entry(acme, (outer) =>
      outer.transaction((work) => work.run(() => sql(work.across(), "select 1 / 0"))),
    );
    await expect(run).rejects.toThrow(/zero/);
  });

  it("the database refuses a row of another tenant, and the log says so", async () => {
    await expect(
      entry(acme, (work) => sql(work, `insert into app.rows values ('${B}', 'x')`)),
    ).rejects.toThrow(/row-level security/);
    expect(logged).toEqual([expect.objectContaining({ event: "row_security_refused" })]);
  });
});

describe("the platform role is not left behind", () => {
  const clean = { role: "app", tenant: "", id: "" };
  /** On the same connection: what is left on it, and what a tenant's request then sees. */
  const nothingLeft = async (): Promise<void> => {
    expect(await left()).toEqual(clean);
    expect(await entry(acme, notes)).toEqual(["a"]);
    expect(await left()).toEqual(clean);
  };

  it("by a statement that fails", async () => {
    await expect(entry(system, (work) => sql(work, "select 1 / 0"))).rejects.toThrow(/zero/);
    await nothingLeft();
  });

  it("by a transaction that is rolled back", async () => {
    const run = entry(system, (outer) =>
      outer.transaction(async (work) => {
        await notes(work);
        throw boom;
      }),
    );
    await expect(run).rejects.toBe(boom);
    await nothingLeft();
  });

  it("by a savepoint that is released, or rolled back, inside a tenant's transaction", async () => {
    const answer = await entry(acme, (outer) =>
      outer.transaction(async (work) => {
        const seen = [await notes(work)];
        seen.push(await work.as(system).transaction(notes), await notes(work));
        const undone = work.as(system).transaction(async (inner) => {
          seen.push(await notes(inner));
          throw boom;
        });
        await expect(undone).rejects.toBe(boom);
        // The database is back at the tenant, for whoever asks next.
        return [...seen, await work.as(system).join(notes), await notes(work)];
      }),
    );
    expect(answer).toEqual([["a"], ["a", "b"], ["a"], ["a", "b"], ["a", "b"], ["a"]]);
    await nothingLeft();
  });

  it("by a tenant's savepoint that is rolled back inside platform work", async () => {
    const answer = await entry(system, (outer) =>
      outer.transaction(async (work) => {
        const all = await notes(work);
        const undone = work.as(acme).transaction(async (inner) => {
          await sql(inner, `insert into app.rows values ('${A}', 'a')`);
        });
        await expect(undone).rejects.toThrow(/duplicate/);
        return [all, await work.as(acme).join(notes), await notes(work)];
      }),
    );
    expect(answer).toEqual([["a", "b"], ["a"], ["a", "b"]]);
    await nothingLeft();
  });
});
