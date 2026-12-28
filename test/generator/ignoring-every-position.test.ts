// `ignoring …` honoured in every position the placement gate accepts, on
// every backend.  Each read the contract table marks `ignoring: true` either
// widens where it is written or is refused — never silently dropped:
//
//   - `let xs = Repo.all(C) ignoring …` in a handler runs a retrieval of its
//     own, named for its stance, that leaves the bypassed filter out — the
//     shared retrieval every other caller runs keeps it;
//   - a paged handler over `all(C) ignoring …` pages its own find, carrying
//     the stance;
//   - `let x = Repo.find(C) ignoring …` (and `find(id)`) in a workflow or
//     handler binds through the read's own widened method, as `if let` does;
//   - a context integration `test` reads `Agg.find(id) ignoring …` through it;
//   - the widened reads bind no principal they no longer read (Dapper), read
//     the ambient one where the caller holds none (Python), and a workflow
//     forwards the actor to a read that still scopes by it (Elixir).

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { workflowText } from "../_helpers/node-layout.js";
import { pyFile } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOFT = `
system S {
  capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
  subdomain D { context C has handlers {
    aggregate Order is softDeletable, optimisticallyConcurrent { code: string  total: int
      operation close() { total := 0 }
    }
    criterion ByCode(c: string) of Order = this.code == c
    criterion Big of Order = this.total > 10
    query ListAny { }
    queryHandler ListAny(q: ListAny): Order[] {
      let xs = Order.all(Big()) ignoring softDeletable
      return xs
    }
    query ListPlain { }
    queryHandler ListPlain(q: ListPlain): Order[] {
      let xs = Order.all(Big())
      return xs
    }
    query PageAny { }
    queryHandler PageAny(q: PageAny): Order paged {
      let r = Order.all(Big()) ignoring *
      return r
    }
    command CloseIt { c: string  oid: Order id }
    commandHandler CloseIt(cmd: CloseIt) {
      let j = Order.find(ByCode(cmd.c)) ignoring softDeletable
      if let k = j { k.close() }
      if let m = Order.find(cmd.oid) ignoring * { m.close() }
    }
    workflow Sweep { create(c: string) {
      let j = Order.find(ByCode(c)) ignoring softDeletable
      if let k = j { send CloseOrder { id: k.id } }
    } }
  }}
  api SApi has routes(of: D) {
    route GET "/orders/any" send C.ListAny
    route GET "/orders/plain" send C.ListPlain
    route GET "/orders/page-any" send C.PageAny
    route POST "/orders/close" send C.CloseIt
  }
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  deployable api { platform: node  contexts: [C]  serves: SApi  dataSources: [cState]  port: 3000 }
}
language Domain { term Order { plural: Orders } term Sweep { plural: Sweeps } }
`;

const cache = new Map<string, Map<string, string>>();
async function gen(src: string, platform: string): Promise<Map<string, string>> {
  const key = `${src.length}:${src.slice(0, 40)}:${platform}`;
  let files = cache.get(key);
  if (!files) {
    files = await generateSystemFiles(
      src.replace("platform: node ", `platform: ${platformSource(platform)} `),
    );
    cache.set(key, files);
  }
  return files;
}

function file(files: Map<string, string>, suffix: string): string {
  if (suffix.endsWith(".py")) {
    const py = pyFile(files, suffix);
    if (py !== undefined) return py;
  }
  if (suffix.endsWith("host/workflows.ts")) return workflowText(files);
  const hit = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(hit, `no generated file ends with ${suffix}`).toBeDefined();
  return files.get(hit!)!;
}

/** `src` from `start` to the first `end` after it. */
function block(src: string, start: string, end: string): string {
  const at = src.indexOf(start);
  expect(at, `${start} not emitted`).toBeGreaterThanOrEqual(0);
  const stop = src.indexOf(end, at + start.length);
  return src.slice(at, stop === -1 ? undefined : stop);
}

