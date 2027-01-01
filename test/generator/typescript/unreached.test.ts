// What a node project ships is what something in it reaches: `unreachedModules`
// names the rest, and the generator leaves it out.  Absence and wiring, which no
// booted tier observes: an app with a file too many runs the same.
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";
import {
  dropUnreached,
  offeredToHandWritten,
  unreachedModules,
} from "../../../src/generator/typescript/unreached.js";
import { containsHatchTag, hatchStub } from "../../../src/util/hatch.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const app = (more: Record<string, string> = {}): Map<string, string> =>
  new Map(
    Object.entries({
      "package.json": '{"scripts":{"dev":"tsx host/index.ts","db:migrate":"tsx platform/cli.ts"}}',
      "drizzle.config.ts": 'export default { schema: "./host/schema.ts" };',
      "host/index.ts": 'import { boot } from "./boot";\nimport "../platform/setup";\nboot();',
      "host/boot.ts": 'export const boot = async () => (await import("../sales/order")).order;',
      "host/schema.ts": 'export * from "../sales/schema";',
      "platform/setup.ts": "",
      "platform/cli.ts": 'import type { Row } from "./rows.ts";\nexport type { Row };',
      "platform/rows.ts": "export type Row = object;",
      "sales/order.ts": "export const order = 1;",
      "sales/schema.ts": "export {};",
      ...more,
    }),
  );

describe("the modules nothing reaches", () => {
  it("follows scripts, tool configs, static, dynamic, type and side-effect imports", () => {
    expect(unreachedModules(app())).toEqual([]);
  });

  it("names a planted module, and one that only it reaches", () => {
    expect(
      unreachedModules(
        app({
          "platform/spare.ts": 'export { more } from "./spare-more";',
          "platform/spare-more.ts": "export const more = 1;",
        }),
      ),
    ).toEqual(["platform/spare.ts", "platform/spare-more.ts"]);
  });

  it("keeps what a test reads", () => {
    const files = app({
      "sales/order.test.ts": 'import { price } from "./price";',
      "sales/price.ts": "export const price = 1;",
    });
    expect(unreachedModules(files)).toEqual([]);
  });

  it("keeps what the model declares and nothing uses, and what that reads", () => {
    const files = app({
      "sales/crate.repository.ts": 'import { proposed } from "../platform/batch";',
      "platform/batch.ts": "export const proposed = 1;",
      "sales/services.ts": "export const Pricing = {};",
      "sales/value-objects.ts": "export class Money {}",
      "platform/resources/api-clients.ts": "export const yard = {};",
      "billing/value-objects.ts": 'export * from "../sales/value-objects";',
      "billing/services.ts": "export {};",
    });
    expect(unreachedModules(files)).toEqual(["billing/value-objects.ts", "billing/services.ts"]);
  });

  const offered = {
    "platform/fetch-outside.ts": "export const fetchOutside = fetch;",
    "sales/repository-ports.ts": "export type OrderRepository = object;",
    "platform/batch.ts": "export const proposed = 1;",
  };

  it("keeps what the docs offer to a hand-written file where the project has one", () => {
    const hand = { "sales/ship.impl.ts": hatchStub("export {};", "Sales.Ship") };
    expect(unreachedModules(app(offered))).toEqual(Object.keys(offered));
    expect(unreachedModules(app({ ...offered, ...hand }))).toEqual(["platform/batch.ts"]);
  });

  it("leaves out an offered module that exports nothing, and what the docs do not offer", () => {
    const loose = {
      "billing/value-objects.ts": "export {};",
      "sales/value-objects.ts": 'export * from "../billing/value-objects";',
      "sales/public.ts": 'export { OrderId } from "./ids";',
    };
    const hand = { "sales/ship.impl.ts": hatchStub("export {};", "Sales.Ship") };
    expect(unreachedModules(app({ ...loose, ...hand }))).toEqual(Object.keys(loose));
  });

  // The docs are what a user copies an import from: one that is not on the
  // list would name a module the project may have left out.
  it("offers every shared module the docs show a hand-written node file importing", () => {
    const text = ["extern", "resources", "observability", "workflow"]
      .map((name) => fs.readFileSync(`docs/${name}.md`, "utf8"))
      .join("\n");
    const shown = [...text.matchAll(/from "\.\.\/((?:platform|kernel)\/[\w./-]+?)(?:\.js)?"/g)];
    const modules = [...new Set(shown.map((m) => `${m[1]}.ts`))];
    expect(modules).toContain("platform/fetch-outside.ts");
    expect(modules.filter((m) => !offeredToHandWritten(m))).toEqual([]);
  });
});

