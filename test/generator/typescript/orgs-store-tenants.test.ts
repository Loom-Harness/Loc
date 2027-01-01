// `everyTenant(work)` over `openOrgs(…).openTenants()`, run as emitted: the ids a job for every tenant
// loops over.  The database is a stand-in that answers the emitted SQL over a
// list; the fixture `per-tenant-job` runs the real one.

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import { closableRegistry } from "../../../src/ir/plan/closed-org.js";
import { withColumnNaming } from "../../../src/ir/util/column-name.js";
import {
  renderEveryTenant,
  renderOrgsStore,
} from "../../../src/platform/hono/shared/orgs-store-builder.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";

const model = (closable: boolean): string => `system S {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    tenancy using Org
    context C has handlers {
      aggregate Org ${closable ? "is softDeletable " : ""}has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [s] serves: A port: 3000 auth: required tenant: user.tenantId }
}`;

interface Row {
  id: string;
  closed?: boolean;
}

async function store(closable: boolean, usingMikro: boolean, rows: Row[]) {
  const sys = theSystem(await buildLoomModel(model(closable)));
  const source = spellMarkers(
    withColumnNaming("reference-id", () =>
      renderOrgsStore({
        sys,
        usingMikro,
        rowsSecured: false,
        asked: closableRegistry(sys),
        admission: undefined,
        listsTenants: true,
      }),
    ),
  );
  const pages: string[] = [];
  const answer = (text: string, after: string | undefined): Row[] => {
    pages.push(text);
    const limit = Number(/limit (\d+)/.exec(text)![1]);
    const open = /not coalesce\("is_deleted", false\)/.test(text);
    return [...rows]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .filter((r) => !(open && r.closed) && (after === undefined || r.id > after))
      .slice(0, limit)
      .map((r) => ({ id: r.id }));
  };
  const sql = (parts: TemplateStringsArray, ...values: string[]) => ({
    text: parts.join("?"),
    after: values[0],
  });
  const conn = usingMikro
    ? { execute: async (text: string, params?: string[]) => answer(text, params?.[0]) }
    : {
        execute: async (q: { text: string; after?: string }) => ({ rows: answer(q.text, q.after) }),
      };
  const openOrgs = run(source, "openOrgs", { sql, sqlOf: (db: unknown) => db });
  const everyTenant = run(spellMarkers(renderEveryTenant(undefined)), "everyTenant", {
    openOrgs,
    systemScope: () => ({}),
  });
  const work = { run: (body: (db: unknown) => unknown) => body(conn) };
  const ids: string[] = [];
  for await (const o of everyTenant(work) as AsyncGenerator<{ id: string }>) ids.push(o.id);
  return { ids, pages };
}

/** The function `name` of `source`, with what the module imports. */
function run(source: string, name: string, imports: Record<string, unknown>) {
  const js = ts
    .transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext })
    .replaceAll(/^export /gm, "");
  return new Function(...Object.keys(imports), `${js}\nreturn ${name};`)(
    ...Object.values(imports),
  ) as (...args: unknown[]) => unknown;
}

const many = (n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({ id: String(i).padStart(4, "0"), closed: i % 5 === 0 }));

describe.each([
  ["drizzle", false],
  ["mikroorm", true],
])("the tenants a job loops over, on %s", (_, usingMikro) => {
  it("skips the closed ones, once each and in order, over several pages", async () => {
    const rows = many(503);
    const { ids, pages } = await store(true, usingMikro, rows);
    expect(ids).toEqual(rows.filter((r) => !r.closed).map((r) => r.id));
    expect(pages).toHaveLength(3);
    expect(pages.join()).not.toContain("offset");
  });

  it("asks for every row where no tenant can be closed", async () => {
    const { ids, pages } = await store(false, usingMikro, many(3));
    expect(ids).toHaveLength(3);
    expect(pages).toHaveLength(1);
  });

  it("ends after a page that is exactly full", async () => {
    const { ids } = await store(false, usingMikro, many(200));
    expect(ids).toHaveLength(200);
  });

  it("finds no tenant in an empty registry", async () => {
    expect((await store(true, usingMikro, [])).ids).toEqual([]);
  });
});

/** The databases `everyTenant(work)` asks for. */
async function asks(database: string | undefined): Promise<string[]> {
  const asked: string[] = [];
  const everyTenant = run(spellMarkers(renderEveryTenant(database)), "everyTenant", {
    openOrgs: () => ({ openTenants: async () => [] }),
    systemScope: () => ({}),
  });
  const work = (name: string): object => ({
    on: work,
    run: (body: (db: unknown) => unknown) => {
      asked.push(name);
      return body({});
    },
  });
  await (everyTenant(work("the body's own")) as AsyncGenerator).next();
  return asked;
}

describe("the database the tenants are read on", () => {
  it("is the body's own on a deployable with one database", async () => {
    expect(await asks(undefined)).toEqual(["the body's own"]);
  });

  it("is the registry's on a deployable with several", async () => {
    expect(await asks("directory")).toEqual(["directory"]);
  });
});