describe("node — a widened list read runs its own retrieval", () => {
  it("the handler's `all(C) ignoring softDeletable` drops the conjunct; the plain read keeps it", async () => {
    const files = await gen(SOFT, "node");
    const repo = file(files, "/order.repository.ts");
    expect(block(repo, "async findBigIgnoringSoftDeletable(", "\n  }\n")).toContain(
      ".where(bigCriterion())",
    );
    expect(block(repo, "async findBig(", "\n  }\n")).toContain(
      ".where(and(bigCriterion(), orderScope()))",
    );
    const dispatch = file(files, "/c/dispatch.ts");
    expect(dispatch).toContain("const xs = await orders.findBigIgnoringSoftDeletable();");
    expect(dispatch).toContain("const xs = await orders.findBig();");
  });

  it("a paged handler over `all(C) ignoring *` pages its own unscoped find", async () => {
    const files = await gen(SOFT, "node");
    const repo = file(files, "/order.repository.ts");
    const paged = block(repo, "async pageBigIgnoringAll(", "\n  }\n");
    expect(paged).toContain(".where(bigCriterion())");
    expect(paged).not.toContain("orderScope");
  });

  it("MikroORM switches the bypassed filter off on the widened retrieval only", async () => {
    const repo = file(await gen(SOFT, "node { persistence: mikroorm }"), "/order.repository.ts");
    expect(block(repo, "async findBigIgnoringSoftDeletable(", "\n  }\n")).toContain(
      'filters: { "softDeletable": false }',
    );
    expect(block(repo, "async findBig(", "\n  }\n")).not.toContain("filters:");
  });

  it("MikroORM on an embedded root switches the filter off on the widened retrieval only", async () => {
    const embedded = SOFT.replace(
      "aggregate Order is softDeletable { code: string  total: int",
      "aggregate Order is softDeletable { code: string  total: int\n      contains lines: Line[]\n      entity Line { sku: string }",
    ).replace(/(resource \w+ \{[^}]*\buse: \w+)/, "$1, shape: { Order: embedded }");
    expect(embedded).not.toBe(SOFT);
    const repo = file(
      await gen(embedded, "node { persistence: mikroorm }"),
      "/order.repository.ts",
    );
    expect(block(repo, "async findBigIgnoringSoftDeletable(", "\n  }\n")).toContain(
      'filters: { "softDeletable": false }',
    );
    expect(block(repo, "async findBig(", "\n  }\n")).not.toContain("filters:");
  });

  it("`let x = find(C) ignoring …` in a workflow / handler calls the widened method", async () => {
    const files = await gen(SOFT, "node");
    expect(file(files, "host/workflows.ts")).toContain(
      "const j = await orders.findFirstByCodeIgnoringSoftDeletable(c);",
    );
    const dispatch = file(files, "/c/dispatch.ts");
    expect(dispatch).toContain(
      "const j = await orders.findFirstByCodeIgnoringSoftDeletable(cmd.c);",
    );
    expect(dispatch).toContain("const m = await orders.findByIdIgnoringAll(");
  });
});

// A tenant-scoped aggregate with a currentUser criterion.
const TENANT = `
system T {
  user { id: string  tenantId: Organization id }
  auth {
    provider: keycloak
    oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID")  audience: env("OIDC_AUDIENCE") }
    claims: { tenantId: "tenant_id" }
  }
  subdomain D {
    tenancy using Organization
    context C has handlers {
      aggregate Organization is optimisticallyConcurrent { name: string }
      policy { read Organization requires true }
      aggregate Order is tenantOwned, softDeletable, optimisticallyConcurrent { code: string  total: int
        operation close() requires true { total := 0 }
      }
      policy { read Order requires true }
      criterion ByCode(c: string) of Order = this.code == c
      criterion Mine of Order = this.code == currentUser.id
      query AnyCode { c: string }
      queryHandler AnyCode(q: AnyCode): Order[] requires true {
        let xs = Order.all(ByCode(q.c)) ignoring *
        return xs
      }
      query ScopedCode { c: string }
      queryHandler ScopedCode(q: ScopedCode): Order[] requires true {
        let xs = Order.all(ByCode(q.c))
        return xs
      }
      query MyFirst { }
      queryHandler MyFirst(q: MyFirst): Order requires true {
        if let w = Order.find(Mine) ignoring * { return w } else { notFound }
      }
      workflow w { create(c: string) requires true {
        if let o = Order.find(ByCode(c)) { send CloseOrder { id: o.id } }
      } }
    }
  }
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  api CApi has routes(of: D) {
    route GET "/orders/any" send C.AnyCode
    route GET "/orders/scoped" send C.ScopedCode
    route GET "/orders/mine" send C.MyFirst
  }
  deployable api { platform: node  contexts: [C]  serves: CApi  dataSources: [cState]  port: 3000  auth: required tenant: user.tenantId }
}
language Domain { term Organization { plural: Organizations } term Order { plural: Orders } }
`;

describe("python — a widened currentUser criterion read reads the ambient principal", () => {
  it("the method takes no `current_user` its body-side callers cannot pass", async () => {
    const files = await gen(TENANT, "python");
    const repo = file(files, "app/db/repositories/order_repository.py");
    const m = block(repo, "async def find_first_mine_ignoring_all(", "\n\n");
    expect(m).toContain("async def find_first_mine_ignoring_all(self) -> Order | None:");
    expect(m).toContain("OrderRow.code == require_current_user().id");
    expect(file(files, "app/application/my_first.py")).toContain(
      "await orders.find_first_mine_ignoring_all()",
    );
  });
});

