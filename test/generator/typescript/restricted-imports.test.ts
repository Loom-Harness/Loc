// The one table of who may import what (`restricted-imports.ts`): every rule
// refuses and admits, a restricted name has no other spelling, and no module
// hands one on. Holds D-NODE-WORK.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MODULE_BOUNDS,
  RESTRICTED_IMPORTS,
} from "../../../src/generator/typescript/restricted-imports.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const write = (file: string, text: string) => () => new TsOutputMap("t").set(file, `${text}\n`);
const corpus = (name: string): string =>
  fs
    .readFileSync(path.resolve(__dirname, `../../fixtures/corpus/${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", "node");

describe("the table", () => {
  // What each rule guards, and a module of every kind it admits.
  const cases: Readonly<Record<string, { line: string; admits: readonly string[] }>> = {
    "only a serializer module (`*.wire.ts`, `record-wires.ts`) marks": {
      line: 'import { wire } from "../platform/wire";',
      admits: ["sales/order.wire.ts", "sales/record-wires.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) opens": {
      line: 'import { sqlOf } from "../platform/store";',
      admits: ["sales/totals.store.ts", "sales/order.repository.ts"],
    },
    "only the request-key middleware": {
      line: 'import { answerReplay } from "../platform/wire";',
      admits: ["host/idempotency.ts"],
    },
    "only the files store": {
      line: 'import { release } from "../platform/wire";',
      admits: ["host/files.store.ts"],
    },
    "only a sign-in module (`platform/auth/`) redirects": {
      line: 'import { answerRedirect } from "../platform/wire";',
      admits: ["platform/auth/handshake.ts"],
    },
    "only a sign-in module (`platform/auth/`) answers": {
      line: 'import { answerAuthError } from "../platform/wire";',
      admits: ["platform/auth/handshake.ts"],
    },
    "only the host app refuses a probe": {
      line: 'import { answerProbeRefusal } from "../platform/wire";',
      admits: ["host/app.ts"],
    },
    "only the host app (`host/app.ts`, the metrics exposition) answers text": {
      line: 'import { answerText } from "../platform/wire";',
      admits: ["host/app.ts"],
    },
    "only the request-key store": {
      line: 'import { storedAnswer } from "../platform/wire";',
      admits: ["platform/idempotency.store.ts"],
    },
    "only a gates module (`*.gates.ts`) acts": {
      line: 'import { gatedAsync } from "../platform/gate";',
      admits: ["sales/order.gates.ts"],
    },
    "only a gates module (`*.gates.ts`) and a store module": {
      line: 'import { instanceOf } from "../platform/gate";',
      admits: ["sales/order.gates.ts", "sales/order.repository.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) loads": {
      line: 'import { asLoaded } from "../platform/gate";',
      admits: ["sales/order.repository.ts"],
    },
    "only `platform/auth/callers.ts` says": {
      line: 'import { reactionScope } from "../platform/store";',
      admits: ["platform/auth/callers.ts"],
    },
    "only a module that starts work opens a store": {
      line: 'import { type Db, systemScope } from "../platform/store";',
      admits: ["host/scheduler.ts"],
    },
    "only a dispatcher of events": {
      line: 'import { reacting } from "../host/reactions";',
      admits: ["host/workflows.ts", "host/projections.ts"],
    },
    "only a module that starts work names": {
      line: 'import { reactionTo } from "../platform/auth/callers";',
      admits: ["host/scheduler.ts"],
    },
    "the frame is the log's": {
      line: 'import { requestContext } from "../platform/obs/als";',
      admits: ["platform/auth/middleware.ts", "platform/obs/command.ts"],
    },
    "only a body with a `with` block": {
      line: 'import { inTenant } from "../platform/auth/callers";',
      admits: ["sales/dispatch.ts", "sales/restock.workflow.ts"],
    },
    "only the entry of a generated test": {
      line: 'import { principalOf } from "../platform/auth/middleware";',
      admits: ["test/work.ts"],
    },
    "only `platform/auth/callers.ts`, and": {
      line: 'import { systemPrincipalFor } from "../platform/auth/middleware";',
      admits: ["platform/auth/callers.ts", "host/seed.ts"],
    },
    "only a module that starts work opens a `work`": {
      line: 'import { type Work, withWork } from "../platform/work";',
      admits: ["host/app.ts"],
    },
    "only `platform/caller-lookups.ts` says": {
      line: 'import { bindCallerLookups } from "../platform/auth/callers";',
      admits: ["platform/caller-lookups.ts"],
    },
    "only a store, or the recorder of a context's reads": {
      line: 'import { systemFor } from "../platform/auth/callers";',
      admits: ["sales/order.repository.ts", "sales/history.store.ts", "sales/read-recorder.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) takes the whole": {
      line: 'import { own } from "../platform/work";',
      admits: ["sales/order.repository.ts"],
    },
    "only a gates module (`*.gates.ts`) opens a store": {
      line: 'import { storeWork } from "../platform/work";',
      admits: ["sales/order.gates.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) keeps rows": {
      line: 'import { asRead, keepLoaded, keepSaved, keptBelow, removeAsRead, updateRoot } from "../platform/kept-rows";',
      admits: ["sales/order.repository.ts"],
    },
    "only `platform/kept-rows.ts` keeps rows": {
      line: 'import { endsWithBody, keep, kept } from "~/platform/work";',
      admits: ["platform/kept-rows.ts"],
    },
    "only what acts on a row says": {
      line: 'import { judgedByLists } from "../platform/gate";',
      admits: ["sales/order.gates.ts", "sales/dispatch.ts"],
    },
    "only a workflow says that it decided": {
      line: 'import { sendsByLists } from "../platform/kept-rows";',
      admits: ["sales/ship.workflow.ts"],
    },
    "only what writes a row knows": {
      line: 'import { LostRow } from "../platform/gate";',
      admits: ["sales/order.repository.ts", "platform/kept-rows.ts"],
    },
    "only `platform/kept-rows.ts` says": {
      line: 'import { noteRead, readOf, wasJudgedByLists } from "../platform/gate";',
      admits: ["platform/kept-rows.ts"],
    },
    "only a gates module (`*.gates.ts`) says": {
      line: 'import { refusedTo } from "../platform/refused-params";',
      admits: ["sales/order.gates.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) reads": {
      line: 'import { payloadFor } from "../platform/masked-payload";',
      admits: ["sales/deadLetter.repository.ts"],
    },
    "only a serializer module (`*.wire.ts`) records": {
      line: 'import { viewerOf } from "../platform/masked-payload";',
      admits: ["sales/deadLetter.wire.ts"],
    },
    "only `platform/gate.ts` runs a step": {
      line: 'import { afterwards } from "../platform/work";',
      admits: ["platform/gate.ts"],
    },
    "only `platform/gate.ts` hears": {
      line: 'import { onUndone } from "~/platform/work";',
      admits: ["platform/gate.ts"],
    },
    "only the by-id cache": {
      line: 'import { onceSettled } from "~/platform/gate";',
      admits: ["platform/cache/by-id-cache.ts"],
    },
    "a module takes the `work` of its entry": {
      line: 'import { testing } from "../test/work";',
      admits: ["sales/order.test.ts"],
    },
    "only a store module (`*.store.ts`, `*.repository.ts`) names": {
      line: 'import { orders } from "../sales/schema";',
      admits: [
        "sales/order.repository.ts",
        "sales/read-scopes.ts",
        "host/index.ts",
        "sales/order.test.ts",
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

// Each of these is handed its caller: the frame it stood in may name somebody else.
describe("a module that is handed its caller", () => {
  it.each([
    "sales/order.ts",
    "sales/schema.ts",
    "sales/read-scopes.ts",
    "sales/audit-stamp.ts",
    "sales/history.store.ts",
    "sales/order.repository.ts",
    "sales/deadLetter.wire.ts",
    "host/entities.ts",
    "platform/audit/actors.store.ts",
    "platform/partners.store.ts",
    "platform/memberships.store.ts",
  ])("%s does not ask the frame", (file) => {
    for (const line of [
      'import { requestContext } from "~/platform/obs/als";',
      'import { requestContextStore } from "~/platform/obs/als";',
    ])
      expect(write(file, line), line).toThrow(/the caller stands on the `work`/);
  });
});

describe("the bounds of a module", () => {
  const cases: Readonly<Record<string, { line: string; bound: string; free: string }>> = {
    "a repository answers rows": {
      line: 'import { orderWire } from "./order.wire";',
      bound: "sales/order.repository.ts",
      free: "sales/dispatch.ts",
    },
    "a route reaches a context": {
      line: 'import { OrderRepository } from "../sales/order.repository";',
      bound: "sales-api/routes.ts",
      free: "sales/dispatch.ts",
    },
    "a workflow's body lives in its context": {
      line: 'import { dispatchPlaceOrder } from "../sales/dispatch";',
      bound: "host/workflows.ts",
      free: "sales/restock.workflow.ts",
    },
  };

  it.each(MODULE_BOUNDS.map((b) => b.why))("%s", (why) => {
    const found = Object.entries(cases).find(([start]) => why.startsWith(start))?.[1];
    expect(found, "a bound without a case here").toBeDefined();
    expect(write(found!.bound, found!.line)).toThrow(why);
    expect(write(found!.free, found!.line)).not.toThrow();
  });
});

describe("a generated test", () => {
  // It runs as the user it names; any other caller would be a way around a gate.
  it.each([
    'import { systemScope } from "../platform/store";',
    'import { principalScope } from "../platform/store";',
    'import { reactionTo } from "../platform/auth/callers";',
    'import { systemFor } from "../platform/auth/callers";',
    'import { withWork } from "../platform/work";',
  ])("makes no caller: %s", (line) => {
    expect(write("sales/order.test.ts", line)).toThrow();
  });
});

describe("an api unit", () => {
  it.each([
    'import { OrderRepository } from "../sales/order.repository";',
    'import type { OrderRepositoryPort } from "../sales/repository-ports";',
    'import { orders } from "../sales/schema";',
    'import { Order } from "../sales/order";',
    'import { placeOrderImpl } from "../sales/place-order-handler-impl";',
    'import * as services from "../sales/services";',
    'import * as schema from "../host/schema";',
  ])("does not reach inside a context: %s", (line) => {
    for (const file of ["sales-api/routes.ts", "sales-api/order.routes.ts"])
      expect(write(file, line), file).toThrow(/a route reaches a context through its entries/);
  });

  it.each([
    'import { dispatchPlaceOrder, pageListOrders } from "../sales/dispatch";',
    'import { readVehiclePage } from "../sales/vehicle.query";',
    'import { readOrderHistory } from "../sales/order.history.query";',
    'import { orderWire } from "../sales/order.wire";',
    'import { OrderId } from "../sales/public";',
    'import { readTotalsPage } from "../host/projections";',
    'import { OrderResponse } from "./order.routes";',
    'import { AggregateNotFoundError } from "../kernel/errors";',
  ])("enters it where the context lets it: %s", (line) => {
    expect(write("sales-api/routes.ts", line)).not.toThrow();
  });
});

describe("a repository", () => {
  // A method that serialized a row could hand it out without the caller its mask asks for.
  it("imports no serializer of its aggregate", () => {
    const line = 'import { orderSnapshot } from "./order.wire";';
    expect(write("sales/order.repository.ts", line)).toThrow(/a repository answers rows/);
  });

  it("still marks a page of its stream", () => {
    const line = 'import { orderEventWire } from "./order.events.wire";';
    expect(write("sales/order.repository.ts", line)).not.toThrow();
  });
});

describe("a door that takes any string", () => {
  // A context's api unit and its hand-written handlers reach the caller with
  // rows; neither may hand a string past the serializers.
  it.each([
    "answerText",
    "answerAuthError",
    "answerRedirect",
    "answerProbeRefusal",
  ])("%s is not importable by a context's api unit or handler module", (name) => {
    const line = `import { ${name} } from "../platform/wire";`;
    for (const file of [
      "sales-api/order.routes.ts",
      "sales-api/routes.ts",
      "sales/place-order-handler-impl.ts",
    ])
      expect(write(file, line), file).toThrow(/^internal: .* imports/);
  });
});

describe("a restricted name", () => {
  it.each([
    ['import { wire } from "../platform/wire.js";'],
    ['import { wire } from "../platform/wire.ts";'],
    ["import { wire } from '../platform/wire';"],
    ['import {\n  wire,\n} from "../platform/wire";'],
    ['import { wire as w } from "../platform/wire";'],
    ['import * as kit from "../platform/wire";'],
    ['import { wire } from "./../platform/./wire";'],
    ['const { wire } = await import("../platform/wire");'],
    ["const { wire } = await import(`../platform/wire`);"],
    ['const { wire } = require("../platform/wire");'],
    ['import kit = require("../platform/wire");'],
    ['export { wire } from "../platform/wire";'],
    ['export * from "../platform/wire";'],
    ['const a = 1; import { wire } from "../platform/wire";'],
    ['import { /* the mark */ wire } from "../platform/wire";'],
    ['import /* " */ { wire } from "../platform/wire";'],
    ['import {\n  // the mark\n  wire,\n} from "../platform/wire";'],
  ])("arrives by no other spelling: %s", (line) => {
    expect(write("sales/bus.ts", line)).toThrow(/only a serializer module/);
  });

  it("arrives by no path the scan cannot read", () => {
    expect(write("sales/bus.ts", "const m = await import(path);")).toThrow(/path is computed/);
    expect(write("sales/bus.ts", "const m = require(path);")).toThrow(/path is computed/);
    const made =
      'import { createRequire } from "node:module";\nconst { wire } = createRequire(import.meta.url)("../platform/wire");';
    expect(write("sales/bus.ts", made)).toThrow(/path is computed/);
  });

  it.each([
    ["  public import(code: string): void {}"],
    ["    async import(_import) {\n    },"],
    ["  public require(): void {}"],
    ["order.import(code);"],
    ["export function require(n: number) {}\nexport function twice(n: number) { require(n); }"],
  ])("does not stop a model that names an operation so: %s", (text) => {
    expect(write("sales/order.ts", text)).not.toThrow();
  });

  it("has no alias in the generated project: no tsconfig path, no package of its own", async () => {
    const files = await generateSystemFiles(corpus("multitenancy"));
    const json = (name: string) =>
      [...files].filter(([p]) => p.endsWith(`/${name}`)).map(([, t]) => JSON.parse(t));
    const configs = json("tsconfig.json").filter((c) => c.compilerOptions?.erasableSyntaxOnly);
    expect(configs.length).toBeGreaterThan(0);
    for (const { compilerOptions: o, extends: base } of configs)
      expect([o.paths, o.baseUrl, o.rootDirs, base]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
    for (const p of json("package.json"))
      expect([p.imports, p.exports, p.workspaces]).toEqual([undefined, undefined, undefined]);
  });

  it.each([
    ["re-exports it", 'export { wire } from "../platform/wire";'],
    ["re-exports everything", 'export * from "../platform/wire";'],
    ["re-exports the namespace", 'export * as kit from "../platform/wire";'],
    ["exports what it imported", 'import { wire } from "../platform/wire";\nexport { wire };'],
    ["exports it renamed", 'import { wire as w } from "../platform/wire";\nexport { w as mark };'],
    ["exports the namespace", 'import * as kit from "../platform/wire";\nexport { kit };'],
    ["exports it as default", 'import { wire } from "../platform/wire";\nexport default wire;'],
    ["exports an alias", 'import { wire } from "../platform/wire";\nexport const mark = wire;'],
  ])("is not handed on by a module that may import it: %s", (_what, text) => {
    expect(write("sales/order.wire.ts", text)).toThrow(/hands '.*' from 'platform\/wire' on/);
  });

  it("may be used, and its results exported, by a module that may import it", () => {
    const text =
      'import { wire } from "../platform/wire";\nexport const row = wire({ a: 1 });\nexport { type Wire } from "../platform/wire";';
    expect(write("sales/order.wire.ts", text)).not.toThrow();
  });

  it.each([
    ["sales/order.store.ts", 'import { systemScope } from "./../platform/store";', /starts work/],
    ["host/scheduler.ts", 'import { reactionScope } from "../platform/store";', /which user/],
    ["host/projections.ts", 'import { orders } from "../sales/schema";', /names a table/],
    ["sales/bus.ts", 'export { requestCaller } from "../platform/auth/callers";', /starts work/],
  ])("opens one door only: %s", (file, line, why) => {
    expect(write(file, line)).toThrow(why);
  });

  it("is not a type, nor the work a route is handed", () => {
    for (const line of [
      'import type { Caller } from "../platform/store";',
      'import type { Work } from "../platform/work";',
      'import { requestWork } from "../platform/auth/callers";',
    ])
      expect(write("sales/bus.ts", line), line).not.toThrow();
  });

  it("is a table: handed on by the barrels of the tables only", () => {
    const line = 'export * from "../sales/schema";';
    expect(write("host/schema.ts", line)).not.toThrow();
    for (const file of ["sales/order.repository.ts", "host/index.ts"])
      expect(write(file, line), file).toThrow(/hands '\*' from 'sales\/schema' on/);
  });
});
