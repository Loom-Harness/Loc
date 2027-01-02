// Read-port census: on a node deployable that keeps state in several databases,
// a context's generated code reaches a context of ANOTHER database only through
// that context's read port (`src/ir/plan/read-port.ts`).
//
// Scanned over the GENERATED tree of every corpus fixture with several
// databases, on both persistence adapters.  A file in a context folder may not
// name a table, an entity row, a read scope or a repository the other context
// declares: it would run on the wrong connection, and it would carry the
// producer's read contract by hand.  The same holds for each projection reader
// of `host/query-projections.store.ts`, per the context declaring the projection.
//
// The rows a port answers carry a masked member as it is stored.  What nulls it is
// the row mask of the projection that reads them, so the row builder of a projection
// is the only code that may ask for them.
// The re-exporting barrels (`schema.ts`,
// `entities.ts`, `read-scopes.ts`, `repository-ports.ts`) name everything by
// design and are what the names are collected from.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { contextFiles } from "../../src/generator/typescript/layout.js";
import { contextDatabase, databasesOf } from "../../src/ir/util/databases.js";
import { serviceSlug } from "../../src/util/service-slug.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";
import { corpusFeature } from "../fixtures/corpus/manifest.js";

const CORPUS = path.resolve(__dirname, "../fixtures/corpus");
const BARRELS = ["schema.ts", "entities.ts", "read-scopes.ts", "repository-ports.ts"];

/** The storage internals context folder `dir` declares: the pattern each one
 *  is named by in code that uses it. */
function internals(files: ReadonlyMap<string, string>, dir: string): RegExp[] {
  const text = (f: string): string => files.get(`${dir}/${f}`) ?? "";
  const names = (src: string, re: RegExp): string[] => [...src.matchAll(re)].map((m) => m[1]!);
  const own = (src: string): string[] => names(src, /^export (?:const|class) (\w+)/gm);
  return [
    ...own(text("schema.ts")).map((n) => new RegExp(`\\bschema\\.${n}\\b`)),
    ...own(text("entities.ts")).map((n) => new RegExp(`\\b${n}\\b`)),
    ...names(text("read-scopes.ts"), /^export function (\w+)/gm).map(
      (n) => new RegExp(`\\b${n}\\(`),
    ),
    ...names(text("repository-ports.ts"), /^export interface (\w+)Port\b/gm).map(
      (n) => new RegExp(`\\b${n}\\b`),
    ),
  ];
}

/** The patterns that betray a use of `producer`'s internals in `reader`'s code.
 *  A built-in both contexts hold gives both an internal of one name, so there
 *  only an import out of the producer's folder tells whose it is. */
function foreignInternals(
  files: ReadonlyMap<string, string>,
  reader: string,
  producer: string,
): RegExp[] {
  const own = new Set(internals(files, reader).map((re) => re.source));
  return internals(files, producer).map((re) =>
    own.has(re.source)
      ? new RegExp(
          `import (?:type )?\\{[^}]*${re.source}[^}]*\\} from "[^"]*/${path.basename(producer)}/`,
        )
      : re,
  );
}

interface Scan {
  pairs: number;
  ports: number;
  /** The reads of rows through a port. */
  rows: number;
  violations: string[];
}

/** A call of a port that answers rows: `<agg>ByIds`, `<projection>Source` or its page. */
const PORT_ROWS = /\b\w+ReadPort\.\w+(?:ByIds|Source|SourcePage)\b/g;

/** The file whose readers build the rows of the query-time projections. */
const READERS = "host/query-projections.store.ts";

/** The readers of `READERS`, by projection. */
function projectionReaders(text: string): Map<string, string> {
  return new Map(
    [...text.matchAll(/^export async function readQuery(\w+)\([\s\S]*?^}/gm)].map((m) => [
      m[1]!,
      m[0],
    ]),
  );
}

function scanTree(
  files: ReadonlyMap<string, string>,
  slug: string,
  contexts: readonly { name: string; database: string; projections?: readonly string[] }[],
): Scan {
  const out: Scan = { pairs: 0, ports: 0, rows: 0, violations: [] };
  const dirOf = (name: string): string => `${slug}/${contextFiles(name).dir}`;
  const readers = projectionReaders(files.get(`${slug}/${READERS}`) ?? "");
  for (const [p, content] of files) {
    if (!p.startsWith(`${slug}/`) || !p.endsWith(".ts")) continue;
    for (const [call] of content.matchAll(PORT_ROWS)) {
      if (p === `${slug}/${READERS}`) out.rows++;
      else
        out.violations.push(
          `${p}: ${call} answers masked members as stored; only a projection's row builder, which applies the row mask, may read it`,
        );
    }
  }
  for (const reader of contexts) {
    if (files.has(`${dirOf(reader.name)}/read-port.store.ts`)) out.ports++;
    for (const producer of contexts) {
      if (reader.database === producer.database) continue;
      out.pairs++;
      const patterns = foreignInternals(files, dirOf(reader.name), dirOf(producer.name));
      expectReach(`storage internals of ${producer.name}`, patterns.length, 1);
      for (const [p, content] of files) {
        if (!p.startsWith(`${dirOf(reader.name)}/`)) continue;
        if (!p.endsWith(".ts") || BARRELS.includes(path.basename(p))) continue;
        for (const re of patterns)
          if (re.test(content)) out.violations.push(`${p}: ${re.source} of ${producer.name}`);
      }
      for (const name of reader.projections ?? []) {
        const text = readers.get(name);
        if (text === undefined) continue;
        for (const re of patterns)
          if (re.test(text)) out.violations.push(`${name}: ${re.source} of ${producer.name}`);
      }
    }
  }
  return out;
}

