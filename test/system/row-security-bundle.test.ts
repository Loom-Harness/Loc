// D-ROW-SECURITY.  `rowSecurity: on` for a server in another stack: the SQL of a skeleton bundle
// (`schema/row-security.sql`) makes the policies node's migrator makes, and the line its
// README gives is enough to work under them.  And `docs/tables.md`, which lists the tables.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyRowPolicies,
  preparePlatformRole,
  type Query,
} from "../../kit/node/platform/row-policies.js";
import { skeleton } from "../../src/api/index.js";
import { dependencySet, ensureModules, fastCacheDir } from "../../src/cli/fast/modules.js";
import { generateSystemFiles } from "../_helpers/index.js";

const model = (clause: string): string => `
system Shares {
  user { id: string  tenantId: Org id  team: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Directory has handlers { aggregate Org is optimisticallyConcurrent { name: string } }
    context Work has handlers, multitenancy {
      aggregate Doc is optimisticallyConcurrent has crud {
        title: string
        contains lines: Line[]
        entity Line { text: string }
      }
      aggregate Share is optimisticallyConcurrent has crud(updateOnly: true) {
        doc: Doc id  grantee: Directory.Org id  team: string  write: bool
        create(doc: Doc id, grantee: Directory.Org id, team: string, write: bool) requires exists Doc for write as d where d.id == doc {
          doc := doc  grantee := grantee  team := team  write := write
        }
      }
      policy {
        allow on Share as s where s.grantee == currentTenant
        allow on Doc as d where exists Share as s where s.doc == d.id and s.tenant == d.tenant and s.grantee == currentTenant and s.team == currentUser.team
        allow write on Doc as d where exists Share as s where s.doc == d.id and s.tenant == d.tenant and s.grantee == currentTenant and s.team == currentUser.team and s.write
      }
    }
  }
  api A has routes(of: Core) { }
  storage primary { type: postgres }
  resource ds { for: Directory, kind: state, use: primary }
  resource ws { for: Work, kind: state, use: primary${clause} }
  deployable api { platform: node  contexts: [Directory, Work]  resources: [ds, ws]  serves: A  port: 4000  auth: required  tenant: user.tenantId }
}
language Domain {
  term Org { plural: Orgs } term Doc { plural: Docs } term Share { plural: Shares } term Line { plural: Lines }
}`;

const ON = ", rowSecurity: on";
const OFF = ", rowSecurity: off";
const LOGIN = "api_runtime";
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

async function bundle(clause: string): Promise<(path: string) => string | undefined> {
  const { files, error } = await skeleton(model(clause));
  expect(error).toBeUndefined();
  return (path) => files.find((f) => f.path === path)?.content;
}

