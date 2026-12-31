// `sameStorage` and `gatheredRead`: where another context's rows live, and the
// producer's gate, scope and masks a read of them carries.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { aggregateAt } from "../../../src/ir/plan/declaration-home.js";
import {
  appliesProducerPolicy,
  gatheredRead,
  joinedMembers,
  producerReadContract,
  sameStorage,
  sharesStorage,
  subdomainLookup,
} from "../../../src/ir/plan/gathered-read.js";
import { readPorts } from "../../../src/ir/plan/read-port.js";
import type { BoundedContextIR, SystemIR } from "../../../src/ir/types/loom-ir.js";
import { parseValid } from "../../_helpers/parse.js";
import { theSystem } from "../../_helpers/system-view.js";

const SRC = `
system S {
  roles { ops manager admin }
  user { id: guid  tenantId: Organization id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Customers has handlers {
      aggregate Customer is tenantOwned, optimisticallyConcurrent has crud {
        name: string
        email: string mask unless currentUser.role == ops
      }
      policy { read Customer requires currentUser.role == manager }
    }
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { customer: Customers.Customer id  total: int }
      projection OrdersWithName {
        total: int
        name: string
        from Order as o
        join Customers.Customer as c on o.customer
        select total = o.total, name = c.name
      }
    }
    context Archive has handlers {
      aggregate Box is optimisticallyConcurrent, has crud { label: string }
    }
  }
  subdomain Ops {
    tenancy using Organization
    context Reports {
      projection CustomerNames {
        name: string
        from Customers.Customer as c
        select name = c.name
      }
    }
    context Accounts has handlers {
      aggregate Organization is optimisticallyConcurrent, has crud { name: string }
      policy { write Organization requires currentUser.role == admin }
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  storage other { type: postgres }
  resource customersState { for: Customers, kind: state, use: pg }
  resource ordersState { for: Orders, kind: state, use: pg }
  resource archiveState { for: Archive, kind: state, use: other }
  resource accountsState { for: Accounts, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Customers, Orders, Archive, Reports, Accounts]
    resources: [customersState, ordersState, archiveState, accountsState]
    serves: SalesApi
    port: 4000
    auth: required
    tenant: user.tenantId
  }
  deployable e {
    platform: node
    contexts: [Orders]
    resources: [ordersState]
    port: 4001
    auth: required
    tenant: user.tenantId
    serves: none
}
}`;

async function load(): Promise<{ sys: SystemIR; contexts: BoundedContextIR[] }> {
  const model = enrichLoomModel(lowerModel(await parseValid(SRC)));
  const sys = theSystem(model);
  return { sys, contexts: sys.subdomains.flatMap((s) => s.contexts) };
}

const ctx = (contexts: BoundedContextIR[], name: string) => contexts.find((c) => c.name === name)!;
const dep = (sys: SystemIR, name: string) => sys.deployables.find((d) => d.name === name)!;

describe("sameStorage", () => {
  it("groups a deployable's hosted contexts by the storage their state lives on", async () => {
    const { sys } = await load();
    expect(sameStorage(dep(sys, "d"), sys)).toEqual([
      { storage: "pg", contexts: ["Customers", "Orders", "Accounts"] },
      { storage: "other", contexts: ["Archive"] },
    ]);
  });

  it("answers per pair, and only for contexts the deployable hosts", async () => {
    const { sys } = await load();
    expect(sharesStorage(dep(sys, "d"), sys, "Orders", "Customers")).toBe(true);
    expect(sharesStorage(dep(sys, "d"), sys, "Orders", "Archive")).toBe(false);
    expect(sharesStorage(dep(sys, "e"), sys, "Orders", "Customers")).toBeUndefined();
  });
});

