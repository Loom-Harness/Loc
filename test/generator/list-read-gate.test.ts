// The LIST read's gate, on all five backends at once — because the
// interesting property is that they AGREE, and for a long time they did not.
//
// Every aggregate serves one list endpoint (`GET /<aggs>`), backed by the
// repository read `all` enrichment injects — paged for a plain relational
// aggregate, a bare array for a `shape: document` one.  Either way the
// aggregate's read gate lands on it:
//
//     policy { read Order requires currentUser.role == "admin" }
//
// node/Hono and .NET emit a route per repository find, so `all` was just
// another entry and picked the gate up for free.  Java, Python and Elixir each
// special-case `all` OUT of their named-find loop (the list endpoint has a
// bespoke shape — paging controls, the `<Agg>Paged` envelope, Phoenix's
// `index`) and each then emitted that bespoke route without ever reading the
// find's `requires`.  Same `.ddd`, 403 on two backends and wide open on three —
// and every compile tier stayed green, because a missing guard is not a syntax
// error anywhere.
//
// Both shapes are pinned: the bare `T[]` list and the `paged` one, since
// each backend renders the two through different arms and the gate has to land
// in both.  The negative case is pinned too: an ungated aggregate emits no gate
// machinery at all (no principal binding, no accessor injection, no 403), so
// this can't pass by emitting a gate unconditionally.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { withPlurals } from "../_helpers/plurals.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const GATE = "requires currentUser.role == admin";

/** `bare`: a `shape: document` aggregate, whose `all` is an unpaged array. */
const system = (platform: string, bare: boolean, gate: string) => `system Shop {
  roles { admin }
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    context Orders has handlers {
      aggregate Order { code: string }
      ${gate ? `policy { read Order ${gate} }` : ""}
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg${bare ? ", shape: { Order: document }" : ""} }
  deployable api { platform: ${platformSource(platform)} contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 auth: required }
}`;

async function fileEndingWith(
  platform: string,
  bare: boolean,
  suffix: string,
  gate = "",
): Promise<string> {
  const files = await generateSystemFiles(withPlurals(system(platform, bare, gate)));
  for (const [path, content] of files) if (path.endsWith(suffix)) return content;
  throw new Error(`no generated file ending with ${suffix} (platform ${platform})`);
}

/** The five (platform, file, gate-guard, list-read call) tuples.  `guard` is the
 *  exact emitted 403 check; `read` is the query it must precede. */
const BACKENDS = [
  {
    name: "node",
    file: "sales-api/routes.ts",
    guard: (): string =>
      'if (!((!currentUser.isSystem) && (currentUser.role === "admin"))) throw new ForbiddenError(',
    read: "await orders.",
  },
  {
    name: "dotnet",
    file: "Queries/AllHandler.cs",
    guard: (): string =>
      'if (!(currentUser.Role == "admin")) throw new ForbiddenException("Forbidden: find all");',
    read: "_orders.",
  },
  {
    name: "java",
    file: "OrdersController.java",
    guard: (): string =>
      'if (!(Objects.equals(currentUser.role(), "admin"))) throw new ForbiddenException("Forbidden: find all");',
    read: "service.allOrder(",
  },
  {
    name: "python",
    file: "http/order_routes.py",
    guard: (): string => 'raise ForbiddenError("Forbidden: find all")',
    read: "repo.all(",
  },
  {
    name: "elixir",
    file: "/order_controller.ex",
    guard: (): string => '"Forbidden: find all"',
    read: "Orders.list_orders(",
  },
] as const;

for (const shape of ["bare", "paged"] as const) {
  describe(`list-read gate — ${shape} list`, () => {
    for (const b of BACKENDS) {
      it(`${b.name}: 403s BEFORE the list query runs`, async () => {
        const out = await fileEndingWith(b.name, shape === "bare", b.file, GATE);
        const gateAt = out.indexOf(b.guard());
        expect(gateAt, `gate not emitted on ${b.name}`).toBeGreaterThan(-1);
        const readAt = out.indexOf(b.read);
        expect(readAt, `list read not found on ${b.name}`).toBeGreaterThan(-1);
        // The guard runs first.  On node/python/elixir the gate and the read
        // share one handler; on dotnet/java they are the handler's first and
        // last statements.  Either way the order is the whole point: a gate
        // that ran after the query would already have read the rows.
        expect(readAt).toBeGreaterThan(gateAt);
      });
    }
  });
}

describe("an UNGATED list read emits no gate machinery", () => {
  // The mutation control.  Without this, emitting a gate unconditionally would
  // pass every assertion above.
  for (const b of BACKENDS) {
    it(`${b.name}: no 403, no principal binding`, async () => {
      const out = await fileEndingWith(b.name, true, b.file);
      expect(out).not.toContain("Forbidden: find all");
      expect(out).not.toContain('"admin"');
    });
  }
});