async function several(): Promise<string[]> {
  return fs
    .readdirSync(CORPUS)
    .filter((f) => f.endsWith(".ddd"))
    .filter((f) =>
      /^\s*storage \w+ \{ type: postgres \}[\s\S]*^\s*storage \w+ \{ type: postgres \}/m.test(
        fs.readFileSync(path.join(CORPUS, f), "utf8"),
      ),
    )
    .map((f) => f.replace(/\.ddd$/, ""))
    .filter((id) => corpusFeature(id)?.backends.includes("node"));
}

describe("read-port census", () => {
  it("a context reaches another database's context only through its read port", async () => {
    const total: Scan & { existence: number } = {
      pairs: 0,
      ports: 0,
      rows: 0,
      existence: 0,
      violations: [],
    };
    const runs = (await several()).flatMap((id) =>
      [undefined, "mikroorm"].map((persistence) => ({ id, persistence })),
    );
    for (const { id, persistence } of runs) {
      const src = corpusSourceFor(id, "node", persistence);
      const loom = await buildLoomModel(src);
      const sys = loom.systems[0]!;
      const split = sys.deployables.filter((d) => databasesOf(sys, d).length > 1);
      if (split.length === 0) continue;
      let files: Map<string, string>;
      try {
        files = await generateSystemFiles(src);
      } catch {
        // A fixture whose shape `persistence: mikroorm` refuses has no tree.
        if (persistence === undefined) throw new Error(`${id} does not generate on node`);
        continue;
      }
      for (const dep of split) {
        const slug = serviceSlug(dep.name);
        const scan = scanTree(
          files,
          slug,
          dep.contextNames.map((name) => ({
            name,
            database: contextDatabase(sys, dep, name)!.name,
            projections: sys.subdomains
              .flatMap((sd) => sd.contexts)
              .find((c) => c.name === name)!
              .projections.map((p) => p.name),
          })),
        );
        total.pairs += scan.pairs;
        total.ports += scan.ports;
        total.rows += scan.rows;
        total.violations.push(...scan.violations.map((v) => `${id}: ${v}`));
        // Existence alone, without the caller's gate and read scope, is the
        // registry's rule and nobody else's.
        const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
        for (const name of dep.contextNames) {
          const port = files.get(`${slug}/${contextFiles(name).dir}/read-port.store.ts`) ?? "";
          const registries = contexts
            .find((c) => c.name === name)!
            .aggregates.filter((a) => a.capabilities?.includes("tenantRegistry"))
            .map((a) => a.name);
          for (const [, agg] of port.matchAll(/\basync exists(\w+)\(/g)) {
            total.existence++;
            if (!registries.includes(agg!)) {
              total.violations.push(`${id}: ${agg} is admitted by existence alone`);
            }
          }
        }
      }
    }
    expectReach("context pairs in different databases", total.pairs, 8);
    expectReach("read ports", total.ports, 4);
    expectReach("reads of rows through a port", total.rows, 8);
    expectReach("registry admissions", total.existence, 2);
    expect(total.violations).toEqual([]);
  }, 300_000);

  it("catches a repository that reads the other database's table itself", () => {
    const files = new Map([
      ["d/a/schema.ts", "export const things = 1;"],
      ["d/a/x.repository.ts", "tx.select().from(schema.others)"],
      ["d/b/schema.ts", "export const others = 1;"],
    ]);
    const scan = scanTree(files, "d", [
      { name: "A", database: "one" },
      { name: "B", database: "two" },
    ]);
    expect(scan.violations).toHaveLength(1);
  });

  it("catches a reader of a port's rows that is no projection", () => {
    const read = "const row = await customersReadPort.customerByIds(work, ids);";
    const scan = (file: string) => scanTree(new Map([[file, read]]), "d", []);
    expect(scan("d/orders/dispatch.ts").violations).toHaveLength(1);
    expect(scan("d/host/query-projections.store.ts")).toMatchObject({ rows: 1, violations: [] });
  });

  it("catches the other holder's half of a built-in both contexts keep", () => {
    const ports = "export interface AuditEntryRepositoryPort {}\n";
    const reads = (from: string) =>
      new Map([
        ["d/a/repository-ports.ts", ports],
        ["d/b/repository-ports.ts", ports],
        ["d/a/dispatch.ts", `import { AuditEntryRepository } from "${from}";`],
      ]);
    const contexts = [
      { name: "A", database: "one" },
      { name: "B", database: "two" },
    ];
    expect(scanTree(reads("./auditEntry.repository"), "d", contexts).violations).toEqual([]);
    expect(scanTree(reads("../b/auditEntry.repository"), "d", contexts).violations).toHaveLength(1);
  });

  it("catches a projection that reads the other database's rows itself", () => {
    const files = new Map([
      ["d/a/schema.ts", "export const things = 1;"],
      ["d/b/repository-ports.ts", "export interface OtherRepositoryPort {}"],
      [
        "d/host/query-projections.store.ts",
        "export async function readQueryCard(\n) {\n  new OtherRepository(db, events);\n}\n",
      ],
    ]);
    const scan = scanTree(files, "d", [
      { name: "A", database: "one", projections: ["Card"] },
      { name: "B", database: "two" },
    ]);
    expect(scan.violations).toHaveLength(1);
  });

  it("a projection answers the same whether its sibling shares the database or not", () => {
    const golden = (id: string): object => {
      const file = path.resolve(__dirname, `../behavioral/wire-golden/${id}.json`);
      const { case: name, ...rest } = JSON.parse(fs.readFileSync(file, "utf8"));
      expect(name).toBe(id);
      return rest;
    };
    expect(golden("sibling-read-two-databases")).toEqual(golden("sibling-read-policy"));
  });
});
