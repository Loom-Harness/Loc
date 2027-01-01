// The policies of `rowSecurity: on` (`kit/node/platform/row-policies.ts`), on a database:
// what the migrator leaves there, what the app's login and its platform role then see, and
// which logins the app refuses to start with.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  applyRowPolicies,
  preparePlatformRole,
  type Query,
  requireBoundLogin,
  rowPolicyGaps,
} from "../../kit/node/platform/row-policies.js";
import { dependencySet, ensureModules, fastCacheDir } from "../../src/cli/fast/modules.js";
import { generateSystemFiles } from "../_helpers/index.js";

interface Database {
  query(sql: string): Promise<{ rows: unknown[] }>;
  close(): Promise<void>;
}

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

const model = (clause: string, node = "node") =>
  `
language Domain {
  term Invoice { plural: Invoices }
  term Line { plural: Lines }
  term Chase { plural: Chases }
}
system Billder {
  user { id: string  org: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Billing {
    tenancy using Org
    context Accounts has handlers { aggregate Org { name: string } }
    context Invoicing has multitenancy, handlers {
      event Paid { invoice: Invoice id }
      aggregate Invoice has crud { number: string  contains lines: Line[]  entity Line { sku: string } }
      workflow Chase { invoice: Invoice id  create(e: Paid) by e.invoice { } }
    }
  }
  storage pg { type: postgres }
  resource accountState { for: Accounts, kind: state, use: pg }
  resource billingState { for: Invoicing, kind: state, use: pg ${clause} }
  deployable api {
    platform: ${node}  contexts: [Accounts, Invoicing]
    resources: [accountState, billingState]  serves: none  port: 3000
    auth: required  tenant: user.org
  }
}`;

const ON = ", rowSecurity: on";
const MIKRO = "node { persistence: mikroorm }";

interface Manifest {
  secured: { schema: string; table: string; using: string; check: string }[];
  open: { schema: string; table: string }[];
}

const manifestOf = (files: Map<string, string>): Manifest =>
  JSON.parse(files.get("api/migrations/row-security.json")!) as Manifest;

describe("row-security.json", () => {
  it("lists the tables that hold rows of a tenant, in the contexts that have it on", async () => {
    const { secured, open } = manifestOf(await generateSystemFiles(model(ON)));
    const own = `"tenant_id" = nullif(current_setting('loom.tenant', true), '')::uuid`;
    expect(secured.map((t) => [`${t.schema}.${t.table}`, t.using, t.check])).toEqual([
      ["api.__outbox", `"tenant_id" is null or ${own}`, "true"],
      ["invoicing.chases", `"tenant_id" is null or ${own}`, `"tenant_id" is null or ${own}`],
      ["invoicing.invoices", own, own],
      ["invoicing.lines", own, own],
    ]);
    expect(open).toEqual([]);
  });

  it("names the same tables to open when it is off", async () => {
    const { secured, open } = manifestOf(await generateSystemFiles(model(", rowSecurity: off")));
    expect(secured).toEqual([]);
    expect(open.map((t) => `${t.schema}.${t.table}`)).toEqual([
      "api.__inbox",
      "api.__outbox",
      "invoicing.chases",
      "invoicing.invoices",
      "invoicing.lines",
    ]);
  });

  it.each(["node", MIKRO])("is not there when the model says nothing (%s)", async (platform) => {
    const files = await generateSystemFiles(model("", platform));
    expect([...files.keys()].filter((f) => /row-(security|policies)/.test(f))).toEqual([]);
  });

  it("gives MikroORM a login of its own, which the app checks at the start", async () => {
    const files = await generateSystemFiles(model(ON, MIKRO));
    expect(files.get("api/platform/row-policies.ts")).toBe(
      readFileSync(
        new URL("../../kit/node/platform/row-policies.ts", import.meta.url),
        "utf8",
      ).replaceAll('"~/platform/', '"./'),
    );
    expect(files.get("docker-compose.yml")).toContain("postgres://api_runtime:api_runtime@db");
    expect(files.get("api/host/index.ts")).toContain("await requireBoundLogin(rowPolicyQuery(db)");
    expect(files.get("api/host/app.ts")).toContain("await rowPolicyGaps([rowPolicyQuery(db)]");
  });
});

