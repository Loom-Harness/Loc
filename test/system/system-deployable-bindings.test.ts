import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  deployableContexts,
  deployableServes,
  deployableTargets,
  deployableUi,
  setDeployableContexts,
  setDeployableServes,
  setDeployableTargets,
  setDeployableUi,
} from "../../web/src/builder/system/deployable-bindings.js";
import { parseRaw } from "../_helpers/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const acme = readFileSync(path.join(here, "..", "..", "examples", "acme.ddd"), "utf8");
function deployable(name: string): { $type: string } {
  const m = parseRaw(acme);
  for (const n of (function* walk(x: { $type: string }): Generator<{ $type: string }> {
    yield x;
    for (const v of Object.values(x)) {
      if (Array.isArray(v))
        for (const c of v)
          if (c && typeof c === "object" && "$type" in c) yield* walk(c);
          else if (v && typeof v === "object" && "$type" in v) yield* walk(v as { $type: string });
    }
  })(m)) {
    if (n.$type === "Deployable" && (n as { name?: string }).name === name) return n;
  }
  throw new Error(`no deployable ${name}`);
}

describe("System builder — deployable bindings", () => {
  it("reads contexts / serves / targets / ui", () => {
    expect(deployableContexts(deployable("api"))).toEqual(["Products", "Orders", "Customers"]);
    expect(deployableServes(deployable("api"))).toEqual([
      "CatalogApi",
      "SalesApi",
      "CustomerMgmtApi",
    ]);
    expect(deployableTargets(deployable("webApp"))).toBe("api");
    expect(deployableUi(deployable("webApp"))).toBe("WebApp");
    expect(deployableUi(deployable("api"))).toBeNull();
  });

  it("edits the context set", () => {
    const out = setDeployableContexts(acme, "api", ["Products", "Customers", "Orders"])!;
    expect(out).toMatch(/contexts:\s*\[Products,\s*Customers,\s*Orders\]/);
    expect(setDeployableContexts(acme, "api", ["Products"])).toMatch(/contexts:\s*\[Products\]/);
  });

  it("edits serves and targets", () => {
    expect(setDeployableServes(acme, "api", ["CatalogApi"])).toMatch(/serves: \[CatalogApi\]/);
    expect(setDeployableTargets(acme, "webApp", "billingApi")).toMatch(
      /targets: billingApi[\s\S]*ui: WebApp \{ CatalogApi: billingApi/,
    );
  });

  it("sets a ui binding", () => {
    expect(setDeployableUi(acme, "api", "WebApp")).toMatch(/ui: WebApp \{ CatalogApi: api/);
  });

  it("returns null for an unknown deployable", () => {
    expect(setDeployableTargets(acme, "nope", "api")).toBeNull();
  });
});
