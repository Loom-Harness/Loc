// The same runs with the generated app on MikroORM.  Its driver cannot run on PGlite, so the
// app gets a database of its own on a Postgres server (`DATABASE_URL`, else the usual local
// one), made before it starts and dropped when it stops.  Everything else is the fast run's.

const SERVER = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const ROOT = "d";
let databases = 0;

/** The app's boot module: its own database first, then the generated boot on MikroORM. */
const boot = (name, statements) => `
import pg from "pg";
import type { BootedApp } from "./generated-boot";
const SERVER = ${JSON.stringify(SERVER)};
const NAME = ${JSON.stringify(name)};
const MIGRATIONS: string[] = ${JSON.stringify(statements)};
const on = async (url: string, body: (c: pg.Client) => Promise<void>) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { await body(c); } finally { await c.end(); }
};
export async function bootApp(_db: unknown, opts: object): Promise<BootedApp> {
  const url = new URL(SERVER);
  url.pathname = "/" + NAME;
  await on(SERVER, async (c) => { await c.query('create database "' + NAME + '"'); });
  await on(url.href, async (c) => { for (const s of MIGRATIONS) await c.query(s); });
  process.env.DATABASE_URL = url.href;
  const { MikroORM } = await import("@mikro-orm/postgresql");
  const { default: config } = await import("../mikro-orm.config");
  const { bootApp: generated } = await import("./generated-boot");
  const orm = await MikroORM.init(config);
  const app = await generated(orm.em as never, opts);
  return {
    ...app,
    async stop() {
      await app.stop();
      await orm.close(true);
      await on(SERVER, async (c) => { await c.query('drop database if exists "' + NAME + '" with (force)'); });
    },
  };
}
`;

/** The model as the fast host plans it.  The host declines a deployable on MikroORM, for want
 *  of a database; the wrapper above brings one.  The files are already generated. */
const hosted = (loom) => ({
  ...loom,
  systems: loom.systems.map((s) => ({
    ...s,
    deployables: s.deployables.map((d) => ({ ...d, persistence: undefined })),
  })),
});

/** `kit` with the generated app on MikroORM.  `migrationStatements` is the fast host's. */
export const onMikroOrm = (kit) => ({
  ...kit,
  // The adapter refuses observers, and what an audited row records is one.
  prepare: (source) =>
    source
      .replace("platform: node ", "platform: node { persistence: mikroorm } ")
      .replaceAll("changeAudited, ", "")
      .replace(/^\s*(observe on|policy \{ read AuditEntry).*$/gm, ""),
  createFastHost(options) {
    const host = kit.createFastHost(options);
    return {
      run(model) {
        const files = new Map(model.emission.files);
        const at = (file) => `${ROOT}/${file}`;
        const name = `rule_flow_${process.pid}_${++databases}`;
        files.set(at("host/generated-boot.ts"), files.get(at("host/boot.ts")));
        files.set(at("host/boot.ts"), boot(name, kit.migrationStatements(files, { root: ROOT })));
        // What the fast host names of a Drizzle app; the wrapper above takes neither.
        files.set(at("host/schema.ts"), "export {};\n");
        const manifest = JSON.parse(files.get(at("package.json")));
        manifest.dependencies["drizzle-orm"] = "0.45.0";
        files.set(at("package.json"), JSON.stringify(manifest));
        return host.run({ ...model, loom: hosted(model.loom), emission: { ...model.emission, files } });
      },
      close: () => host.close(),
    };
  },
});
