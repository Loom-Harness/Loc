// `loom.persisted-table-collision`: two persisted declarations of one context
// deriving the same physical table name are refused at validation, and the
// check's table derivation agrees with the migration builder's — table for
// table — so the gate cannot drift from the DDL it guards.

import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { persistedTablesOf } from "../../src/ir/validate/checks/table-name-checks.js";
import { schemaFromModule } from "../../src/system/migrations-builder.js";
import { RUNTIME_TABLES } from "../../src/util/runtime-tables.js";
import { loadExampleModel, repoRoot, toLoomModel } from "../_helpers/index.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { withPlurals } from "../_helpers/plurals.js";
import { validate } from "../_helpers/versioned.js";

const system = (body: string) => `
system R {
  subdomain S { context C has handlers {
${body}
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`;

async function collisions(body: string): Promise<string[]> {
  const res = await validate(withPlurals(system(body)));
  return res.diagnostics
    .filter((d) => d.code === "loom.persisted-table-collision")
    .map((d) => d.message);
}

/** A part of `Alpha` and an aggregate of `Zeta` that share the plural `Things`. */
const twoContexts = (deployables: string) => `
system R {
  subdomain S {
    context Alpha has handlers { aggregate Folder { title: string  contains items: Item[]  entity Item { body: string } } }
    context Zeta has handlers { aggregate Thing { body: string } }
  }
  storage pg { type: postgres }
  resource alphaState { for: Alpha, kind: state, use: pg }
  resource zetaState { for: Zeta, kind: state, use: pg }
  ${deployables}
}
language Domain { term Folder { plural: Folders } term Item { plural: Things } term Thing { plural: Things } }`;

const hosting = (platform: string) =>
  twoContexts(
    `deployable api { platform: ${platform}, contexts: [Alpha, Zeta], dataSources: [alphaState, zetaState], port: 3000, serves: none }`,
  );

async function hostedCollisions(source: string): Promise<string[]> {
  const { diagnostics } = await validate(source);
  return diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`);
}

describe("loom.persisted-table-collision across the contexts of one deployable", () => {
  // Confirmed on a booted app: `GET /things` answered another tenant's items.
  for (const platform of ["node { persistence: mikroorm }", "dotnet { persistence: dapper }"]) {
    it(`refuses the shared table name on ${platform}, which names no schema`, async () => {
      const errors = await hostedCollisions(hosting(platform));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("loom.persisted-table-collision: deployable 'api'");
      expect(errors[0]).toContain("entity 'Item' of aggregate 'Folder' of context 'Alpha'");
      expect(errors[0]).toContain("aggregate 'Thing' of context 'Zeta'");
    });
  }

  it("names the built-in audit store two contexts use, without asking for a rename", async () => {
    const errors = await hostedCollisions(`
system R {
  subdomain S {
    context Alpha has handlers { policy { read AuditEntry requires true } }
    context Zeta has handlers { policy { read AuditEntry requires true } }
  }
  storage pg { type: postgres }
  resource alphaState { for: Alpha, kind: state, use: pg }
  resource zetaState { for: Zeta, kind: state, use: pg }
  deployable api { platform: node { persistence: mikroorm }, contexts: [Alpha, Zeta], dataSources: [alphaState, zetaState], port: 3000, serves: none }
}`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("loom.audit-store-persistence-unsupported: deployable 'api'");
    expect(errors[0]).toContain("contexts 'Alpha' and 'Zeta' each keep the built-in 'AuditEntry'");
    expect(errors[0]).not.toMatch(/rename/i);
  });

  for (const platform of ["node", "dotnet"]) {
    it(`accepts it on ${platform}'s default persistence, which names the schema`, async () => {
      expect(await hostedCollisions(hosting(platform))).toEqual([]);
    });
  }

  it("accepts it when two deployables host the contexts", async () => {
    const one = (name: string, ctx: string, ds: string, port: number) =>
      `deployable ${name} { platform: node { persistence: mikroorm }, contexts: [${ctx}], dataSources: [${ds}], port: ${port}, serves: none }`;
    const apart = `${one("a", "Alpha", "alphaState", 3000)}\n  ${one("z", "Zeta", "zetaState", 3001)}`;
    expect(await hostedCollisions(twoContexts(apart))).toEqual([]);
  });
});

