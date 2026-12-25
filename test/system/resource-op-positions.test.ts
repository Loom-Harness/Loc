// Position × backend census for resource operations (M-T9.80).
//
// `RESOURCE_OP_SITES` (`src/ir/validate/checks/resource-op-positions.ts`) is
// the ONE list of where a resource-op (`salesFiles.get(k)`) may appear, keyed
// by the expression-site ids `forEachContextExpr` reports.  The placement gate
// reads it, and this census reads it too:
//
//   - every LEGAL site has a case here, and that case generates on all five
//     backends without a throw and (node / python) with the helper imported
//     into the file that calls it — so declaring a site legal is a claim this
//     file proves, not one the table can make on its own;
//   - every OWNED site has a case its owning check refuses;
//   - the refused cases (the census sites that once crashed codegen, plus the
//     source-reachable neighbours) are refused with the site's own wording;
//   - a site the table does not name is refused (fail-closed), and the table
//     names no site the model walk does not know.
//
// Each case also checks that its resource-op is reached through the site it is
// filed under, so a case cannot silently drift to proving a different position.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { BoundedContextIR } from "../../src/ir/types/loom-ir.js";
import { forEachContextExpr, SITES } from "../../src/ir/util/model-exprs.js";
import {
  RESOURCE_OP_SITES,
  resourceOpSitePolicy,
} from "../../src/ir/validate/checks/resource-op-positions.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const BACKENDS = ["node", "python", "java", "dotnet", "elixir"] as const;

/** One `Sales` context with an objectStore resource `salesFiles`. */
const wrap = (ctxBody: string, platform: string, apiBody = ""): string => `
system RP {
  subdomain D {
    context Sales has handlers {
      aggregate Order has crud {
        name: string
        operation place() { emit OrderPlaced { orderRef: id, label: name } }
      }
      criterion OrdersByName(name: string) of Order = this.name == name
      event OrderPlaced { orderRef: Order id  label: string }
      ${ctxBody}
    }
  }
  api A has routes(of: D)${apiBody ? ` {\n${apiBody}\n  }` : ""}
  storage pg { type: postgres }
  storage files { type: s3, config: { bucket: "app-files" } }
  resource salesState { for: Sales, kind: state, use: pg }
  resource salesFiles { for: Sales, kind: objectStore, use: files }
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Sales]
    dataSources: [salesState, salesFiles]
    serves: A
    port: 4000
  }
}`;

interface Case {
  body: string;
  api?: string;
}

/** A case per LEGAL and OWNED site — required (asserted below). */
const POSITIVE_CASES: Record<string, Case> = {
  "WorkflowIR.statements": {
    body: `workflow keep { create(name: string) { salesFiles.put("k/" + name, name) } }`,
  },
  // An EVENT-triggered starter — rendered by each backend's dispatcher, not
  // its workflow service, so it is its own position.
  "CreateIR.statements": {
    body: `workflow track {
      orderRef: Order id
      create(e: OrderPlaced) by e.orderRef {
        orderRef := e.orderRef
        salesFiles.put("k/" + e.label, e.label)
      }
    }`,
  },
  "OnIR.statements": {
    body: `workflow track {
      orderRef: Order id
      create(e: OrderPlaced) by e.orderRef { orderRef := e.orderRef }
      on(e: OrderPlaced) by e.orderRef { salesFiles.put("k/" + e.label, e.label) }
    }`,
  },
  "CommandHandlerIR.statements": {
    body: `command Stash { name: string }  commandHandler Stash(cmd: Stash): int {
      let matches = Order.all(OrdersByName(cmd.name))
      salesFiles.put("k/" + cmd.name, cmd.name)
      return matches.count
    }`,
    api: `route POST "/stash/{name}" send Sales.Stash`,
  },
  "QueryHandlerIR.statements": {
    body: `query Peek { name: string }  queryHandler Peek(q: Peek): int {
      let matches = Order.all(OrdersByName(q.name))
      let blob = salesFiles.get("k/" + q.name)
      return matches.count
    }`,
    api: `route GET "/peek/{name}" send Sales.Peek`,
  },
  // OWNED by loom.projection-fold-impure — the census repro.
  "ProjectionOnIR.statements": {
    body: `projection Overview keyed by orderRef {
      orderRef: Order id
      blob: json?
      on(e: OrderPlaced) { blob := salesFiles.get("x") }
    }`,
  },
};