describe("the helpers of a project", () => {
  const KIT = `// The kit.
import { hash, salt } from "./crypto";
import { text } from "./text";

/** Counts them. */
const seen = new Map<string, number>();

/** Signs it, not \`check\`. */
export function sign(value: string): string {
  return \`${"$"}{hash(value)} check\`;
}

/** Checks a signature. */
export function check(value: string): boolean {
  return seen.has(salt(text(value)));
}
`;
  const project = (more: Record<string, string> = {}) => {
    const out = new TsOutputMap("test");
    const files = app({
      "platform/kit.ts": KIT,
      "platform/crypto.ts": "export const hash = String;\nexport const salt = String;\n",
      "platform/text.ts": "export const text = String;\n",
      "platform/obs/metrics.ts": "export const spareTotal = new Counter();\n",
      "platform/setup.ts": 'import "./obs/metrics";\nsetUp();\n',
      "sales/order.ts":
        'import { sign } from "../platform/kit";\n\nexport const order = sign("check");\n',
      ...more,
    });
    for (const [path, text] of files) out.set(path, text);
    return out;
  };

  it("are the ones something reads, with the imports they need", () => {
    const out = project();
    expect(dropUnreached(out)).toEqual(["platform/text.ts"]);
    expect(out.get("platform/kit.ts")).toBe(`// The kit.
import { hash } from "./crypto";

/** Signs it, not \`check\`. */
export function sign(value: string): string {
  return \`${"$"}{hash(value)} check\`;
}
`);
    expect(out.get("platform/crypto.ts")).toBe("export const hash = String;\n");
  });

  it("keep a metric nobody counts in, which is served all the same", () => {
    const out = project();
    dropUnreached(out);
    expect(out.get("platform/obs/metrics.ts")).toContain("spareTotal");
  });

  it("stay whole in a module the docs offer to a hand-written file", () => {
    const work = "export const mine = 1;\n\nexport const yours = 2;\n";
    const more = {
      "platform/work.ts": work,
      "sales/schema.ts": 'import { mine } from "../platform/work";\nmine;\n',
    };
    const hand = { "sales/ship.impl.ts": hatchStub("export {};", "Sales.Ship") };
    const [without, withHand] = [project(more), project({ ...more, ...hand })];
    dropUnreached(without);
    dropUnreached(withHand);
    expect(without.get("platform/work.ts")).toBe("export const mine = 1;\n");
    expect(withHand.get("platform/work.ts")).toBe(work);
  });

  it("all stay for a test that calls them, in the modules something reaches", () => {
    const out = project();
    expect(dropUnreached(out, true)).toEqual([]);
    expect(out.get("platform/kit.ts")).toContain("export function check(");
    expect(out.has("platform/text.ts")).toBe(true);
  });
});

describe("a generated project", () => {
  it.each([
    "ports",
    "extern-handler-contracts",
  ])("%s keeps every module its hand-written files are offered", async (name) => {
    const src = fs
      .readFileSync(`test/fixtures/corpus/${name}.ddd`, "utf8")
      .replaceAll("__PLATFORM__", "node");
    const files = await generateSystemFiles(src);
    expect([...files.values()].some(containsHatchTag), "a hatch tag left generation").toBe(false);
    for (const kept of ["ids.ts", "repository-ports.ts"])
      expect(
        [...files.keys()].some((p) => p.split("/").length === 3 && p.endsWith(`/${kept}`)),
        kept,
      ).toBe(true);
    expect([...files.keys()].filter((p) => p.endsWith("/host/repository-ports.ts"))).toEqual([]);
    const als = [...files].find(([p]) => p.endsWith("/platform/obs/als.ts"))?.[1];
    expect(als, "docs/extern.md allows it").toContain("export function requestLog(");
  });
});