describe("loom.persisted-table-collision", () => {
  it("refuses a workflow and an aggregate whose names differ only in case", async () => {
    const msgs = await collisions(`
      aggregate Sweep has crud { at: datetime }
      event Tick { sweep: Sweep id }
      workflow sweep { sweep: Sweep id  create(t: Tick) by t.sweep { } }`);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain(
      "aggregate 'Sweep' and workflow 'sweep' both persist to table 'sweeps'",
    );
  });

  it("refuses two aggregates' same-named entity parts (both map to one child table)", async () => {
    const msgs = await collisions(`
      aggregate Order has crud { n: int  contains lines: Line[]  entity Line { q: int } }
      aggregate Quote has crud { n: int  contains lines: Line[]  entity Line { q: int } }
     `);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain(
      "entity 'Line' of aggregate 'Order' and entity 'Line' of aggregate 'Quote'",
    );
  });

  it("refuses a value-collection table that lands on a sibling aggregate's table", async () => {
    // `Order.charges: Cost[]` → child table `order_charges`; aggregate
    // `OrderCharge` → `order_charges` too.
    const msgs = await collisions(`
      valueObject Cost { amount: int }
      aggregate Order has crud { charges: Cost[] }
      aggregate OrderCharge has crud { n: int }
     `);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain("'order_charges'");
  });

  it("refuses an aggregate and a folded projection of the same name (no namespace gate covers it)", async () => {
    const msgs = await collisions(`
      aggregate Tick has crud { n: int }
      event Tock { tick: Tick id  n: int }
      projection Tick keyed by tick { tick: Tick id  n: int  on(e: Tock) by e.tick { n := e.n } }
     `);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain(
      "aggregate 'Tick' and projection 'Tick' both persist to table 'ticks'",
    );
  });

  it("does not double-report an exact-name workflow/aggregate clash", async () => {
    const res = await validate(
      system(`
      aggregate Thing has crud { name: string }
      event Tick { thing: Thing id }
      workflow Thing { thing: Thing id  create(t: Tick) by t.thing { } }`),
    );
    const codes = res.diagnostics.map((d) => d.code);
    expect(codes).toContain("loom.workflow-name-collision");
    expect(codes).not.toContain("loom.persisted-table-collision");
  });

  it("stays quiet on distinct table names", async () => {
    expect(
      await collisions(`
      aggregate Sweep has crud { at: datetime }
      event Tick { sweep: Sweep id }
      workflow runSweep { sweep: Sweep id  create(t: Tick) by t.sweep { } }`),
    ).toEqual([]);
  });
});

// Module-level machinery the builder adds beside the context-owned tables —
// not derived from any declaration, so not the check's to enumerate.
const INFRA = new Set([
  RUNTIME_TABLES.outbox,
  RUNTIME_TABLES.inbox,
  "audit_records",
  "provenance_records",
]);

/** A fixture exercising every table kind the builder derives from a
 *  declaration: aggregate, entity part, `X id[]` join, `<VO>[]` child table
 *  (root and part), plain correlation workflow, materialized projection, the
 *  event log (eventLog aggregate + eventSourced workflow), TPH and TPC. */
const EVERY_KIND = `
system K {
  subdomain S { context Ctx has handlers {
    valueObject Cost { amount: int }
    aggregate Tag is optimisticallyConcurrent, has crud { name: string }
    aggregate Order is optimisticallyConcurrent, has crud {
      tags: Tag id[]
      charges: Cost[]
      contains lines: Line[]
      entity Line { q: int  fees: Cost[] }
      operation place() { emit Placed { order: id, total: 1 } }
    }
    aggregate Ledger persistedAs: eventLog {
      total: int
      create open() { emit Opened { total: 0 } }
      apply(e: Opened) { total := e.total }
    }
    event Opened { total: int }
    abstract aggregate Party is optimisticallyConcurrent { name: string }
    aggregate Person extends Party is optimisticallyConcurrent, has crud { age: int }
    abstract aggregate Asset is optimisticallyConcurrent { label: string }
    aggregate Truck extends Asset is optimisticallyConcurrent, has crud { axles: int }
    event Placed { order: Order id  total: int }
    workflow fulfil { order: Order id  create(e: Placed) by e.order { } }
    projection OrderTotals keyed by orderId {
      orderId: Order id
      total: int
      on(e: Placed) by e.order { total := e.total }
    }
  } }
  storage pg { type: postgres }
  resource st { for: Ctx, kind: state, use: pg, inheritanceUsing: { Party: sharedTable, Asset: ownTable } }
  deployable api { platform: node, contexts: [Ctx], dataSources: [st], port: 3000, serves: none
}
}`;

function agreement(loom: Awaited<ReturnType<typeof buildLoomModel>>): void {
  for (const sys of loom.systems) {
    for (const mod of sys.subdomains) {
      const ddl = schemaFromModule(mod)
        .tables.map((t) => t.name)
        .filter((n) => !INFRA.has(n));
      const derived = mod.contexts.flatMap((c) => persistedTablesOf(c).map((t) => t.table));
      expect([...new Set(derived)].sort(), `${sys.name}/${mod.name}`).toEqual(
        [...new Set(ddl)].sort(),
      );
    }
  }
}

describe("persistedTablesOf agrees with schemaFromModule", () => {
  it("over a fixture covering every declaration-derived table kind", async () => {
    const loom = await buildLoomModel(withPlurals(EVERY_KIND));
    const kinds = new Set(
      loom.systems[0]!.subdomains[0]!.contexts.flatMap((c) =>
        persistedTablesOf(c).map((t) => t.kind),
      ),
    );
    // The fixture must actually reach every kind, or the agreement is vacuous.
    expect([...kinds].sort()).toEqual(
      [
        "aggregate",
        "event-log",
        "join",
        "part",
        "projection",
        "value-collection",
        "workflow",
      ].sort(),
    );
    agreement(loom);
  });

  it("over every example system", async () => {
    const files = readdirSync(`${repoRoot}/examples`).filter((f) => f.endsWith(".ddd"));
    let checked = 0;
    for (const f of files) {
      if (f === "sales-ui.ddd") continue; // deliberately unparseable fixture
      const model = await loadExampleModel(`examples/${f}`, { validate: false });
      let loom: ReturnType<typeof toLoomModel>;
      try {
        loom = toLoomModel(model);
      } catch {
        continue;
      }
      if (loom.systems.length === 0) continue;
      agreement(loom);
      checked++;
    }
    expect(checked).toBeGreaterThan(5);
  });
});