/** Refused positions with a source spelling — the census repros first. */
const REFUSED_CASES: Record<string, Case> = {
  // A workflow `function` — the .NET census repro.
  "FunctionBodyIR.expr": {
    body: `workflow archive {
      function peek(k: string): string = salesFiles.get(k)
      create(name: string) { let x = peek(name) }
    }`,
  },
  "FunctionBodyIR.stmts": {
    body: `workflow archive {
      function peek(k: string): string { let v = salesFiles.get(k)  return v }
      create(name: string) { let x = peek(name) }
    }`,
  },
  "OperationIR.statements": {
    body: `aggregate Box { label: string  operation stash() { salesFiles.put("k", this.label) } }
     `,
  },
  "DerivedIR.expr": {
    body: `aggregate Box { label: string  derived url: string = salesFiles.signedUrl(this.label) }
     `,
  },
  "InvariantIR.expr": {
    body: `aggregate Box { label: string  invariant salesFiles.list("k").count == 0 }
     `,
  },
  "DomainServiceOperationIR.body": {
    body: `domainService Archiver {
      operation stash(name: string): bool { let existing = salesFiles.list("k/" + name)  return true }
    }`,
  },
  "CommandHandlerIR.returnValue": {
    body: `command Stash { name: string }  commandHandler Stash(cmd: Stash): json? {
      let matches = Order.all(OrdersByName(cmd.name))
      return salesFiles.get("k/" + cmd.name)
    }`,
    api: `route POST "/stash/{name}" send Sales.Stash`,
  },
};

async function enriched(src: string) {
  const { model, errors } = await parseString(src);
  if (errors.length) throw new Error(`parse errors:\n${errors.join("\n")}`);
  return enrichLoomModel(lowerModel(model));
}

function salesContext(m: Awaited<ReturnType<typeof enriched>>): BoundedContextIR {
  return m.systems[0]!.subdomains[0]!.contexts[0]!;
}

/** The sites through which the case model's resource-ops are reached. */
function resourceOpSites(ctx: BoundedContextIR): Set<string> {
  const sites = new Set<string>();
  forEachContextExpr(ctx, ({ expr, site }) => {
    if (expr.kind === "call" && expr.callKind === "resource-op") sites.add(site);
  });
  return sites;
}

async function diagnose(c: Case) {
  const m = await enriched(wrap(c.body, "node", c.api));
  return { sites: resourceOpSites(salesContext(m)), diags: validateLoomModel(m) };
}

describe("RESOURCE_OP_SITES — the declared position list", () => {
  it("names only sites the model-expression walk knows", () => {
    const stale = Object.keys(RESOURCE_OP_SITES).filter((s) => !SITES.visited.has(s));
    expect(stale).toEqual([]);
  });

  it("refuses a site it does not name (fail-closed)", () => {
    expect(resourceOpSitePolicy("NewThingIR.expr").verdict).toBe("refused");
  });

  it("every legal and owned site has a census case, and nothing else does", () => {
    const needCase = Object.entries(RESOURCE_OP_SITES)
      .filter(([, p]) => p.verdict !== "refused")
      .map(([s]) => s)
      .sort();
    expect(Object.keys(POSITIVE_CASES).sort()).toEqual(needCase);
  });

  it("every refused case is filed under a refused site", () => {
    for (const site of Object.keys(REFUSED_CASES)) {
      expect(resourceOpSitePolicy(site).verdict, site).toBe("refused");
    }
  });
});

describe("each case reaches its resource-op through the site it is filed under", () => {
  for (const [site, c] of Object.entries({ ...POSITIVE_CASES, ...REFUSED_CASES })) {
    it(site, async () => {
      const { sites } = await diagnose(c);
      expect([...sites]).toContain(site);
    });
  }
});

describe("refused positions fire their declared code", () => {
  for (const [site, c] of Object.entries(REFUSED_CASES)) {
    it(site, async () => {
      const policy = resourceOpSitePolicy(site);
      if (policy.verdict !== "refused") throw new Error("unreachable");
      const d = (await diagnose(c)).diags.find(
        (x) => x.code === "loom.resource-op-outside-workflow",
      );
      expect(d?.severity).toBe("error");
      expect(d?.message).toContain(`(${policy.what})`);
    });
  }

  for (const [site, c] of Object.entries(POSITIVE_CASES)) {
    const policy = RESOURCE_OP_SITES[site]!;
    if (policy.verdict !== "owned") continue;
    it(`${site} (owned by ${policy.code})`, async () => {
      const { diags } = await diagnose(c);
      expect(diags.map((d) => d.code)).toContain(policy.code);
      // The owner refuses it; the placement gate stays silent (no duplicate).
      expect(diags.map((d) => d.code)).not.toContain("loom.resource-op-outside-workflow");
    });
  }
});

