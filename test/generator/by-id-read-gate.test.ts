// The BY-ID read's gate, on all five backends at once.
//
// Every non-abstract aggregate serves `GET /<aggs>/{id}`.  Under `api X from S`
// the route dispatches to the scaffolded `GetOrderById` query handler (node:
// `http/<ctx>-dispatch.ts`, java/python: the application handler), which is
// gated by the aggregate's read gate, the same line that gates the list read:
//
//     policy { read Order requires currentUser.role == "admin" }
//
// What is pinned here, per backend:
//   - the gate is rendered on the `/{id}` route, and it runs BEFORE the
//     load — a gate after the load
//     would already have read the row, and would turn the route into an
//     existence oracle (404 vs 403) for a refused caller;
//   - the negative control: without a read gate, the `/{id}` route carries no
//     gate machinery at all, so none of the above can pass by emitting a gate
//     unconditionally.
//
// Plus the elixir EVENT-SOURCED controller, which is a separate emitter that
// must consult the read gate on both `index` and `show`.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

const GATE = 'requires currentUser.role == "admin"';

const system = (platform: string, aggMods = "", gate = "") => `system Shop {
  user { id: string role: string }
  subdomain Sales {
    context Orders {
      aggregate Order${aggMods} {
        code: string
        ${aggMods ? "create(code: string) { emit OrderOpened { code: code } }\n        apply(e: OrderOpened) { code := e.code }" : ""}
      }
      ${aggMods ? "event OrderOpened { code: string }" : ""}
      repository Orders for Order
      ${gate ? `policy { read Order ${gate} }` : ""}
    }
  }
  api SalesApi from Sales
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: ${aggMods ? "eventLog" : "state"}, use: pg }
  deployable api { platform: ${platform} contexts: [Orders] dataSources: [ordersState] serves: SalesApi port: 8080 auth: required }
}`;

async function fileEndingWith(src: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(src);
  for (const [path, content] of files) if (path.endsWith(suffix)) return content;
  throw new Error(`no generated file ending with ${suffix}`);
}

/** `region(out)` cuts the by-id handler out of the file; `guard` is the exact
 *  emitted 403 check; `read` is the load it must precede. */
const BACKENDS = [
  {
    name: "node",
    file: "http/orders-dispatch.ts",
    region: (out: string): string =>
      sliceFrom(out, "export async function dispatchGetOrderByIdQuery(", "\n}\n"),
    guard:
      'if (!(currentUser.role === "admin")) throw new ForbiddenError("Forbidden: read Order requires currentUser.role == \\"admin\\"");',
    read: "orders.getById(",
  },
  {
    name: "dotnet",
    file: "Queries/GetOrderByIdHandler.cs",
    region: (out: string): string => out,
    guard:
      'if (!(currentUser.Role == "admin")) throw new ForbiddenException("Forbidden: find byId");',
    read: "_repo.GetByIdAsync(",
  },
  {
    name: "java",
    file: "GetOrderByIdHandler.java",
    region: (out: string): string => sliceFrom(out, "public Order handle(", "\n    }"),
    guard:
      'if (!(Objects.equals(currentUser.role(), "admin"))) throw new ForbiddenException("Forbidden: read Order requires currentUser.role == \\"admin\\"");',
    read: "ordersRepository.getById(",
  },
  {
    name: "python",
    file: "application/get_order_by_id.py",
    region: (out: string): string => sliceFrom(out, "async def get_order_by_id(", "\n\n"),
    guard: 'raise ForbiddenError("Forbidden: read Order requires currentUser.role == \\"admin\\"")',
    read: "orders.get_by_id(",
  },
  {
    name: "elixir",
    file: "controllers/order_controller.ex",
    region: (out: string): string => sliceFrom(out, "def show(conn", "\n  end\n"),
    guard: '"Forbidden: find byId"',
    read: "Orders.get_order(",
  },
] as const;

function sliceFrom(out: string, start: string, end: string): string {
  const at = out.indexOf(start);
  if (at < 0) throw new Error(`region start not found: ${start}`);
  const stop = out.indexOf(end, at);
  return out.slice(at, stop < 0 ? undefined : stop);
}

describe("by-id read gate — GET /<aggs>/{id}", () => {
  for (const b of BACKENDS) {
    it(`${b.name}: 403s BEFORE the by-id load`, async () => {
      const out = await fileEndingWith(system(b.name, "", GATE), b.file);
      const handler = b.region(out);
      const gateAt = handler.indexOf(b.guard);
      expect(gateAt, `gate not on the /{id} route on ${b.name}`).toBeGreaterThan(-1);
      const readAt = handler.indexOf(b.read);
      expect(readAt, `by-id load not found on ${b.name}`).toBeGreaterThan(-1);
      expect(readAt).toBeGreaterThan(gateAt);
    });
  }
});