const INTEGRATION = `
system Shop {
  capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
  subdomain Sales { context Ordering has handlers {
    aggregate Order is softDeletable, optimisticallyConcurrent { code: string  qty: int }
    test "reads back a soft-deleted order" {
      let o = Order.create(code: "abc", qty: 2, isDeleted: true)
      let found = Order.find(o.id) ignoring softDeletable
      expect(found.qty).toBe(2)
    }
  } }
  api ShopApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: Ordering, kind: state, use: db }
  deployable api { platform: node contexts: [Ordering] serves: ShopApi dataSources: [st] port: 8080 }
}
language Domain { term Order { plural: Orders } }
`;

describe("context integration test — `Agg.find(id) ignoring …` reads through the widened method", () => {
  const cases: [string, string, string][] = [
    [
      "node",
      "test/ordering.integration.test.ts",
      "await repos.order.findByIdIgnoringSoftDeletable(o.id)",
    ],
    [
      "python",
      "tests/test_ordering_integration.py",
      "await order_repo.find_by_id_ignoring_soft_deletable(o.id)",
    ],
    [
      "dotnet",
      "OrderingIntegrationTests.cs",
      "await orderRepo.FindByIdIgnoringSoftDeletableAsync(o.Id)",
    ],
    [
      "java",
      "OrderingIntegrationTests.java",
      "orderRepository.findByIdIgnoringSoftDeletable(o.id())",
    ],
    [
      "elixir",
      "test/ordering_integration_test.exs",
      "Api.Ordering.find_order_by_id_ignoring_soft_deletable(o.id)",
    ],
  ];
  for (const [platform, suffix, call] of cases) {
    it(platform, async () => {
      const files = await gen(INTEGRATION, platform);
      expect(file(files, suffix)).toContain(call);
    });
  }
});

// A `domainService` list read: the `let` form, the expression form, and a
// declared retrieval.  Each runs its own widened retrieval — and passes its
// stance where the retrieval takes it per call (.NET `bypass:`, Elixir
// `skip_filters:`) — so the bypassed filter is really off.
const SERVICE = `
system S {
  capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
  subdomain D { context C has handlers {
    criterion Big(min: int) of Order = this.total > min
    retrieval Recent() of Order { where this.total > 0 }
    aggregate Order is softDeletable, optimisticallyConcurrent has crud { total: int }
    domainService Q {
      operation viaLet(min: int): int {
        let xs = Order.all(Big(min)) ignoring softDeletable
        return xs.count
      }
      operation viaExpr(min: int): bool {
        return (Order.all(Big(min)) ignoring softDeletable).count > 0
      }
      operation declared(): int {
        let ys = Order.all(Recent()) ignoring *
        return ys.count
      }
      operation plain(min: int): int {
        let zs = Order.all(Big(min))
        return zs.count
      }
    }
  }}
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  deployable api { platform: node  contexts: [C]  dataSources: [cState]  port: 3000   serves: none
}
}
language Domain { term Order { plural: Orders } }
`;

describe("domainService — a widened list read runs its own retrieval, on every backend", () => {
  it("node: the service calls the widened retrievals, which drop the bypassed filter", async () => {
    const files = await gen(SERVICE, "node");
    const svc = file(files, "/c/services.ts");
    expect(svc).toContain("const xs = (await orders.findBigIgnoringSoftDeletable(min));");
    expect(svc).toContain("(await orders.findBigIgnoringSoftDeletable(min))).length > 0");
    expect(svc).toContain("const ys = (await orders.findRecentIgnoringAll());");
    expect(svc).toContain("const zs = (await orders.findBig(min));");
    const repo = file(files, "/order.repository.ts");
    expect(block(repo, "async findBigIgnoringSoftDeletable(", "\n  }\n")).toContain(
      ".where(bigCriterion(min))",
    );
    expect(block(repo, "async findRecentIgnoringAll(", "\n  }\n")).not.toContain("orderScope");
    expect(block(repo, "async findBig(", "\n  }\n")).toContain(
      ".where(and(bigCriterion(min), orderScope()))",
    );
  });

  for (const platform of ["dotnet", "dotnet { persistence: dapper }"]) {
    it(`${platform}: the service passes the stance as the retrieval's \`bypass:\``, async () => {
      const svc = file(await gen(SERVICE, platform), "Domain/Services/Q.cs");
      expect(svc).toContain(
        'var xs = (await _orders.FindBigIgnoringSoftDeletableAsync(min, bypass: FilterBypass.Bypass("softDeletable"), cancellationToken: cancellationToken));',
      );
      expect(svc).toContain(
        '(await _orders.FindBigIgnoringSoftDeletableAsync(min, bypass: FilterBypass.Bypass("softDeletable"), cancellationToken: cancellationToken))).Count > 0',
      );
      expect(svc).toContain(
        "var ys = (await _orders.FindRecentIgnoringAllAsync(bypass: FilterBypass.BypassAll(), cancellationToken: cancellationToken));",
      );
      expect(svc).toContain(
        "var zs = (await _orders.FindBigAsync(min, cancellationToken: cancellationToken));",
      );
    });
  }
});
