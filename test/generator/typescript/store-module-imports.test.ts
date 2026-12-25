// Holds D-STORES (docs/decisions/D-STORES.md).
// The node output map refuses a table, and the handle that queries it, outside a
// store module.  `UNCONVERTED` names the modules still waiting for their store
// (#7878); it only shrinks, so an entry no generated app needs fails here.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import {
  MAKES_ITS_CALLER,
  ON_THE_BRIDGE,
  UNCONVERTED,
} from "../../../src/generator/typescript/store-imports.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const write = (file: string, text: string) => () => new TsOutputMap("t").set(file, `${text}\n`);
const refused = /only a store module/;
const corpus = (name: string): string =>
  fs
    .readFileSync(path.resolve(__dirname, `../../fixtures/corpus/${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", "node");

describe("the database handle", () => {
  const opened = `const x = ${ref(tsNamed("~/platform/store", "sqlOf"))};`;

  it("is opened by a store", () => {
    expect(write("sales/totals.store.ts", opened)).not.toThrow();
    expect(write("sales/order.repository.ts", opened)).not.toThrow();
  });

  it("is refused anywhere else, a module that still names tables included", () => {
    for (const file of ["sales/bus.ts", "host/workflows.ts", "host/index.ts"]) {
      expect(write(file, opened), file).toThrow(refused);
    }
    expect(write("sales/bus.ts", 'import * as store from "../platform/store";')).toThrow(refused);
  });

  it("leaves the types to every module", () => {
    const line = 'import type { Caller, Db } from "../platform/store";';
    expect(write("sales/bus.ts", line)).not.toThrow();
  });
});

describe("an act whose gate queries", () => {
  const run = `const x = ${ref(tsNamed("~/platform/gate", "gatedAsync"))};`;

  it("is started by a gates module only; a store may ask whether it settled", () => {
    expect(write("sales/order.gates.ts", run)).not.toThrow();
    for (const file of ["sales/order.repository.ts", "sales/dispatch.ts", "host/workflows.ts"])
      expect(write(file, run), file).toThrow(/only a gates module/);
    const asks = 'import { assertSettled } from "../platform/gate";';
    expect(write("sales/order.repository.ts", asks)).not.toThrow();
  });
});

describe("the tables", () => {
  it("are refused outside a store, however they are imported", () => {
    for (const line of [
      'import * as schema from "./schema";',
      'import { orders } from "../host/schema";',
      'import { outbox as o } from "../platform/schema";',
      'import { type A, orders } from "./schema";',
      'import { OrderRow } from "./entities";',
      'export * from "./schema";',
      'const s = await import("./schema");',
    ]) {
      expect(write("sales/bus.ts", line), line).toThrow(refused);
      // A store may import a table and never hands one on.
      if (!line.startsWith("export"))
        expect(write("sales/order.repository.ts", line), line).not.toThrow();
    }
  });

  it("may type the handle a module passes on", () => {
    expect(write("sales/bus.ts", 'import type * as schema from "./schema";')).not.toThrow();
    expect(write("sales/bus.ts", 'import { type A, type B } from "./schema";')).not.toThrow();
  });
});

describe("the modules not converted yet", async () => {
  // Between them these apps need every entry.
  const apps = await Promise.all(
    ["multitenancy", "tenant-links", "projection-aggregation", "provenance", "change-audited"].map(
      (name) => generateSystemFiles(corpus(name)),
    ),
  );
  const naming = apps.flatMap((files) =>
    [...files]
      .filter(([, text]) => /^import (?!type\b)[^;"]*from "[^"]*\/(schema|entities)"/m.test(text))
      .map(([file]) => file.split("/").slice(1).join("/")),
  );

  it.each(
    UNCONVERTED.map((u) => [String(u.file), u] as const),
  )("%s still names a table", (_, u) => {
    expect(
      naming.some((file) => u.file.test(file)),
      `no app needs it: delete the entry for ${u.rows}`,
    ).toBe(true);
  });
});

describe("the shrinking list of modules that make their user's caller", async () => {
  const files = await generateSystemFiles(corpus("fold-operating-org"));
  const making = [...files]
    .filter(([, text]) => /\b(principal|reaction|anonymous)Scope\(/.test(text))
    .map(([file]) => file.split("/").slice(1).join("/"));

  it.each(
    MAKES_ITS_CALLER.map((m) => [String(m.file), m] as const),
  )("%s still makes one", (_, m) => {
    expect(
      making.some((file) => m.file.test(file)),
      `no app needs it: delete the entry for ${m.caller}`,
    ).toBe(true);
  });
});

// The bridge stays for as long as this list has an entry, so nothing joins it without
// a reviewer seeing the number go up.
describe("the shrinking list of modules on the bridge", async () => {
  // Between them these apps need every entry.
  const apps = await Promise.all(
    [
      "audit-history-guarded",
      "tenant-with",
      "cross-tenant-write",
      "file-download",
      "foreign-id-two-databases",
      "tenancy-registry-document",
      "seeding",
      "projection-join",
      "workflow-save-once-effects",
    ].map((name) => generateSystemFiles(corpus(name))),
  );
  const opening = apps.flatMap((files) =>
    [...files]
      .filter(([, text]) => /\b(ambientWork|dispatcherOf)\(/.test(text))
      .map(([file]) => file.split("/").slice(1).join("/")),
  );

  it("is this long, and only gets shorter", () => {
    expect(ON_THE_BRIDGE).toHaveLength(10);
  });

  it.each(
    ON_THE_BRIDGE.map((m) => [String(m.file), m] as const),
  )("%s still opens on it", (_, m) => {
    expect(
      opening.some((file) => m.file.test(file)),
      `no app needs it: delete the entry for ${m.opens}`,
    ).toBe(true);
  });

  it("holds every module that does", () => {
    const line = `const x = ${ref(tsNamed("~/platform/ambient-work", "ambientWork"))};`;
    expect(write("sales/dispatch.ts", line)).not.toThrow();
    for (const file of ["sales/order.repository.ts", "sales/order.hatch.ts", "host/scheduler.ts"])
      expect(write(file, line), file).toThrow(/takes the `work` of its entry/);
  });
});

// `read<P>Rows` / `read<P>Row` open a projection's store for whoever the frame
// runs as, so their caller never says whose rows it reads.  Only workflow and
// handler bodies still read that way; anything new opens the store itself.
it("no new emitter reads a folded projection without naming its caller", () => {
  const src = path.resolve(__dirname, "../../../src");
  const callers = fs
    .readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .filter((file) =>
      /\bprojectionRows?ReaderName\b/.test(fs.readFileSync(path.join(src, file), "utf8")),
    );
  expect(callers.sort()).toEqual([
    "platform/hono/shared/projection-builder.ts",
    "platform/hono/shared/workflow/statements.ts",
  ]);
});
