// ---------------------------------------------------------------------------
// Context-split gate — an aggregate other tables reference moves to a new
// context, and the model keeps evolving afterwards.
//
// `Cust` starts in A, referenced by `Ord` (A) and by `Visit` (C).  It moves to
// B; A then gains a table and a field that reference it there; it is renamed in
// B.  Each change is recorded and rendered through the CLI and applied by the
// generated app's own runner (`npm run db:migrate`) to a Postgres that holds
// rows, and after each one the whole chain replays on a fresh database into the
// schema a model without history creates.
// ---------------------------------------------------------------------------

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expect } from "vitest";
import {
  assertSchemaEquivalent,
  fingerprintSchema,
  generate,
  type PgServer,
  psql,
  resetDatabase,
  startPgServer,
} from "./migration-evolution-harness.js";
import { installGeneratedProject } from "./npm-install.js";

interface Release {
  a: string;
  b?: string;
  c: string;
  block?: string;
}

const model = ({ a, b, c, block }: Release, platform = "__PLATFORM__"): string => `
system Split {
  subdomain Core {
    context A has handlers { ${a} }
    ${b === undefined ? "" : `context B has handlers { ${b} }`}
    context C has handlers { ${c} }
  }
  api CoreApi has routes(of: Core)
  storage pg { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  ${b === undefined ? "" : "resource bState { for: B, kind: state, use: pg }"}
  resource cState { for: C, kind: state, use: pg }
  deployable d {
    platform: ${platform}
    contexts: [A, C${b === undefined ? "" : ", B"}]
    dataSources: [aState, cState${b === undefined ? "" : ", bState"}]
    serves: CoreApi
    port: 4000
  }
}
${block ?? ""}
language Domain {
  term Cust { plural: Custs }
  term Client { plural: Clients }
  term Ord { plural: Ords }
  term Quote { plural: Quotes }
  term Visit { plural: Visits }
}
`;

const agg = (name: string, fields: string): string =>
  `aggregate ${name} is optimisticallyConcurrent, has crud { ${fields} }`;

const RELEASES: readonly (Release & { name: string })[] = [
  {
    name: "one context",
    a: `${agg("Cust", "name: string")} ${agg("Ord", "cust: Cust id")}`,
    c: agg("Visit", "cust: A.Cust id"),
  },
  {
    name: "split",
    a: agg("Ord", "cust: B.Cust id"),
    b: agg("Cust", "name: string"),
    c: agg("Visit", "cust: B.Cust id"),
    block: `migration "split" { A.Cust -> B.Cust }`,
  },
  {
    name: "new references into the split-off context",
    a: `${agg("Ord", "cust: B.Cust id  payer: B.Cust id?")} ${agg("Quote", "cust: B.Cust id")}`,
    b: agg("Cust", "name: string"),
    c: agg("Visit", "cust: B.Cust id"),
  },
  {
    name: "rename under the references",
    a: `${agg("Ord", "cust: B.Client id  payer: B.Client id?")} ${agg("Quote", "cust: B.Client id")}`,
    b: agg("Client", "name: string"),
    c: agg("Visit", "cust: B.Client id"),
    block: `migration "client" { Cust -> Client }`,
  },
];

/** Every foreign key, as `table.column -> target`: the schema fingerprint does
 *  not carry them. */
const foreignKeys = (s: PgServer, db: string): string =>
  psql(
    s,
    db,
    `SELECT string_agg(format('%s.%s -> %s', c.conrelid::regclass, a.attname, c.confrelid::regclass), E'\\n' ORDER BY c.conrelid::regclass::text, a.attname)
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.convalidated`,
  );

/** Answers the releases applied and checked. */
export async function runContextSplitGate(): Promise<number> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-split-"));
  const tree = path.join(root, "evolved");
  const modules = path.join(root, "node_modules");
  let server: PgServer | undefined;
  const migrate = (outDir: string, db: string): void => {
    const app = path.join(outDir, "d");
    const { host, port, user, password } = server!;
    execFileSync("npm", ["run", "db:migrate"], {
      cwd: app,
      env: {
        ...process.env,
        DATABASE_URL: `postgres://${user}:${password}@${host}:${port}/${db}`,
      },
      stdio: "pipe",
      timeout: 60_000,
    });
  };
  try {
    server = await startPgServer();
    fs.mkdirSync(tree);
    resetDatabase(server, "split");
    const id = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`;
    let held = 0;
    for (const [i, release] of RELEASES.entries()) {
      // No --allow-destructive anywhere: no release loses or doubts a row.
      generate(model(release), "node", tree);
      const fresh = path.join(root, `fresh-${i}`);
      fs.mkdirSync(fresh);
      generate(model({ ...release, block: undefined }), "node", fresh);
      if (i === 0) {
        installGeneratedProject(path.join(tree, "d"), { timeout: 180_000 });
        // One install serves every tree of the gate: they are one deployable.
        fs.renameSync(path.join(tree, "d", "node_modules"), modules);
      }
      migrate(tree, "split");
      if (i === 0) {
        psql(
          server,
          "split",
          `INSERT INTO a.custs (id, name, row_version) VALUES ('${id(1)}', 'Ann', 1), ('${id(2)}', 'Bob', 1);
           INSERT INTO a.ords (id, cust_id, row_version) VALUES ('${id(3)}', '${id(1)}', 1);
           INSERT INTO c.visits (id, cust_id, row_version) VALUES ('${id(4)}', '${id(2)}', 1);`,
        );
      }
      const custs = ["a.custs", "b.custs", "b.custs", "b.clients"][i]!;
      const rows = psql(
        server,
        "split",
        `SELECT string_agg(name, ',' ORDER BY name) FROM ${custs};
         SELECT name FROM a.ords o JOIN ${custs} c ON c.id = o.cust_id;
         SELECT name FROM c.visits v JOIN ${custs} c ON c.id = v.cust_id;`,
      );
      expect(rows.split("\n"), `${release.name}: the rows`).toEqual(["Ann,Bob", "Ann", "Bob"]);
      expect(
        () => psql(server!, "split", `DELETE FROM ${custs} WHERE id = '${id(1)}'`),
        `${release.name}: a referenced row stays`,
      ).toThrow(/foreign key/);

      resetDatabase(server, "splitreplay");
      migrate(tree, "splitreplay");
      resetDatabase(server, "splitfresh");
      migrate(fresh, "splitfresh");
      for (const db of ["split", "splitreplay"]) {
        assertSchemaEquivalent(
          fingerprintSchema(server, db),
          fingerprintSchema(server, "splitfresh"),
        );
        expect(foreignKeys(server, db), `${release.name}: ${db}`).toBe(
          foreignKeys(server, "splitfresh"),
        );
      }
      held += 1;
    }
    return held;
  } finally {
    server?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
