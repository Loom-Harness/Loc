// Workflow ↔ repository call-site alignment on .NET (generated-code-ddd-review
// P0 #2): `if let x = Repo.find(<Criterion>)` runs through the repo's
// synthetic Run<Retrieval>Async method, so the handler must DI-inject that
// repository even when the workflow contains no other repo statement — the
// constructor-dependency scan has to recurse into the if-let (and its
// branches), like the sibling for-each arm.

import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SYS = (workflow: string): string => `
system S {
  subdomain Sales {
    context Orders {
      enum Status { Draft, Cancelled }
      aggregate Order {
        code: string  status: Status  region: string
        operation cancel() { status := Cancelled }
      }
      aggregate Customer {
        name: string
        operation touch() { name := name }
      }
      repository Orders for Order
      repository Customers for Customer
      criterion ActiveOrder of Order = status != Cancelled
      event OrderMissing { code: string }
      command C { region: string, cust: Customer id }
      workflow W { create(c: C) { ${workflow} } }
    }
  }
  api A from Sales
  storage pg { type: postgres }
  resource s { for: Orders, kind: state, use: pg }
  deployable d { platform: dotnet  contexts: [Orders]  dataSources: [s]  serves: A  port: 3000 }
}`;

async function handler(workflow: string): Promise<string> {
  const files = await generateSystemFiles(SYS(workflow));
  const text = dotnetFile(files, "Application/Workflows/WHandler.cs");
  if (text === undefined) throw new Error(`no WHandler.cs; have:\n${[...files.keys()].join("\n")}`);
  return text!;
}

describe(".NET workflow handler — repository call sites", () => {
  it("injects the repository used only by an if-let load", async () => {
    const src = await handler(
      `if let o = Orders.find(ActiveOrder) { o.cancel() } else { emit OrderMissing { code: c.region } }`,
    );
    // The load itself needs the repo — ctor + field, not just the call.
    expect(src).toContain("private readonly IOrderRepository _orders;");
    expect(src).toMatch(/public WHandler\([^)]*IOrderRepository orders/);
    expect(src).toContain("_orders = orders;");
    expect(src).toContain("await _orders.RunFindAllByActiveOrderAsync(");
  });

  it("injects a repository first used inside an if-let branch body (walks the branches)", async () => {
    const src = await handler(
      `if let o = Orders.find(ActiveOrder) { let cu = Customers.get(c.cust)  cu.touch() }`,
    );
    // Customers appears ONLY inside the then-branch — reachable exclusively
    // by recursing into the if-let's bodies.
    expect(src).toContain("private readonly ICustomerRepository _customers;");
    expect(src).toContain("await _customers.GetByIdAsync(");
  });
});

// A `getById` repo-let returns `Task<T?>`; the emitter appends a `?? throw
// AggregateNotFoundException` guard whenever the bound name is DEREFERENCED —
// as an op-call TARGET (`cu.touch()`), a domain-service arg, or a member read
// inside an expression (an op-call arg, an emit field seed: `cu.name`).  An
// unguarded deref is a CS8602 under /warnaserror.
describe(".NET workflow handler — getById load-or-throw guard covers expression derefs", () => {
  it("guards a load deref'd only via a member read inside an emit field", async () => {
    const src = await handler(
      `let cu = Customers.get(c.cust)
       emit OrderMissing { code: cu.name }`,
    );
    expect(src).toContain("await _customers.GetByIdAsync(");
    expect(src).toMatch(/GetByIdAsync\([^;]*\n\s*\?\? throw new AggregateNotFoundException/);
  });

  it("guards a load deref'd only inside an op-call ARGUMENT on another aggregate", async () => {
    const src = await handler(
      `let cu = Customers.get(c.cust)
       if let o = Orders.find(ActiveOrder) { o.cancel()  emit OrderMissing { code: cu.name } }`,
    );
    // `cu` is never an op-call target — only its member is read inside the
    // if-let branch.  The walk must still see the deref through nested bodies.
    expect(src).toMatch(/GetByIdAsync\([^;]*\n\s*\?\? throw new AggregateNotFoundException/);
  });

  it("leaves a never-dereferenced load unguarded (byte-identity)", async () => {
    const src = await handler(`let cu = Customers.get(c.cust)`);
    expect(src).toContain("await _customers.GetByIdAsync(");
    expect(src).not.toContain("?? throw new AggregateNotFoundException");
  });
});
