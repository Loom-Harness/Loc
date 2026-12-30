// Holds D-STORES (docs/decisions/D-STORES.md).
// The node output map refuses a table, and the handle that queries it, outside a
// store module.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ref } from "../../../src/generator/_imports/symbol.js";
import { tsNamed } from "../../../src/generator/_imports/ts.js";
import { AMBIENT_READERS, ON_THE_BRIDGE } from "../../../src/generator/typescript/store-imports.js";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const write = (file: string, text: string) => () => new TsOutputMap("t").set(file, `${text}\n`);
const refused = /only a store module/;
const corpus = (name: string, platform = "node"): string =>
  fs
    .readFileSync(path.resolve(__dirname, `../../fixtures/corpus/${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", platform);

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

// The bridge stays for as long as this list has an entry, so nothing joins it without
// a reviewer seeing the number go up.
describe("the shrinking list of modules on the bridge", async () => {
  // Between them these apps need every entry.
  const apps = await Promise.all(
    [
      "audit-history-guarded",
      "read-audit",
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
      .filter(([, text]) =>
        /^} from "[^"]*\/ambient-work";$|^import .*\/ambient-work";$/m.test(text),
      )
      .map(([file]) => file.split("/").slice(1).join("/")),
  );

  it("is this long, and only gets shorter", () => {
    expect(ON_THE_BRIDGE).toHaveLength(2);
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

/** A deployable that signs callers in and publishes over a broker: the corpus has none. */
const SIGNED_IN_BROKER = `
system Acme {
  user { id: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order has crud {
        placed: bool
        operation place() { placed := true  emit OrderPlaced { order: id } }
      }
      published event OrderPlaced { order: Order id }
      channel Lifecycle { carries: OrderPlaced  delivery: queue  retention: work }
    }
  }
  storage primary { type: postgres }
  storage bus { type: rabbitmq }
  resource state { for: Orders, kind: state, use: primary }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable salesApi {
    platform: node  contexts: [Orders]  dataSources: [state]  channels: [lifecycleBus]
    port: 3000  auth: required  serves: none
  }
}
language Domain { term Order { plural: Orders } }`;

// What is left before a `with` block can stop opening the ambient frame.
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

describe("the shrinking list of modules that ask the ambient frame", async () => {
  const mikro = "node { persistence: mikroorm }";
  const apps = await Promise.all(
    [
      corpus("tenant-with"),
      corpus("tenant-closed"),
      corpus("provenance"),
      corpus("read-audit-dead-letter"),
      SIGNED_IN_BROKER,
      corpus("tenant-membership"),
      corpus("tenant-links-sharing", mikro),
      fs.readFileSync(path.resolve(__dirname, "../../behavioral/file-link.ddd"), "utf8"),
    ].map((model) => generateSystemFiles(model)),
  );
  const asking = apps.flatMap((files) =>
    [...files]
      .filter(([, text]) =>
        /^(?:import .*| {2})\b(?:requestContext|requireCurrentUser|currentEventOrigin)\b/m.test(
          text,
        ),
      )
      .map(([file]) => file.split("/").slice(1).join("/")),
  );

  it("is this long, and only gets shorter", () => {
    expect(AMBIENT_READERS).toHaveLength(1);
  });

  it.each(AMBIENT_READERS.map((m) => [String(m.file), m] as const))("%s still asks it", (_, m) => {
    expect(
      asking.some((file) => m.file.test(file)),
      `no app needs it: delete the entry for ${m.asks}`,
    ).toBe(true);
  });
});