describe("an UNGATED by-id read emits no gate machinery", () => {
  // The mutation control: without it, emitting a gate unconditionally would
  // pass every assertion above.
  for (const b of BACKENDS) {
    it(`${b.name}: no 403, no principal read on the /{id} route`, async () => {
      const out = await fileEndingWith(system(b.name), b.file);
      const handler = b.region(out);
      expect(handler).not.toContain("Forbidden");
      expect(handler).not.toContain('"admin"');
    });
  }
});

describe("the by-id route declares 403 only when gated", () => {
  it("node: 403 in the /{id} route's declared responses", async () => {
    const gated = await fileEndingWith(system("node", "", GATE), "http/salesApi-routes.ts");
    const ungated = await fileEndingWith(system("node"), "http/salesApi-routes.ts");
    const responses = (s: string): string => sliceFrom(s, 'operationId: "getOrderById"', "}),");
    expect(responses(gated)).toContain("403:");
    expect(responses(ungated)).not.toContain("403:");
  });
});

describe("elixir event-sourced controller honours the list AND by-id gates", () => {
  it("gates `index` and `show` before their loads", async () => {
    const out = await fileEndingWith(
      system("elixir", " persistedAs: eventLog", GATE),
      "controllers/order_controller.ex",
    );
    const index = sliceFrom(out, "def index(conn", "\n  end\n");
    const show = sliceFrom(out, "def show(conn", "\n  end\n");
    for (const [action, label, read] of [
      [index, "Forbidden: find all", "Orders.list_orders("],
      [show, "Forbidden: find byId", "Orders.get_order("],
    ] as const) {
      const gateAt = action.indexOf(label);
      expect(gateAt, `${label} gate missing`).toBeGreaterThan(-1);
      expect(action.indexOf(read)).toBeGreaterThan(gateAt);
    }
  });

  it("emits no gate when the aggregate has no read gate", async () => {
    const out = await fileEndingWith(
      system("elixir", " persistedAs: eventLog"),
      "controllers/order_controller.ex",
    );
    expect(sliceFrom(out, "def index(conn", "\n  end\n")).not.toContain("Forbidden");
    expect(sliceFrom(out, "def show(conn", "\n  end\n")).not.toContain("Forbidden");
  });
});

// Under `denyByDefault` (owner decision 2026-10-11) an UNGATED
// by-id read fails CLOSED at runtime: enrichment synthesises a deny gate and
// every backend refuses `/{id}` with 403 before the load.  The build only
// warns (`loom.default-deny-by-id-ungated`) for one release.  Two compilers
// fold a literal-false condition into a build failure (C# CS0162 under
// `/warnaserror`, Elixir 1.18's typing violation), so those two spell the
// deny opaquely — pinned here so a "simplification" back to `false` fails.
const AUTH_LINE = (enforcement: string) =>
  `auth { enforcement: ${enforcement}  oidc { issuer: "https://idp.example.com"  clientId: "app" } }`;
const withAuth = (src: string, enforcement: string): string =>
  src.replace(
    "  user { id: string role: string }\n",
    `  user { id: string role: string }\n  ${AUTH_LINE(enforcement)}\n`,
  );

const DENY_GUARD: Record<(typeof BACKENDS)[number]["name"], string> = {
  node: "if (!(false)) throw new ForbiddenError(",
  dotnet:
    'if (!(System.Array.Empty<object>().Length != 0)) throw new ForbiddenException("Forbidden: find byId");',
  java: "if (!(false)) throw new ForbiddenException(",
  python: "raise ForbiddenError(",
  elixir: "if not (Enum.member?([], :default_deny)) do",
};

describe("denyByDefault: an UNGATED by-id read is refused at runtime (403)", () => {
  for (const b of BACKENDS) {
    it(`${b.name}: deny gate BEFORE the by-id load`, async () => {
      const out = await fileEndingWith(withAuth(system(b.name), "denyByDefault"), b.file);
      const handler = b.region(out);
      const gateAt = handler.indexOf(DENY_GUARD[b.name]);
      expect(gateAt, `deny gate not on the /{id} route on ${b.name}`).toBeGreaterThan(-1);
      expect(handler.indexOf(b.read)).toBeGreaterThan(gateAt);
    });

    it(`${b.name}: \`enforcement: opt\` keeps the route open`, async () => {
      const out = await fileEndingWith(withAuth(system(b.name), "opt"), b.file);
      expect(b.region(out)).not.toContain("Forbidden");
    });
  }

  it("node: the ungated LIST read is denied too, and both routes declare 403", async () => {
    const src = withAuth(system("node"), "denyByDefault");
    const list = await fileEndingWith(src, "http/order.routes.ts");
    expect(list).toContain('if (!(false)) throw new ForbiddenError("Forbidden: find all");');
    const api = await fileEndingWith(src, "http/salesApi-routes.ts");
    expect(sliceFrom(api, 'operationId: "getOrderById"', "}),")).toContain("403:");
  });
});