describe("gatheredRead", () => {
  it("resolves a sibling join to its declaring context with the producer's gate, scope and masks", async () => {
    const { sys, contexts } = await load();
    const orders = ctx(contexts, "Orders");
    const p = orders.projections.find((x) => x.name === "OrdersWithName")!;
    const read = gatheredRead(p, orders, {
      contexts,
      subdomainOf: subdomainLookup(sys),
      deployment: { sys, dep: dep(sys, "d") },
    });
    expect(
      read.map((s) => [s.role, s.alias, s.context, s.aggregate.name, s.relation, s.form]),
    ).toEqual([
      ["from", "o", "Orders", "Order", "own", "sql"],
      ["join", "c", "Customers", "Customer", "sibling", "sql"],
    ]);
    const join = read[1]!;
    expect(join.gate).toBeDefined();
    expect(join.scope.restrictions.some((r) => r.kind === "tenancy")).toBe(true);
    expect(join.masks.map((m) => m.name)).toEqual(["email"]);
    const from = read[0]!;
    expect(from.gate).toBeUndefined();
    expect(from.masks).toEqual([]);
  });

  it("marks a source in another subdomain", async () => {
    const { sys, contexts } = await load();
    const reports = ctx(contexts, "Reports");
    const p = reports.projections.find((x) => x.name === "CustomerNames")!;
    const [from] = gatheredRead(p, reports, { contexts, subdomainOf: subdomainLookup(sys) });
    expect(from).toMatchObject({ role: "from", context: "Customers", relation: "otherSubdomain" });
    expect(from!.form).toBeUndefined();
  });

  it("reaches a producer on another storage through its read port, and one outside the deployable through its API", async () => {
    const { sys, contexts } = await load();
    const orders = ctx(contexts, "Orders");
    const p = orders.projections.find((x) => x.name === "OrdersWithName")!;
    const alone = gatheredRead(p, orders, { contexts, deployment: { sys, dep: dep(sys, "e") } });
    expect(alone.map((s) => s.form)).toEqual(["sql", "api"]);
    const split = {
      ...sys,
      dataSources: sys.dataSources.map((d) =>
        d.contextName === "Customers" ? { ...d, storageName: "other" } : d,
      ),
    };
    const ported = gatheredRead(p, orders, {
      contexts,
      deployment: { sys: split, dep: dep(sys, "d") },
    });
    expect(ported.map((s) => s.form)).toEqual(["sql", "readPort"]);
  });

  it("finds a declaration in the context its reference names", async () => {
    const { contexts } = await load();
    const orders = ctx(contexts, "Orders");
    expect(aggregateAt({ name: "Order" }, orders, contexts)?.home.name).toBe("Orders");
    expect(
      aggregateAt({ name: "Customer", context: "Customers" }, orders, contexts)?.home.name,
    ).toBe("Customers");
    expect(aggregateAt({ name: "Customer" }, orders, contexts)).toBeUndefined();
  });

  it("carries a sibling's gate and masks into the reader's contract, an own source's masks only", async () => {
    const { sys, contexts } = await load();
    const orders = ctx(contexts, "Orders");
    const p = orders.projections.find((x) => x.name === "OrdersWithName")!;
    const [from, join] = gatheredRead(p, orders, { contexts, subdomainOf: subdomainLookup(sys) });
    const joined = producerReadContract(join!);
    expect(joined.gate).toBe(join!.gate);
    expect(joined.masks.map((m) => m.name)).toEqual(["email"]);
    expect(appliesProducerPolicy(join!)).toBe(true);
    expect(producerReadContract(from!)).toEqual({ masks: [] });
    expect(appliesProducerPolicy(from!)).toBe(false);
    // The reader's own context is read under the projection's own `requires`.
    expect(producerReadContract({ ...join!, relation: "own" }).gate).toBeUndefined();
  });
});

describe("readPorts", () => {
  /** `Orders` and its sibling: the two contexts one projection spans. */
  const pair = (contexts: BoundedContextIR[]) => [
    ctx(contexts, "Customers"),
    ctx(contexts, "Orders"),
  ];
  const split = (sys: SystemIR): SystemIR => ({
    ...sys,
    dataSources: sys.dataSources.map((d) =>
      d.contextName === "Customers" ? { ...d, storageName: "other" } : d,
    ),
  });

  it("needs no port where the contexts share a storage", async () => {
    const { sys, contexts } = await load();
    expect(readPorts(pair(contexts), { sys, dep: dep(sys, "d") })).toEqual([]);
  });

  it("lists what another database's contexts read, with the producer's gate", async () => {
    const { sys, contexts } = await load();
    const ports = readPorts(pair(contexts), { sys: split(sys), dep: dep(sys, "d") });
    expect(ports.map((p) => p.context.name)).toEqual(["Customers"]);
    const [port] = ports;
    expect(port!.admits.map((a) => a.aggregate.name)).toEqual(["Customer"]);
    expect(port!.admits[0]!.gate).toBeDefined();
    const [rows] = port!.rows;
    expect(rows!.gate).toEqual(port!.admits[0]!.gate);
    // Only the member the join reads.
    expect(rows!.members).toEqual([{ name: "name", call: false }]);
    expect(rows!.whole).toBe(false);
  });

  it("reads the joined members off the selects and later joins", async () => {
    const { contexts } = await load();
    const p = ctx(contexts, "Orders").projections.find((x) => x.name === "OrdersWithName")!;
    const read = (alias: string) => joinedMembers(p, alias);
    expect(read("c")).toEqual({ members: [{ name: "name", call: false }], whole: false });
    expect(read("nobody")).toEqual({ members: [], whole: false });
  });
});
