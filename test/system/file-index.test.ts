// The derived index behind the lookup of a file's holders: which tables get
// one, on which host, and what an existing database sees.  That the lookup's
// own queries read these indexes is checked on a booted database by
// `test/behavioral/file-access.mjs`.

import { describe, expect, it } from "vitest";
import type { IndexShape, MigrationStep } from "../../src/ir/types/migrations-ir.js";
import { pendingMigrations } from "../../src/system/migration-diff.js";
import { generateSystemFiles, recordChain } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const vault = (o: { doc?: string; extra?: string; shape?: string; platform?: string }) => `
system Vault {
  subdomain Core {
    context Work has handlers {
      valueObject Attach { note: string  file: File }
      aggregate Doc has crud { title: string  ${o.doc ?? "body: File?"} }
      ${o.extra ?? ""}
    }
  }
  storage pg { type: postgres }
  storage uploads { type: localDisk }
  resource state { for: Work, kind: state, use: pg${o.shape ? `, shape: { Doc: ${o.shape} }` : ""} }
  resource log { for: Work, kind: eventLog, use: pg }
  resource files { for: Work, kind: objectStore, use: uploads }
  deployable api { platform: ${platformSource(o.platform ?? "node")}, contexts: [Work], dataSources: [state, log, files], port: 3000, serves: none }
}
language Domain { term Doc { plural: Docs }  term Page { plural: Pages }  term Led { plural: Leds } }
`;

/** Every line of the generated project naming a file index, whatever the
 *  target's migration language. */
async function fileIndexLines(source: string): Promise<string[]> {
  const files = await generateSystemFiles(source);
  return [...files.values()]
    .flatMap((text) => text.split("\n"))
    .filter((line) => line.includes("_file_idx"))
    .sort();
}

describe("the index behind the lookup of a file's holders", () => {
  it("covers the column a file is stored in, for each storage shape", async () => {
    expect(await fileIndexLines(vault({}))).toEqual([
      `CREATE INDEX "docs_body_file_idx" ON "work"."docs" USING gin ("body" jsonb_path_ops);`,
    ]);
    expect(await fileIndexLines(vault({ shape: "document" }))).toEqual([
      `CREATE INDEX "docs_data_file_idx" ON "work"."docs" USING gin ("data" jsonb_path_ops);`,
    ]);
    const parts = "contains pages: Page[]  entity Page { scan: File  back: File? }";
    expect(await fileIndexLines(vault({ doc: parts, shape: "embedded" }))).toEqual([
      `CREATE INDEX "docs_pages_file_idx" ON "work"."docs" USING gin ("pages" jsonb_path_ops);`,
    ]);
    expect(await fileIndexLines(vault({ doc: parts }))).toEqual([
      `CREATE INDEX "pages_back_file_idx" ON "work"."pages" USING gin ("back" jsonb_path_ops);`,
      `CREATE INDEX "pages_scan_file_idx" ON "work"."pages" USING gin ("scan" jsonb_path_ops);`,
    ]);
  });

  it("covers only the events that record a file", async () => {
    const extra = `
      event Opened { led: Led id  proof: File }
      event Noted { led: Led id  note: string }
      aggregate Led persistedAs: eventLog {
        proof: File
        note: string?
        create open(proof: File) { emit Opened { led: id, proof: proof } }
        operation jot(note: string) { emit Noted { led: id, note: note } }
        apply(e: Opened) { proof := e.proof }
        apply(e: Noted) { note := e.note }
      }`;
    expect(await fileIndexLines(vault({ doc: "", extra }))).toEqual([
      `CREATE INDEX "work_events_data_file_idx" ON "work"."work_events" USING gin ("data" jsonb_path_ops) WHERE "type" IN ('Opened');`,
    ]);
  });

  it("leaves a table with a list of files alone: the lookup reads it whole", async () => {
    expect(await fileIndexLines(vault({ doc: "body: File?  scans: File[]" }))).toEqual([]);
  });

  it("is absent on a frozen host, whose download asks no row", async () => {
    for (const platform of ["dotnet", "java", "python", "elixir"]) {
      expect(await fileIndexLines(vault({ platform })), platform).toEqual([]);
    }
  });
});

describe("a database recorded before the index", () => {
  const stepsFrom = async (
    was: (indexes: readonly IndexShape[]) => IndexShape[],
  ): Promise<MigrationStep[]> => {
    const source = vault({});
    const { entries } = await recordChain([source]);
    const old = entries.map((e) => ({
      ...e,
      schema: {
        ...e.schema,
        tables: e.schema.tables.map((t) => ({ ...t, indexes: was(t.indexes) })),
      },
    }));
    const deltas = pendingMigrations(await buildLoomModel(source), { entries: old }, {});
    return deltas.flatMap((d) => d.steps);
  };
  const added = expect.objectContaining({
    op: "addIndex",
    concurrently: true,
    index: expect.objectContaining({ name: "docs_body_file_idx", using: "gin" }),
  });

  it("gains it as one concurrent, non-destructive step", async () => {
    expect(await stepsFrom(() => [])).toEqual([added]);
  });

  it("rebuilds one of the same name with another access method", async () => {
    const btree = (all: readonly IndexShape[]) => all.map(({ using: _, ...i }) => i);
    expect(await stepsFrom(btree)).toEqual([
      expect.objectContaining({ op: "dropIndex", name: "docs_body_file_idx" }),
      added,
    ]);
  });
});
