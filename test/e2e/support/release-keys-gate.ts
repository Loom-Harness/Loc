// ---------------------------------------------------------------------------
// Released-key gate — a table another context's foreign key points at goes: it
// is dropped, or reshaped into a backup, in one step with whatever happens to
// the reference.
//
// Each case records two generations, applies the first to a Postgres, puts rows
// in it, applies the second on top, and then replays the whole chain on an
// empty database.  Files apply in the order `chains.json` gives
// (`nodeMigrationChains`), as the generated runner does.
// ---------------------------------------------------------------------------

import { expect } from "vitest";
import { EMPTY_CHAIN, type MigrationChain } from "../../../src/system/migration-chain.js";
import { recordPendingMigrations } from "../../../src/system/migration-diff.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { applyFiles } from "./migration-chain-gate.js";
import {
  assertSchemaEquivalent,
  fingerprintSchema,
  type PgServer,
  psql,
  resetDatabase,
  startPgServer,
} from "./migration-evolution-harness.js";
import { nodeMigrationChains } from "./node-migration-chains.js";

/** The aggregates of each context; an absent context is not declared. */
interface Contexts {
  Z?: string;
  A?: string;
  B?: string;
  C?: string;
  /** The aggregates of `A` stored as documents. */
  documents?: string;
}

export interface ReleaseCase {
  name: string;
  before: Contexts;
  after: Contexts;
  block?: string;
  rows: string;
  /** Queries over the migrated rows, and their answers. */
  holds: [query: string, answer: string][];
}

const model = ({ documents, ...contexts }: Contexts, block = ""): string => {
  const names = Object.keys(contexts);
  const lower = (n: string) => `${n.toLowerCase()}State`;
  return `
system S {
  subdomain Core {
    ${Object.entries(contexts)
      .map(([n, body]) => `context ${n} has handlers { ${agg(`Keep${n}`, "l: string")} ${body} }`)
      .join("\n    ")}
  }
  storage pg { type: postgres }
  ${names.map((n) => `resource ${lower(n)} { for: ${n}, kind: state, use: pg${n === "A" && documents ? `, shape: { ${documents}: document }` : ""} }`).join("\n  ")}
  deployable d { platform: node, contexts: [${names.join(", ")}], dataSources: [${names.map(lower).join(", ")}], port: 3000, serves: none }
}
${block}
`;
};

const agg = (name: string, fields: string): string =>
  `aggregate ${name} is optimisticallyConcurrent has crud { ${fields} }`;

const id = (n: number): string => `0000000${n}-0000-4000-8000-000000000000`;

/** Every foreign key, as `table.column -> target`. */
const foreignKeys = (s: PgServer, db: string): string =>
  psql(
    s,
    db,
    `SELECT string_agg(format('%s.%s -> %s', c.conrelid::regclass, a.attname, c.confrelid::regclass), E'\\n' ORDER BY c.conrelid::regclass::text, a.attname)
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f'`,
  );

/** Runs the cases; answers how many held. */
export async function runReleasedKeyGate(cases: readonly ReleaseCase[]): Promise<number> {
  const server = await startPgServer();
  try {
    let held = 0;
    for (const c of cases) {
      let chain: MigrationChain = EMPTY_CHAIN;
      const filesAfter = async (source: string): Promise<{ name: string; sql: string }[]> => {
        const entries = recordPendingMigrations(await buildLoomModel(source), chain, {
          name: `gen-${chain.entries.length + 1}`,
          now: "20260101000000",
          allowDestructive: true,
        });
        chain = { entries: [...chain.entries, ...entries] };
        const files = await generateSystemFiles(source, { migrationChain: chain });
        return [...nodeMigrationChains(files).values()].flat();
      };
      const run = (db: string, files: readonly { sql: string }[], what: string): void => {
        try {
          applyFiles(
            server,
            db,
            files.map((f) => f.sql),
          );
        } catch (err) {
          throw new Error(`${c.name}: ${what}: ${(err as Error).message}`);
        }
      };
      resetDatabase(server, "keys");
      const first = await filesAfter(model(c.before));
      run("keys", first, "the first generation");
      psql(server, "keys", c.rows);
      const second = await filesAfter(model(c.after, c.block));
      const applied = new Set(first.map((f) => f.name));
      run(
        "keys",
        second.filter((f) => !applied.has(f.name)),
        "the change, over rows",
      );
      for (const [query, answer] of c.holds) {
        expect(psql(server, "keys", query), `${c.name}: ${query}`).toBe(answer);
      }
      resetDatabase(server, "keysreplay");
      run("keysreplay", second, "the chain, on an empty database");
      assertSchemaEquivalent(
        fingerprintSchema(server, "keys"),
        fingerprintSchema(server, "keysreplay"),
      );
      expect(foreignKeys(server, "keys"), `${c.name}: the keys`).toBe(
        foreignKeys(server, "keysreplay"),
      );
      held += 1;
    }
    return held;
  } finally {
    server.stop();
  }
}