/** node / python: every emitted file that CALLS the helper imports it. */
function assertHelperImported(platform: string, files: Map<string, string>): void {
  const [call, importRe] =
    platform === "node"
      ? ["salesFiles$", /^import \{[^}]*salesFiles\$/m]
      : platform === "python"
        ? ["sales_files_", /^from \S+ import [^\n]*sales_files_/m]
        : [undefined, undefined];
  if (!call || !importRe) return;
  let callers = 0;
  for (const [path, text] of files) {
    if (/\/resources\//.test(path) || !text.includes(`${call}`)) continue;
    // Skip the client module itself (it defines, not calls).
    if (platform === "python" && /^async def sales_files_/m.test(text)) continue;
    if (platform === "node" && /export (async )?function salesFiles\$/.test(text)) continue;
    callers++;
    expect(importRe.test(text), `${path} calls ${call}… without importing it`).toBe(true);
  }
  expect(callers, `no ${platform} file calls the resource helper`).toBeGreaterThan(0);
}

describe("legal positions render on every backend", () => {
  for (const [site, c] of Object.entries(POSITIVE_CASES)) {
    if (RESOURCE_OP_SITES[site]?.verdict !== "legal") continue;
    for (const platform of BACKENDS) {
      it(`${site} × ${platform}`, async () => {
        const files = await generateSystemFiles(wrap(c.body, platform, c.api));
        assertHelperImported(platform, files);
      });
    }
  }
});

// A typed call of an in-system api renders through the same resource client as a
// raw verb, so the one position table decides both.
describe("a typed in-system api call is held to the same positions", () => {
  const TYPED = `orders.getOrderById(o)`;
  const src = (body: string, api = "") => `
system AC {
  subdomain D {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
  }
  subdomain E {
    context Shipping has handlers {
      ${body}
    }
  }
  api OrdersApi has routes(of: D)
  api ShippingApi has routes(of: E)${api ? ` { ${api} }` : ""}
  storage pg { type: postgres }
  resource ordersState   { for: Orders,   kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  resource orders        { for: Shipping, kind: api,   use: OrdersApi }
  deployable ordersSvc { platform: node contexts: [Orders] dataSources: [ordersState] serves: OrdersApi port: 4000 }
  deployable shippingSvc { platform: node contexts: [Shipping] dataSources: [shippingState, orders] serves: ShippingApi port: 4001 }
}`;
  const placement = async (body: string, api?: string) =>
    validateLoomModel(await enriched(src(body, api))).filter(
      (d) => d.code === "loom.resource-op-outside-workflow",
    );

  const REFUSED: [string, string, string?][] = [
    [
      "OperationIR.statements",
      `aggregate Shipment has crud { code: string  operation pull(o: Orders.Order id) { code := ${TYPED}.code } }`,
    ],
    [
      "FunctionBodyIR.expr",
      `workflow w {
        function peek(o: Orders.Order id): string = ${TYPED}.code
        create(o: Orders.Order id) { let x = peek(o) }
      }`,
    ],
    [
      "DomainServiceOperationIR.body",
      `domainService Reader { operation read(o: Orders.Order id): string { return ${TYPED}.code } }`,
    ],
    [
      "CreateIR.returnValue",
      `workflow w { create(o: Orders.Order id): string { return ${TYPED}.code } }`,
    ],
  ];
  for (const [site, body, api] of REFUSED) {
    it(`refused: ${site}`, async () => {
      const policy = resourceOpSitePolicy(site);
      if (policy.verdict !== "refused") throw new Error("unreachable");
      const hits = await placement(body, api);
      expect(hits).toHaveLength(1);
      expect(hits[0]!.severity).toBe("error");
      expect(hits[0]!.message).toContain("orders.getOrderById");
      expect(hits[0]!.message).toContain(`(${policy.what})`);
    });
  }

  it("legal: a handler's answer, which its route awaits and imports the client for", async () => {
    const [body, api] = [
      `query Peek { o: Orders.Order id }  queryHandler Peek(q: Peek): string { let o = q.o  return ${TYPED}.code }
       command Take { o: Orders.Order id }
       commandHandler Take(cmd: Take): string { let o = cmd.o  return ${TYPED}.code }`,
      `route GET "/peek/{o}" send Shipping.Peek  route POST "/take/{o}" send Shipping.Take`,
    ];
    expect(await placement(body, api)).toEqual([]);
    const files = await generateSystemFiles(src(body, api));
    const callers = [...files].filter(
      ([p, t]) =>
        p.startsWith("shipping_svc/") && !p.includes("/resources/") && t.includes("orders$"),
    );
    expect(callers.length).toBeGreaterThan(0);
    for (const [p, t] of callers) {
      expect(t.match(/await orders\$getOrderById\(o\)/g), p).toHaveLength(2);
      expect(t, p).toMatch(/^import \{[^}]*orders\$getOrderById[^}]*\} from/m);
    }
  });

  it("legal: a workflow body and a handler body", async () => {
    expect(
      await placement(`workflow w { create(o: Orders.Order id) { let x = ${TYPED} } }`),
    ).toEqual([]);
    expect(
      await placement(
        `query Peek { o: Orders.Order id }  queryHandler Peek(q: Peek): string { let o = q.o  let x = ${TYPED}  return x.code }`,
        `route GET "/peek/{o}" send Shipping.Peek`,
      ),
    ).toEqual([]);
  });
});

