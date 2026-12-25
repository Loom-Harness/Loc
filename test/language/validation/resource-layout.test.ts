// Gate for D-BINDING-LAYOUT (docs/decisions).
// A `resource` binding's per-aggregate layout maps —
// `shape: { Cart: document }` / `inheritanceUsing: { Payment: ownTable }` —
// and the removed aggregate-header spellings they replace.
//
// An entry naming a `persistedAs: eventLog` aggregate is a compile error: event
// sourcing stays on the aggregate header and the layout maps apply to
// state-stored aggregates only (`loom.resource-layout-on-event-sourced`).

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const esBody = `
          owner: string
          create open(owner: string) { emit Opened { account: id, owner: owner } }
          apply(e: Opened) { owner := e.owner }`;

/** One context with a state-stored `Cart`, an event-sourced `Account` and a
 *  `Party` hierarchy, bound by `binding`. */
const model = (binding: string, extra = ""): string => `
  system Bank {
    subdomain Ledger {
      context Accounts {
        event Opened { account: Account id, owner: string }
        aggregate Cart { name: string }
        aggregate Account persistedAs: eventLog {${esBody}
        }
        abstract aggregate Party { name: string }
        aggregate Person extends Party { born: int }
        ${extra}
      }
    }
    storage pg { type: postgres }
    ${binding}
  }
`;

async function diagnosticsOf(binding: string, extra = "") {
  const { diagnostics } = await parseString(model(binding, extra), { validate: true });
  return diagnostics;
}

async function codes(binding: string, extra = ""): Promise<string[]> {
  return (await diagnosticsOf(binding, extra))
    .map((d) => d.code)
    .filter((c): c is string => c !== undefined);
}

const state = (clauses: string) =>
  `resource accountsState { for: Accounts, kind: state, use: pg, ${clauses} }`;

describe("a binding's layout map names an event-sourced aggregate", () => {
  it("rejects a `shape:` entry for a `persistedAs: eventLog` aggregate", async () => {
    expect(await codes(state("shape: { Account: document }"))).toContain(
      "loom.resource-layout-on-event-sourced",
    );
  });

  it("rejects an `inheritanceUsing:` entry for a `persistedAs: eventLog` aggregate", async () => {
    expect(await codes(state("inheritanceUsing: { Account: ownTable }"))).toContain(
      "loom.resource-layout-on-event-sourced",
    );
  });

  it("names the clause, the binding and the aggregate, and lands on the entry", async () => {
    const d = (await diagnosticsOf(state("shape: { Account: embedded }"))).find(
      (x) => x.code === "loom.resource-layout-on-event-sourced",
    );
    expect(d).toBeDefined();
    expect(d?.message).toContain("shape: { Account: … }");
    expect(d?.message).toContain("resource 'accountsState'");
    expect(d?.message).toContain("persistedAs: eventLog");
  });

  it("is clean for a state-stored aggregate beside the event-sourced one", async () => {
    const found = await codes(state("shape: { Cart: document }"));
    expect(found).not.toContain("loom.resource-layout-on-event-sourced");
  });
});

describe("a binding's layout map is checked against its context", () => {
  it("rejects an entry naming an aggregate the context lacks", async () => {
    const d = (await diagnosticsOf(state("shape: { Cartt: document }"))).find(
      (x) => x.code === "loom.resource-layout-unknown-aggregate",
    );
    expect(d).toBeDefined();
    expect(d?.message).toContain("Cart");
  });

  it("rejects an entry on a binding that is not `kind: state`", async () => {
    expect(
      await codes(
        "resource accountsSnap { for: Accounts, kind: eventLog, use: pg, shape: { Cart: embedded } }",
      ),
    ).toContain("loom.resource-layout-not-state");
  });

  it("rejects an aggregate named twice in one map", async () => {
    expect(await codes(state("shape: { Cart: document, Cart: embedded }"))).toContain(
      "loom.resource-layout-duplicate",
    );
  });

  it("rejects an `inheritanceUsing:` entry for an aggregate outside a hierarchy", async () => {
    expect(await codes(state("inheritanceUsing: { Cart: ownTable }"))).toContain(
      "loom.inheritance-modifier-misplaced",
    );
  });

  it("accepts a hierarchy's base and subtype", async () => {
    const found = await codes(
      state("inheritanceUsing: { Party: sharedTable, Person: sharedTable }"),
    );
    expect(found.filter((c) => c.startsWith("loom.resource-layout"))).toEqual([]);
    expect(found).not.toContain("loom.inheritance-modifier-misplaced");
  });
});

describe("the aggregate-header spellings were removed", () => {
  const withHeader = (header: string) => `
    system S { subdomain M { context C {
      ${header} { name: string }
    } }
    storage pg { type: postgres }
    resource cState { for: C, kind: state, use: pg }
    }
  `;

  it("`shape:` on an aggregate header names the codemod", async () => {
    const { diagnostics } = await parseString(withHeader("aggregate Cart shape: document"), {
      validate: true,
    });
    const d = diagnostics.find((x) => x.code === "loom.removed-aggregate-layout-header");
    expect(d).toBeDefined();
    expect(d?.message).toContain("scripts/codemod-binding-layout.mjs");
    expect(d?.message).toContain("shape: { <Aggregate>: document }");
  });

  it("`inheritanceUsing:` on an aggregate header names the codemod", async () => {
    const { diagnostics } = await parseString(
      withHeader("abstract aggregate Party inheritanceUsing: ownTable"),
      { validate: true },
    );
    expect(diagnostics.map((d) => d.code)).toContain("loom.removed-aggregate-layout-header");
  });

  it("a bare `shape:` on a binding names the per-aggregate map", async () => {
    const src = `
      system S { subdomain M { context C { aggregate Cart is optimisticallyConcurrent { name: string } } }
      storage pg { type: postgres }
      resource cState { for: C, kind: state, use: pg, shape: document }
      }
    `;
    const { diagnostics } = await parseString(src, { validate: true });
    const d = diagnostics.find((x) => x.code === "loom.removed-binding-shape-scalar");
    expect(d).toBeDefined();
    expect(d?.message).toContain("shape: { <Aggregate>: document }");
  });

  it("the new spelling raises none of them", async () => {
    const found = await codes(state("shape: { Cart: document }"));
    expect(found).not.toContain("loom.removed-aggregate-layout-header");
    expect(found).not.toContain("loom.removed-binding-shape-scalar");
  });
});