const CUST = agg("Cust", "name: string");
const ROWS = `INSERT INTO a.cust (id, name, row_version) VALUES ('${id(1)}', 'Ann', 1);
  INSERT INTO b.ord (id, n, cust_id, row_version) VALUES ('${id(2)}', 7, '${id(1)}', 1);`;
const ORD = agg("Ord", "n: int  cust: A.Cust id?");
const ORD_ROW: [string, string] = ["SELECT n FROM b.ord", "7"];

export const RELEASE_CASES: readonly ReleaseCase[] = [
  {
    name: "the aggregate and the reference go together",
    before: { A: CUST, B: ORD },
    after: { A: "", B: agg("Ord", "n: int") },
    rows: ROWS,
    holds: [ORD_ROW],
  },
  {
    name: "the same, with the referring context declared first",
    before: { B: ORD, A: CUST },
    after: { B: agg("Ord", "n: int"), A: "" },
    rows: ROWS,
    holds: [ORD_ROW],
  },
  {
    name: "the reference becomes one to a new aggregate",
    before: { A: CUST, B: ORD },
    after: { A: agg("Client", "name: string"), B: agg("Ord", "n: int  cust: A.Client id?") },
    // A stored id would name no client: the new key refuses it, as it should.
    rows: ROWS.replace(`7, '${id(1)}'`, "7, NULL"),
    holds: [ORD_ROW],
  },
  {
    name: "the referring aggregate is renamed as the reference goes",
    before: { A: CUST, B: ORD },
    after: { A: "", B: agg("Purchase", "n: int") },
    block: `migration "p" { Ord -> Purchase }`,
    rows: ROWS,
    holds: [["SELECT n FROM b.purchase", "7"]],
  },
  {
    name: "the referring aggregate moves as the reference goes",
    before: { A: CUST, B: ORD, C: "" },
    after: { A: "", B: "", C: agg("Ord", "n: int") },
    block: `migration "p" { B.Ord -> C.Ord }`,
    rows: ROWS,
    holds: [["SELECT n FROM c.ord", "7"]],
  },
  {
    name: "the aggregate is renamed while one reference goes and one stays",
    before: { A: CUST, B: ORD, C: agg("Visit", "cust: A.Cust id") },
    after: {
      A: agg("Client", "name: string"),
      B: agg("Ord", "n: int"),
      C: agg("Visit", "cust: A.Client id"),
    },
    block: `migration "p" { Cust -> Client }`,
    rows: `${ROWS} INSERT INTO c.visit (id, cust_id, row_version) VALUES ('${id(3)}', '${id(1)}', 1);`,
    holds: [ORD_ROW, ["SELECT name FROM c.visit v JOIN a.client c ON c.id = v.cust_id", "Ann"]],
  },
  {
    name: "the aggregate moves while one reference goes and one stays",
    before: { A: CUST, B: ORD, C: agg("Visit", "cust: A.Cust id") },
    after: { A: "", B: `${agg("Ord", "n: int")} ${CUST}`, C: agg("Visit", "cust: B.Cust id") },
    block: `migration "p" { A.Cust -> B.Cust }`,
    rows: `${ROWS} INSERT INTO c.visit (id, cust_id, row_version) VALUES ('${id(3)}', '${id(1)}', 1);`,
    holds: [ORD_ROW, ["SELECT name FROM c.visit v JOIN b.cust c ON c.id = v.cust_id", "Ann"]],
  },
  {
    name: "a whole context goes that another referenced",
    before: { A: CUST, B: ORD },
    after: { B: agg("Ord", "n: int") },
    rows: ROWS,
    holds: [ORD_ROW],
  },
  {
    name: "a whole context goes with the context that referenced it",
    before: { Z: "", A: CUST, B: ORD },
    after: { Z: "" },
    rows: ROWS,
    holds: [["SELECT count(*) FROM z.keep_z", "0"]],
  },
  {
    name: "the aggregate is stored another way and the reference stays",
    before: { A: CUST, B: ORD },
    after: { A: CUST, B: ORD, documents: "Cust" },
    rows: ROWS,
    holds: [
      ORD_ROW,
      // The old rows wait in the backup; a new row names a new customer.
      ["SELECT name FROM a.cust__pre_reshape", "Ann"],
      [
        `INSERT INTO a.cust (id, data, row_version) VALUES ('${id(5)}', '{}', 1);
         INSERT INTO b.ord (id, n, cust_id, row_version) VALUES ('${id(6)}', 8, '${id(5)}', 1) RETURNING n`,
        "8",
      ],
    ],
  },
  {
    name: "the same, with the referring aggregate renamed in the same step",
    before: { A: CUST, B: ORD },
    after: { A: CUST, B: agg("Purchase", "n: int  cust: A.Cust id?"), documents: "Cust" },
    block: `migration "p" { Ord -> Purchase }`,
    rows: ROWS,
    holds: [
      ["SELECT n FROM b.purchase", "7"],
      [
        `INSERT INTO a.cust (id, data, row_version) VALUES ('${id(5)}', '{}', 1);
         INSERT INTO b.purchase (id, n, cust_id, row_version) VALUES ('${id(6)}', 8, '${id(5)}', 1) RETURNING n`,
        "8",
      ],
    ],
  },
];
