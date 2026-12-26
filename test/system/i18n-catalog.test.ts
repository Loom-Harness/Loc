// `contracts/messages.en.json` artifact (M-T1.11, i18n.md Phase 1).
//
// The source-language catalog is emitted for every system next to
// the OpenAPI documents.  These assert its presence, shape (flat, key-sorted JSON),
// content, and the empty-system baseline (`{}`).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";

const UI_SYSTEM = `
  system Shop {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { status: string }
      }
    }
    api SalesApi has routes(of: Sales)
    ui Web has pages(of: [SalesApi]), home {
      page Home { route: "/" body: Heading { "Storefront" } }
    }
    storage primary { type: postgres }
    resource salesState { for: Sales, kind: state, use: primary }
    deployable api {
      platform: node
      contexts: [Sales]
      dataSources: [salesState]
      serves: SalesApi
      port: 3000
    }
    deployable web {
      platform: web
      design: shadcn
      targets: api
      ui: Web { SalesApi: api }
      port: 3100
    }
  }
`;

const BACKEND_ONLY = `
  system Api {
    subdomain Sales {
      context Sales has handlers {
        aggregate Order is optimisticallyConcurrent, has crud { status: string }
      }
    }
    api SalesApi has routes(of: Sales)
    storage primary { type: postgres }
    resource salesState { for: Sales, kind: state, use: primary }
    deployable api {
      platform: node
      contexts: [Sales]
      dataSources: [salesState]
      serves: SalesApi
      port: 3000
    }
  }
`;

describe("contracts/messages.en.json catalog artifact", () => {
  it("is emitted with the scaffold's user-visible chrome", async () => {
    const files = await generateSystemFiles(withPlurals(UI_SYSTEM));
    const raw = files.get("contracts/messages.en.json");
    expect(raw).toBeDefined();
    const catalog = JSON.parse(raw!) as Record<string, string>;
    expect(Object.values(catalog)).toContain("Storefront");
    // The scaffold synthesises List/New/Detail pages with humanised chrome.
    expect(Object.values(catalog)).toContain("Orders");
    // Keys are `<Ui>.page.*` / `<Ui>.frame.*` / `<Ui>.menu.*` (authored), `<Ctx>.*` (model
    // identity text — `Sales.Order.name.other`), chrome.* (the always-rendered
    // app-shell chrome merged for an i18n-enabled system, M-T1.11) or pack.*
    // (the active design pack's DECLARED chrome, D-PACK-CHROME).  Exhaustive on
    // purpose — a stray namespace is a key no `ddd i18n sync` consumer knows how
    // to route.
    expect(catalog["Sales.Order.name.other"]).toBe("Orders");
    expect(
      Object.keys(catalog).every(
        (k) =>
          k.startsWith("Web.page.") ||
          k.startsWith("Web.frame.") ||
          k.startsWith("Web.menu.") ||
          k.startsWith("Sales.") ||
          k.startsWith("chrome.") ||
          k.startsWith("pack.") ||
          // the server-error codes a client localizes a refusal by
          k.startsWith("problem.") ||
          k.startsWith("field."),
      ),
    ).toBe(true);
    // The app-shell chrome rode in (404 + skip link).
    expect(catalog["chrome.notFound"]).toBe("Not found");
  });

  it("is a flat, key-sorted JSON object with a trailing newline", async () => {
    const files = await generateSystemFiles(withPlurals(UI_SYSTEM));
    const raw = files.get("contracts/messages.en.json")!;
    expect(raw.endsWith("}\n")).toBe(true);
    const keys = Object.keys(JSON.parse(raw) as Record<string, string>);
    expect(keys).toEqual([...keys].sort());
    // Flat map — every value is a string (no nesting).
    const values = Object.values(JSON.parse(raw) as Record<string, string>);
    expect(values.every((v) => typeof v === "string")).toBe(true);
  });

  it("is present and empty for a backend-only system", async () => {
    const files = await generateSystemFiles(withPlurals(BACKEND_ONLY));
    const raw = files.get("contracts/messages.en.json");
    expect(raw).toBeDefined();
    expect(JSON.parse(raw!)).toEqual({});
  });
});