// A raw verb on an `api` resource bound to an IN-SYSTEM api is a vocabulary
// question, not a position one: no backend has a raw-verb client for it (the
// client module is derived from the callee's operations), so node/python
// emitted an undefined helper and .NET/Java/Phoenix threw.  Refused at every
// position; the typed spelling stays clean.
describe("loom.resource-verb-invalid — raw verb on an in-system-bound api resource", () => {
  const apiSrc = (call: string) => `
system AC {
  subdomain D {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { code: string }
    }
  }
  subdomain E {
    context Shipping has handlers {
      aggregate Shipment is optimisticallyConcurrent, has crud { orderCode: string }
      workflow fulfil {
        create(code: string) {
          let fetched = ${call}
          send CreateShipment { orderCode: code }
        }
      }
    }
  }
  api OrdersApi has routes(of: D)
  storage pg { type: postgres }
  resource ordersState   { for: Orders,   kind: state, use: pg }
  resource shippingState { for: Shipping, kind: state, use: pg }
  resource orders        { for: Shipping, kind: api,   use: OrdersApi }
  deployable ordersSvc { platform: elixir design: coreComponents contexts: [Orders] dataSources: [ordersState] serves: OrdersApi port: 4000 }
  deployable shippingSvc { platform: elixir design: coreComponents contexts: [Shipping] dataSources: [shippingState, orders] port: 4001   serves: none
}
}`;

  it("refuses `orders.get(...)` once, naming the bound api", async () => {
    const diags = validateLoomModel(await enriched(apiSrc(`orders.get("/orders")`)));
    const hits = diags.filter((d) => d.code === "loom.resource-verb-invalid");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("in-system api 'OrdersApi'");
    expect(hits[0]!.message).not.toContain("Available: get, post");
  });

  it("an unknown operation name gets the api-bound wording, not the raw-verb list", async () => {
    const diags = validateLoomModel(await enriched(apiSrc(`orders.bogus("/orders")`)));
    const hits = diags.filter((d) => d.code === "loom.resource-verb-invalid");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("no raw 'bogus' verb");
  });

  it("the list read's emitted token is refused with the name a caller writes", async () => {
    const diags = validateLoomModel(await enriched(apiSrc(`orders.allOrder()`)));
    const hits = diags.filter((d) => d.code === "loom.resource-verb-invalid");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("The list read is `orders.listOrder");
  });

  it("a client of a hand-written api calls only what it routes", async () => {
    const byHand = apiSrc(`orders.listOrder()`).replace(
      "api OrdersApi has routes(of: D)",
      'api OrdersApi { route GET "/order/{id}" send Orders.GetOrderById }',
    );
    const hits = validateLoomModel(await enriched(byHand)).filter(
      (d) => d.code === "loom.resource-verb-invalid",
    );
    expect(hits).toHaveLength(1);
    // The operation the api does route is still callable.
    const routed = validateLoomModel(
      await enriched(byHand.replace("orders.listOrder()", "orders.getOrderById(code)")),
    );
    expect(routed.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("the typed spelling is clean", async () => {
    const diags = validateLoomModel(await enriched(apiSrc(`orders.listOrder()`)));
    expect(diags.filter((d) => d.severity === "error")).toEqual([]);
  });
});

describe("loom.resource-verb-invalid — a verb the resource's kind does not have", () => {
  const model = (body: string) => `
system V {
  subdomain D { context C has handlers {
    aggregate Item has crud { code: string }
    ${body}
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;

  it.each([
    [
      "a command handler",
      "command H { c: string }  commandHandler H(cmd: H): int { st.bogus(cmd.c)  return 1 }",
      "C/H",
    ],
    [
      "a query handler",
      "query H { c: string }  queryHandler H(q: H): int { st.bogus(q.c)  return 1 }",
      "C/H",
    ],
    [
      "a bound call",
      "command H { c: string }  commandHandler H(cmd: H): int { let z = st.bogus(cmd.c)  return 1 }",
      "C/H",
    ],
    ["a workflow", "workflow W { create(c: string) { st.bogus(c) } }", "C/W"],
  ])("is refused once in %s", async (_what, body, source) => {
    const hits = validateLoomModel(await enriched(model(body))).filter(
      (d) => d.code === "loom.resource-verb-invalid",
    );
    expect(hits.map((d) => d.source?.split("/").slice(0, 2).join("/"))).toEqual([source]);
    expect(hits[0]!.message).toContain("'bogus' is not a valid verb for a state resource");
  });
});
