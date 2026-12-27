// Translator-tooling round trips through the real CLI entry points:
//
//   - `sync` re-keys the source-language overrides and the parked-stale
//     sidecar with a rename, and leaves them alone on a step two contexts match;
//   - `extract` refuses a model with two systems, which would mix two trees;
//   - `export` carries the `.ddd` file:line of a page literal and of a
//     model-identity key (XLIFF `<context>` and PO `#:`);
//   - the catalog holds a `label(…)` that only an action body uses.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractProject } from "../../src/cli/i18n/extract.js";
import {
  runI18nExport,
  runI18nInit,
  runI18nStatus,
  runI18nSync,
} from "../../src/cli/i18n/index.js";
import { readNamespaceDir, writeNamespaceDir } from "../../src/cli/i18n/tree.js";
import { InvalidModelError } from "../../src/cli/project.js";
import { joinCatalog } from "../../src/i18n/namespace.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { asRoot } from "../_helpers/versioned.js";

const model = (opts: { order: string; migration?: string; page?: string }) =>
  bindUiApis(`
  system S {
    subdomain M {
      context Sales has handlers {
        aggregate ${opts.order} has crud { qty: int }
      }
    }
    api MApi has routes(of: M)
    ui WebApp has scaffold(subdomains: [M]) {
      ${opts.page ?? ""}
    }
    storage apiPg { type: postgres }
    resource apiSales { for: Sales, kind: state, use: apiPg }
    deployable api { platform: node, contexts: [Sales], dataSources: [apiSales], port: 3000, serves: MApi }
    deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
  }
  ${opts.migration ?? ""}
`);

let tmp: string;
let ddd: string;
let dir: string;
let logs: string[];
let exits: (number | undefined)[];

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-i18n-w5-"));
  ddd = path.join(tmp, "app.ddd");
  dir = path.join(tmp, "locales");
  logs = [];
  exits = [];
  vi.spyOn(console, "log").mockImplementation((...a) => void logs.push(a.join(" ")));
  vi.spyOn(console, "error").mockImplementation((...a) => void logs.push(a.join(" ")));
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    exits.push(code);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const write = (src: string) => fs.writeFileSync(ddd, asRoot(src));
const flat = (...parts: string[]) =>
  joinCatalog(readNamespaceDir<string>(path.join(dir, ...parts)) as never);

describe("ddd i18n sync - renames reach the overrides and the stale sidecar", () => {
  it("re-keys a source override and a parked translation with a declared rename", async () => {
    write(model({ order: "Order" }));
    await runI18nInit(ddd, "fr", { dir });
    // The translator rewords the English of one field and keeps a parked French
    // translation of it in the stale sidecar.
    writeNamespaceDir(path.join(dir, "en"), new Map([["Sales", { "Order.field.qty": "Amount" }]]));
    writeNamespaceDir(
      path.join(dir, ".sync", "stale", "fr"),
      new Map([["Sales", { "Order.field.qty": "Montant" }]]),
    );
    await runI18nSync(ddd, { dir });

    write(model({ order: "PurchaseOrder", migration: 'migration "m" { Order -> PurchaseOrder }' }));
    await runI18nStatus(ddd, { dir });
    expect(exits).toEqual([1]);
    expect(logs.join("\n")).toContain("override(s) to re-key");
    expect(logs.join("\n")).toContain("parked translation(s) to re-key");

    await runI18nSync(ddd, { dir });
    expect(flat("en")["Sales.PurchaseOrder.field.qty"]).toBe("Amount");
    expect(flat("en")["Sales.Order.field.qty"]).toBeUndefined();
    expect(flat(".sync", "stale", "fr")["Sales.PurchaseOrder.field.qty"]).toBe("Montant");
    expect(flat(".sync", "stale", "fr")["Sales.Order.field.qty"]).toBeUndefined();
    // The lock carries the override's text under the new key, so the next
    // `sync` sees no source change.
    expect(flat(".sync", "source.lock")["Sales.PurchaseOrder.field.qty"]).toBe("Amount");
  });

  it("carries nothing for an unqualified step that two contexts both satisfy", async () => {
    const two = (name: string, migration = "") =>
      bindUiApis(`
      system S {
        subdomain M {
          context Sales has handlers { aggregate ${name} { qty: int  invariant qtyBound: qty >= 0 } }
          context Billing has handlers { aggregate ${name} { qty: int  invariant qtyBound: qty >= 0 } }
        }
        storage pg { type: postgres }
        resource stSales { for: Sales, kind: state, use: pg }
        resource stBilling { for: Billing, kind: state, use: pg }
        deployable api { platform: node, contexts: [Sales], dataSources: [stSales], port: 3000, serves: none }
        deployable bill { platform: node, contexts: [Billing], dataSources: [stBilling], port: 3002, serves: none }
      }
      ${migration}`);
    write(two("Order"));
    await runI18nInit(ddd, "fr", { dir });
    writeNamespaceDir(
      path.join(dir, "fr"),
      new Map([
        ["Sales", { "Order.rule.qtyBound": "Bornee" }],
        ["Billing", { "Order.rule.qtyBound": "Bornee" }],
      ]),
    );
    await runI18nSync(ddd, { dir });
    expect(flat("fr")["Sales.Order.rule.qtyBound"]).toBe("Bornee");

    write(two("Invoice", 'migration "m" { Order -> Invoice }'));
    logs.length = 0;
    // the model refuses the step (`loom.migration-step-ambiguous`), so nothing
    // is re-keyed or dropped
    await expect(runI18nSync(ddd, { dir })).rejects.toThrow(InvalidModelError);
    expect(logs.join("\n")).toContain("loom.migration-step-ambiguous");
    expect(flat("fr")["Sales.Order.rule.qtyBound"]).toBe("Bornee");
    expect(flat("fr")["Billing.Order.rule.qtyBound"]).toBe("Bornee");
    expect(flat("fr")["Sales.Invoice.rule.qtyBound"]).toBeUndefined();
  });
});