describe("on a database", () => {
  let PGlite: new () => Database;
  let db: Database;
  let root: string;

  const query: Query = async (statement) => (await db.query(statement)).rows;
  /** Runs `body` signed in as `login`. */
  const as = async <T>(login: string, body: () => Promise<T>): Promise<T> => {
    await query(`set session authorization ${login}`);
    try {
      return await body();
    } finally {
      await query("rollback").catch(() => undefined);
      // PGlite signs nobody in, so `reset` has no user to go back to.
      await query("set session authorization postgres");
    }
  };
  const notes = async (): Promise<unknown[]> =>
    (await query("select note from app.rows order by note")).map(
      (r) => (r as { note: string }).note,
    );
  const security = (manifest: Partial<Manifest>): void =>
    writeFileSync(
      join(root, "row-security.json"),
      JSON.stringify({ secured: [], open: [], ...manifest }),
    );
  const own = `"tenant_id" = nullif(current_setting('loom.tenant', true), '')::uuid`;
  const rows = { schema: "app", table: "rows" };
  const migrated = async (login = "app_login"): Promise<void> => {
    await preparePlatformRole(query, login);
    for (const role of [login, `${login}_platform`]) {
      await query(`grant usage on schema app to ${role}`);
      await query(`grant select, insert, update, delete on all tables in schema app to ${role}`);
    }
    await applyRowPolicies(query, root, ["app"], login);
  };
  const policies = async (): Promise<unknown[]> =>
    (await query(
      "select oid::int as oid, polname as name from pg_policy order by polname",
    )) as unknown[];

  beforeAll(async () => {
    const deps = { "@electric-sql/pglite": dependencySet(new Map(), [])["@electric-sql/pglite"]! };
    const modules = await ensureModules(deps, fastCacheDir(), () => undefined);
    ({ PGlite } = createRequire(join(modules, "package.json"))("@electric-sql/pglite"));
    root = mkdtempSync(join(tmpdir(), "row-policies-"));
  }, 120_000);
  afterAll(async () => {
    await db?.close();
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db?.close();
    db = new PGlite();
    await query("create role app_login login");
    await query("create schema app");
    await query("create table app.rows (tenant_id uuid, note text)");
    await query(`insert into app.rows values ('${A}', 'a'), ('${B}', 'b')`);
    security({ secured: [{ ...rows, using: own, check: own }] });
  }, 60_000);

  it("the login sees the rows of the tenant that is set, and none without one", async () => {
    await migrated();
    await as("app_login", async () => {
      expect(await notes()).toEqual([]);
      await query("begin");
      await query(`select set_config('loom.tenant', '${A}', true)`);
      expect(await notes()).toEqual(["a"]);
      await expect(query(`insert into app.rows values ('${B}', 'x')`)).rejects.toThrow(
        /row-level security/,
      );
      await query("rollback");
      // The setting of an ended transaction is the empty text, no uuid and no tenant.
      expect(await query("select current_setting('loom.tenant', true) as t")).toEqual([{ t: "" }]);
      expect(await notes()).toEqual([]);
    });
  });

  it("the platform role sees every row, and the login only once it has taken it", async () => {
    await migrated();
    await as("app_login", async () => {
      await query("begin");
      await query("set local role app_login_platform");
      expect(await notes()).toEqual(["a", "b"]);
      await query("commit");
      expect(await notes()).toEqual([]);
    });
  });

  it("a second migrate changes nothing, and a changed rule replaces its policies", async () => {
    await migrated();
    const before = await policies();
    expect(before).toHaveLength(2);
    await migrated();
    expect(await policies()).toEqual(before);

    const mixed = `"tenant_id" is null or ${own}`;
    security({ secured: [{ ...rows, using: mixed, check: mixed }] });
    await migrated();
    expect(await policies()).toHaveLength(2);
    expect(await policies()).not.toEqual(before);
    await query("insert into app.rows values (null, 'nobody')");
    await as("app_login", async () => expect(await notes()).toEqual(["nobody"]));
  });

  it("off takes the app's policies away, and leaves somebody else's in force", async () => {
    await migrated();
    security({ open: [rows] });
    await migrated();
    expect(await policies()).toEqual([]);
    await as("app_login", async () => expect(await notes()).toEqual(["a", "b"]));

    security({ secured: [{ ...rows, using: own, check: own }] });
    await migrated();
    await query("create policy theirs on app.rows using (note = 'b')");
    security({ open: [rows] });
    await migrated();
    await as("app_login", async () => expect(await notes()).toEqual(["b"]));
  });

  it("names the tables that are not in line, and the policies of others", async () => {
    const gaps = () => as("app_login", () => rowPolicyGaps([query], root));
    await query("grant usage on schema app to app_login");
    expect(await gaps()).toEqual({ gaps: ["app.rows"], foreign: [] });
    await migrated();
    expect(await gaps()).toEqual({ gaps: [], foreign: [] });
    await query("create policy theirs on app.rows using (true)");
    expect(await gaps()).toEqual({ gaps: [], foreign: ["theirs on app.rows"] });
    await query("alter table app.rows disable row level security");
    expect((await gaps()).gaps).toEqual(["app.rows"]);
  });

  describe("refuses a login", () => {
    const start = () => as("app_login", () => requireBoundLogin(query, root));

    it("takes one that owns nothing and may take the platform role", async () => {
      await migrated();
      await expect(start()).resolves.toBeUndefined();
    });

    it.each([
      ["a superuser", "alter role app_login superuser", /is a superuser or has BYPASSRLS/],
      ["exempt by attribute", "alter role app_login bypassrls", /is a superuser or has BYPASSRLS/],
      ["the owner", "alter table app.rows owner to app_login", /owns tables/],
      [
        "a member of the owner",
        "create role boss; grant boss to app_login; alter table app.rows owner to boss",
        /owns tables/,
      ],
      [
        "with the platform role's rights inherited",
        "grant app_login_platform to app_login with inherit true",
        /without taking it/,
      ],
      [
        "that may not take the platform role",
        "revoke app_login_platform from app_login",
        /may not take the role "app_login_platform"/,
      ],
    ])("%s", async (_, change, said) => {
      await migrated();
      for (const statement of change.split("; ")) await query(statement);
      await expect(start()).rejects.toThrow(said);
    });
  });
});
