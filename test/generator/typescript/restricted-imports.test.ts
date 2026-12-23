// The node output map refuses an import outside the kinds of module that may write
// it (`restricted-imports.ts`): a table and the handle that queries it outside a
// store module, a wire mark outside a serializer.  `UNCONVERTED` names the modules still waiting for their store
// (#7878); it only shrinks, so an entry no generated app needs fails here.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import { RESTRICTED_IMPORTS } from "../../../src/generator/typescript/restricted-imports.js";
import { UNCONVERTED } from "../../../src/generator/typescript/store-imports.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const write = (file: string, text: string) => () => new TsOutputMap("t").set(file, `${text}\n`);
const refused = /only a store module/;

describe("the table", () => {
  // What each rule guards, and a module of every kind it admits.
  const cases: Readonly<Record<string, { line: string; admits: readonly string[] }>> = {
    "only a serializer module": {
      line: 'import { wire } from "../platform/wire";',
      admits: ["sales/order.wire.ts", "sales/record-wires.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) opens": {
      line: 'import { sqlOf } from "../platform/store";',
      admits: ["sales/totals.store.ts", "sales/order.repository.ts"],
    },
    "only a gates module": {
      line: 'import { gatedAsync } from "../platform/gate";',
      admits: ["sales/order.gates.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) names": {
      line: 'import { orders } from "../sales/schema";',
      admits: [
        "sales/order.repository.ts",
        "sales/read-scopes.ts",
        "host/index.ts",
        "sales/order.test.ts",
        "host/workflows.ts",
      ],
    },
  };
  const caseOf = (why: string) => Object.entries(cases).find(([start]) => why.startsWith(start));

  it.each(RESTRICTED_IMPORTS.map((r) => [r.why, r] as const))("%s", (why, rule) => {
    const [, { line, admits }] = caseOf(why) ?? ["", { line: "", admits: [] }];
    expect(line, "a rule without a case here").not.toBe("");
    expect(write("sales/bus.ts", line)).toThrow(why);
    for (const file of admits) expect(write(file, line), file).not.toThrow();
    expect(admits.length).toBeGreaterThanOrEqual(rule.only.length > 1 ? rule.only.length : 1);
  });
});

describe("the database handle", () => {
  const opened = `export const x = ${ref(tsNamed("~/platform/store", "sqlOf"))};`;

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

  it("leaves the scopes to every module", () => {
    const line = 'import { type Db, tenantScope } from "../platform/store";';
    expect(write("sales/bus.ts", line)).not.toThrow();
  });
});

describe("an act whose gate queries", () => {
  const run = `export const x = ${ref(tsNamed("~/platform/gate", "gatedAsync"))};`;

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
      expect(write("sales/order.repository.ts", line), line).not.toThrow();
    }
  });

  it("may type the handle a module passes on", () => {
    expect(write("sales/bus.ts", 'import type * as schema from "./schema";')).not.toThrow();
    expect(write("sales/bus.ts", 'import { type A, type B } from "./schema";')).not.toThrow();
  });
});

describe("the modules not converted yet", async () => {
  const corpus = (name: string): string =>
    fs
      .readFileSync(path.resolve(__dirname, `../../fixtures/corpus/${name}.ddd`), "utf8")
      .replaceAll("__PLATFORM__", "node");
  // Between them these apps need every entry.
  const apps = await Promise.all(
    ["multitenancy", "tenant-links", "projection-aggregation", "audited"].map((name) =>
      generateSystemFiles(corpus(name)),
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