describe("ddd i18n extract - one system", () => {
  // One translator tree holds one source language, and a project has one system.
  it("rejects a project with two systems", async () => {
    write(`
      system A { i18n { source: "en" } }
      system B { i18n { source: "de" } }
    `);
    await expect(extractProject(ddd, { dir })).rejects.toThrow(InvalidModelError);
    expect(logs.join("\n")).toContain("a project has exactly one");
  });
});

describe("ddd i18n export - source locations", () => {
  const page = `page Hello {
        route: "/hello"
        action done() { toast(label(Order)) }
        body: Stack { Heading { "Welcome aboard" }, Button { "Done", onClick: done } }
      }`;

  it("writes file:line for a page literal and a model-identity key", async () => {
    write(model({ order: "Order", page }));
    await runI18nInit(ddd, "fr", { dir });
    const lines = fs.readFileSync(ddd, "utf8").split("\n");
    const literalLine = lines.findIndex((l) => l.includes('Heading { "Welcome aboard" }')) + 1;
    const orderLine = lines.findIndex((l) => l.includes("aggregate Order")) + 1;

    await runI18nExport(ddd, { dir, locale: "fr", format: "xliff", out: path.join(tmp, "fr.xlf") });
    const xlf = fs.readFileSync(path.join(tmp, "fr.xlf"), "utf8");
    const unit = (id: string): string =>
      new RegExp(`<trans-unit id="${id.replace(/\./g, "\\.")}"[\\s\\S]*?</trans-unit>`).exec(
        xlf,
      )![0];
    const literalKey = /id="(WebApp\.page\.Hello\.heading\.[^"]+)"/.exec(xlf)![1]!;
    expect(unit(literalKey)).toContain('<context context-type="sourcefile">app.ddd</context>');
    expect(unit(literalKey)).toContain(
      `<context context-type="linenumber">${literalLine}</context>`,
    );
    expect(unit("Sales.Order.name.one")).toContain(
      `<context context-type="linenumber">${orderLine}</context>`,
    );

    await runI18nExport(ddd, { dir, locale: "fr", format: "po", out: path.join(tmp, "fr.po") });
    const po = fs.readFileSync(path.join(tmp, "fr.po"), "utf8");
    expect(po).toContain(`#: app.ddd:${literalLine}\n`);
    expect(po).toContain(`#: app.ddd:${orderLine}\n`);
  });
});

describe("ddd i18n extract - action bodies", () => {
  const plain = (action: string) =>
    bindUiApis(`
    system S {
      subdomain M { context Sales has handlers { aggregate Order has crud { qty: int } } }
      ui WebApp {
        page Hello {
          route: "/hello"
          ${action}
          body: Stack { Heading { "Hi" }, Button { "Go", onClick: done } }
        }
      }
      storage apiPg { type: postgres }
      resource apiSales { for: Sales, kind: state, use: apiPg }
      deployable api { platform: node, contexts: [Sales], dataSources: [apiSales], port: 3000, serves: none }
      deployable web { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }
    }`);

  it("catalogues a label(…) that only an action body uses", async () => {
    write(plain("action done() { toast(label(Order.qty)) }"));
    const { catalog } = await extractProject(ddd, { dir });
    expect(catalog["Sales.Order.field.qty"]).toBe("Qty");
  });

  it("has no such entry when no action names it", async () => {
    write(plain('action done() { toast("x") }'));
    const { catalog } = await extractProject(ddd, { dir });
    expect(catalog["Sales.Order.field.qty"]).toBeUndefined();
  });
});
