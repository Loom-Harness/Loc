import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expect } from "vitest";
import {
  fingerprintSchema,
  generate,
  migrationEntries,
  type PgServer,
  psql,
  resetDatabase,
  startPgServer,
} from "./migration-evolution-harness.js";

// ---------------------------------------------------------------------------
// Contained-rows gate (`src/system/containment-migrations.ts`).
//
// One database with rows in it goes through every change of a `contains` clause:
// a second clause of the same part, a declared rename, a second owner, and the
// clauses removed again.  After each the stored parts are where the model says,
// and each schema equals the one a fresh database gets.
// ---------------------------------------------------------------------------

const model = (clauses: string, blocks = "", box = false): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Job has crud {
      name: string
      ${clauses}
      entity Quote { note: string }
      ${box ? "entity Box { label: string  contains inner: Quote? }" : ""}
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: __PLATFORM__  contexts: [C]  resources: [st]  serves: A  port: 4000 }
}
${blocks}`;

const RENAME = 'migration "reserve" { Job.spare -> reserve }';
const JOB = "11111111-1111-4111-8111-111111111111";
const BOX = "22222222-2222-4222-8222-222222222222";
const id = (n: number): string => `33333333-3333-4333-8333-33333333333${n}`;

export async function runContainedRowsGate(): Promise<void> {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-contained-"));
  const migrations = (root: string): string => path.join(root, "d", "migrations");
  let server: PgServer | undefined;
  try {
    const pg = await startPgServer();
    server = pg;
    const db = "containedrows";
    resetDatabase(pg, db);
    const applied = new Set<string>();
    const apply = (to: string, root: string, seen: Set<string>): void => {
      for (const f of migrationEntries(migrations(root)).filter((x) => x.endsWith(".sql"))) {
        if (seen.has(f)) continue;
        seen.add(f);
        const sql = fs.readFileSync(path.join(migrations(root), f), "utf8");
        if (!sql.startsWith("-- migrate:no-transaction")) psql(pg, to, sql);
        else
          for (const stmt of sql.split("--> statement-breakpoint")) {
            const body = stmt.replace("-- migrate:no-transaction", "").trim();
            if (body) psql(pg, to, body);
          }
      }
    };
    const evolve = (source: string, allowDestructive = false): void => {
      generate(source, "node", tree, { allowDestructive });
      const before = applied.size;
      apply(db, tree, applied);
      expect(applied.size, "the change has a migration").toBeGreaterThan(before);
      const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "loom-mev-contained-fresh-"));
      try {
        resetDatabase(pg, "containedfresh");
        generate(source, "node", fresh);
        apply("containedfresh", fresh, new Set());
        expect(fingerprintSchema(pg, db)).toBe(fingerprintSchema(pg, "containedfresh"));
      } finally {
        fs.rmSync(fresh, { recursive: true, force: true });
      }
    };
    const rows = (table: string, columns: string): string[] =>
      psql(pg, db, `SELECT ${columns} FROM c.${table} ORDER BY note`)
        .split("\n")
        .filter((l) => l !== "");
    const quotes = (columns: string): string[] => rows("quote", columns);
    const offers = (columns: string): string[] => rows("offer", columns);

    evolve(model("contains quote: Quote?"));
    psql(
      pg,
      db,
      `INSERT INTO c.job (id, name) VALUES ('${JOB}', 'j'); ` +
        `INSERT INTO c.quote (id, job_id, note) VALUES ('${id(1)}', '${JOB}', 'a')`,
    );

    evolve(model("contains quote: Quote?  contains spare: Quote?"));
    expect(quotes("note, contained_as")).toEqual(["a|quote"]);
    const add = (n: number, clause: string): string =>
      psql(
        pg,
        db,
        `INSERT INTO c.quote (id, job_id, contained_as, note) VALUES ('${id(n)}', '${JOB}', '${clause}', 'b')`,
      );
    expect(() => add(2, "quote"), "a second part of a single clause").toThrow(/duplicate key/);
    expect(() => add(2, "other"), "a clause the model has not").toThrow(/quote_contained_as_enum/);
    add(2, "spare");

    evolve(model("contains quote: Quote?  contains reserve: Quote?", RENAME));
    expect(quotes("note, contained_as")).toEqual(["a|quote", "b|reserve"]);

    const boxed = "contains quote: Quote?  contains reserve: Quote?  contains box: Box?";
    evolve(model(boxed, RENAME, true));
    expect(quotes("note, contained_as, box_id IS NULL")).toEqual(["a|quote|t", "b|reserve|t"]);
    psql(
      pg,
      db,
      `INSERT INTO c.box (id, job_id, label) VALUES ('${BOX}', '${JOB}', 'x'); ` +
        `INSERT INTO c.quote (id, box_id, contained_as, note) VALUES ('${id(3)}', '${BOX}', 'inner', 'c')`,
    );
    expect(
      () => psql(pg, db, `UPDATE c.quote SET job_id = '${JOB}' WHERE id = '${id(3)}'`),
      "a part of two owners",
    ).toThrow(/quote_owner/);

    // The part and a clause renamed at once, the clause's old name taken by a new one.
    const offer = (clauses: string): string =>
      model(clauses, 'migration "offer" { Job.Quote -> Offer  Job.quote -> price }', true).replace(
        /\bQuote\b(?! ->)/g,
        "Offer",
      );
    const taken = "contains price: Quote?  contains quote: Quote?  contains reserve: Quote?";
    evolve(offer(`${taken}  contains box: Box?`));
    expect(offers("note, contained_as")).toEqual(["a|price", "b|reserve", "c|inner"]);

    // A chain of clauses, and a new part under the old part's name.
    const deal = (clauses: string): string =>
      offer(clauses)
        .replace(/\bOffer\b(?! ->)/g, "Deal")
        .replace("-> Deal", "-> Offer")
        .replace("entity Box", "entity Offer { note: string }\n      entity Box")
        .concat(
          'migration "deal" { Job.Offer -> Deal  Job.price -> reserve  Job.reserve -> late }',
        );
    const chained = "contains quote: Quote?  contains reserve: Quote?  contains late: Quote?";
    evolve(
      deal(`${chained}  contains box: Box?`).replace(
        "contains box",
        "contains fresh: Offer?  contains box",
      ),
    );
    expect(rows("deal", "note, contained_as")).toEqual(["a|reserve", "b|late", "c|inner"]);
    expect(offers("note")).toEqual([]);

    const last = deal("contains reserve: Quote?").replace(/entity (Box|Offer).*/g, "");
    expect(() => evolve(last)).toThrow();
    evolve(last, true);
    expect(rows("deal", "note, job_id")).toEqual([`a|${JOB}`]);
  } finally {
    server?.stop();
    fs.rmSync(tree, { recursive: true, force: true });
  }
}