/** The statement the README opens a request's transaction with. */
const opening = (readme: string): string => /^SELECT set_config\(.*;$/m.exec(readme)![0];

describe("docs/tables.md", () => {
  const rows = async (clause: string): Promise<string[]> =>
    (await generateSystemFiles(model(clause)))
      .get("docs/tables.md")!
      .split("\n")
      .filter((l) => l.startsWith("| `"));

  it("lists every table with its class, and its policies where a context has them", async () => {
    expect(await rows(ON)).toEqual([
      "| `api.__idempotency_key` | _the app itself_ | mixed |  | on |",
      "| `directory.orgs` | Directory | none |  | — |",
      "| `work.docs` | Work | tenant |  | on, and opens shared rows |",
      "| `work.lines` | Work | tenant | `docs` | on, and opens shared rows |",
      "| `work.shares` | Work | tenant |  | on, and opens shared rows |",
    ]);
    expect(await rows("")).toEqual([
      "| `api.__idempotency_key` | _the app itself_ | mixed |  |",
      "| `directory.orgs` | Directory | none |  |",
      "| `work.docs` | Work | tenant |  |",
      "| `work.lines` | Work | tenant | `docs` |",
      "| `work.shares` | Work | tenant |  |",
    ]);
  });
});

describe("the skeleton's policies", () => {
  interface Database {
    query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
    exec(sql: string): Promise<unknown>;
    close(): Promise<void>;
  }
  let PGlite: new () => Database;
  let root: string;
  const open: Database[] = [];

  beforeAll(async () => {
    const deps = { "@electric-sql/pglite": dependencySet(new Map(), [])["@electric-sql/pglite"]! };
    const modules = await ensureModules(deps, fastCacheDir(), () => undefined);
    ({ PGlite } = createRequire(join(modules, "package.json"))("@electric-sql/pglite"));
    root = mkdtempSync(join(tmpdir(), "row-bundle-"));
  }, 120_000);
  afterAll(async () => {
    for (const db of open) await db.close();
    rmSync(root, { recursive: true, force: true });
  });

  /** A database with the bundle's chains applied and the app's login. */
  const migrated = async (get: (path: string) => string | undefined): Promise<Database> => {
    const db = new PGlite();
    open.push(db);
    const { chains } = JSON.parse(get("schema/manifest.json")!) as {
      chains: { files: { file: string }[] }[];
    };
    for (const { file } of chains.flatMap((c) => c.files)) await db.exec(get(`schema/${file}`)!);
    await db.exec(`create role ${LOGIN} login`);
    return db;
  };
  const policies = async (db: Database): Promise<unknown[]> =>
    (
      await db.query(
        `select p.schemaname, p.tablename, p.policyname, p.roles::text, p.cmd, p.qual, p.with_check, c.relrowsecurity
           from pg_policies p join pg_class c on c.oid = format('%I.%I', p.schemaname, p.tablename)::regclass
          order by 1, 2, 3`,
      )
    ).rows;

  it("are the ones node's migrator makes, and a second run changes nothing", async () => {
    const get = await bundle(ON);
    const theirs = await migrated(get);
    const query: Query = async (statement) => (await theirs.query(statement)).rows;
    const files = await generateSystemFiles(model(ON));
    writeFileSync(join(root, "row-security.json"), files.get("api/migrations/row-security.json")!);
    await preparePlatformRole(query, LOGIN);
    await applyRowPolicies(query, root, ["api", "directory", "work"], LOGIN);

    const ours = await migrated(get);
    for (let run = 0; run < 2; run++) {
      await ours.exec(get("schema/row-security.sql")!);
      expect(await policies(ours)).toEqual(await policies(theirs));
    }
    expect((await policies(ours)).length).toBe(13);
  }, 60_000);

  it("hold a server that opens its transaction as the README says", async () => {
    const get = await bundle(ON);
    const db = await migrated(get);
    await db.exec(get("schema/row-security.sql")!);
    await db.exec(`grant usage on schema work to ${LOGIN};
      grant select on all tables in schema work to ${LOGIN};
      insert into directory.orgs (id, name) values ('${A}', 'a'), ('${B}', 'b');
      insert into work.docs (id, title, tenant_id) values ('${A}', 'of a', '${A}'), ('${B}', 'of b', '${B}');
      insert into work.shares (id, doc_id, grantee_id, team, write, tenant_id) values ('${B}', '${B}', '${A}', 'red', false, '${B}');`);
    const readme = get("README.md")!;
    expect(opening(readme)).toBe(
      "SELECT set_config('app.tenant', $1, true), set_config('app.claim.team', $2, true);",
    );
    const titles = async (tenant: string, team: string): Promise<unknown[]> => {
      await db.exec(`set session authorization ${LOGIN}; begin`);
      await db.query(opening(readme), [tenant, team]);
      const { rows } = await db.query("select title from work.docs order by title");
      await db.exec("rollback; set session authorization postgres");
      return rows.map((r) => (r as { title: string }).title);
    };
    expect(await titles(A, "blue")).toEqual(["of a"]);
    expect(await titles(A, "red")).toEqual(["of a", "of b"]);
    expect(await titles(B, "red")).toEqual(["of b"]);
    expect(await titles("", "")).toEqual([]);

    // Platform work, as the README says too.
    await db.exec(`set session authorization ${LOGIN}; begin`);
    await db.exec(/SET LOCAL ROLE "\w+"/.exec(readme)![0]);
    expect((await db.query("select from work.docs")).rows).toHaveLength(2);
    await db.exec("rollback; set session authorization postgres");

    // Turned off, the script takes them away, and leaves somebody else's in force.
    await db.exec("create policy theirs on work.shares using (true)");
    const off = await bundle(OFF);
    await db.exec(off("schema/row-security.sql")!);
    expect(off("README.md")).toContain("The model turned it off");
    expect((await policies(db)).map((p) => (p as { policyname: string }).policyname)).toEqual([
      "theirs",
    ]);
    const secured = await db.query("select relname from pg_class where relrowsecurity");
    expect(secured.rows).toEqual([{ relname: "shares" }]);
  }, 60_000);

  it("are not there when the model says nothing", async () => {
    const get = await bundle("");
    expect(get("schema/row-security.sql")).toBeUndefined();
    expect(get("README.md")).not.toContain("Row-level security");
  });
});
