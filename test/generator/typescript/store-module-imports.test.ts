// Holds D-STORES (docs/decisions/D-STORES.md).
// The node output map refuses a table, and the handle that queries it, outside a
// store module.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";

const write = (file: string, text: string) => () => new TsOutputMap("t").set(file, `${text}\n`);
const refused = /only a store module/;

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
    const asks = 'import { assertPassed } from "../platform/gate";';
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

describe("the bridge for code without an entry", () => {
  it("opens a `work` for a generated test only", () => {
    const line = `const x = ${ref(tsNamed("~/platform/ambient-work", "ambientWork"))};`;
    expect(write("sales/order.test.ts", line)).not.toThrow();
    for (const file of ["sales/dispatch.ts", "sales/restock.workflow.ts", "host/scheduler.ts"])
      expect(write(file, line), file).toThrow(/takes the `work` of its entry/);
  });
});

describe("an address a client may have written", () => {
  it("is taken over by the wire form of an event alone, which every raise admits", () => {
    const dirs = ["src/generator/typescript", "src/platform/hono"];
    const takers = dirs
      .flatMap((dir) => fs.readdirSync(dir, { recursive: true }).map((f) => `${dir}/${f}`))
      .filter((f) => f.endsWith(".ts") && fs.readFileSync(f, "utf8").includes("ADMITTED_ADDRESS"));
    expect(takers.sort()).toEqual([
      "src/generator/typescript/event-wire.ts",
      "src/generator/typescript/repository-wire-builder.ts",
    ]);
  });
});
