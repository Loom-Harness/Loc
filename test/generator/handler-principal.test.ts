// A routed `queryHandler` / `commandHandler` whose body reads `currentUser` —
// a `requires` gate (`getHandler` splices the aggregate's `policy { read … }`
// gate into the handler it generates) or its `return` expression — must bind
// the principal before the rendered body names it.  Each backend threads it
// the way its workflows and paged-run handlers already do:
//
//   node   — the route reads it off the request context.
//   python — the handler takes `current_user: User`; the route binds it from
//            `request.state.current_user` and passes it.
//   .NET   — the Mediator handler injects `ICurrentUserAccessor` (EF and
//            Dapper alike) and binds `var currentUser = _currentUser.User;`.
//   java   — the `@Service` handler injects `CurrentUserAccessor` and binds
//            `var currentUser = currentUserAccessor.user();`.
//   elixir — `run(params, current_user \\ nil)`; the routes controller passes
//            the conn's `current_user`.
//
// A handler that never reads it emits byte-identically to a model with no
// principal-reading handler at all.  The compile-tier proof is the generated
// project building on all five (tsc / ruff + mypy --strict / dotnet build
// /warnaserror / gradle -Werror / mix compile --warnings-as-errors).
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
import { pyFunction } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const USER_HANDLERS = `
      query FindForAgent { s: string }
      queryHandler FindForAgent(q: FindForAgent): Ticket[] requires currentUser.role == agent {
        let r = Ticket.all(BySubject(q.s))
        return r
      }
      query WhoAmI { }
      queryHandler WhoAmI(q: WhoAmI): string {
        return currentUser.id
      }`;
const USER_ROUTES = `
    route GET "/agent_tickets/{s}" send Tickets.FindForAgent
    route GET "/whoami" send Tickets.WhoAmI`;

/** Hand-written routed handlers: a gated one, one returning a principal
 *  field, and a plain control.  `withUser: false` drops the first two. */
const handWritten = (platform: string, withUser = true): string => `
system Sys {
  roles { agent }
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    context Tickets has handlers {
      aggregate Ticket has crud { subject: string open: bool }
      criterion BySubject(s: string) of Ticket = this.subject == s${withUser ? USER_HANDLERS : ""}
      query FindPlain { s: string }
      queryHandler FindPlain(q: FindPlain): Ticket[] {
        let r = Ticket.all(BySubject(q.s))
        return r
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary, index: [Ticket.subject] }
  api Api has routes(of: S) {${withUser ? USER_ROUTES : ""}
    route GET "/plain_tickets/{s}" send Tickets.FindPlain
  }
  deployable api { platform: ${platformSource(platform)}  contexts: [Tickets]  serves: Api  dataSources: [st]  port: 3000  auth: required }
}
`;

/** `getHandler` over a read-gated aggregate — the gate is spliced into the
 *  generated `GetTicketBySubject` handler. */
const scaffolded = (platform: string): string => `
system Sys {
  roles { agent }
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    context Tickets has handlers, getHandler(of: BySubject) {
      aggregate Ticket { subject: string open: bool }
      criterion BySubject(s: string) of Ticket = this.subject == s
      policy { read Ticket requires currentUser.role == agent }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary, index: [Ticket.subject] }
  api Api has routes(of: S), getRoute(of: BySubject)
  deployable api { platform: ${platformSource(platform)}  contexts: [Tickets]  serves: Api  dataSources: [st]  port: 3000  auth: required }
}
`;

const DAPPER = "dotnet { persistence: dapper }";

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = dotnetPaths(m, suffix)[0];
  expect(key, `${suffix} not emitted (have: ${[...m.keys()].join(", ")})`).toBeDefined();
  return m.get(key!)!;
}

/** The control handler's file is byte-identical whether or not the model
 *  also declares principal-reading handlers. */
async function expectPlainUnchanged(platform: string, suffix: string): Promise<void> {
  // A python handler shares its context's `service.py` with the others.
  const only = (text: string): string =>
    platform === "python" ? pyFunction(text, suffix.split("/").pop()!.replace(/\.py$/, "")) : text;
  const withUser = only(
    fileEndingWith(await generateSystemFiles(withPlurals(handWritten(platform))), suffix),
  );
  const without = only(
    fileEndingWith(await generateSystemFiles(withPlurals(handWritten(platform, false))), suffix),
  );
  expect(withUser).toBe(without);
  expect(withUser).not.toMatch(/current_?user/i);
}

describe("a routed handler that reads currentUser binds it", () => {
  it("node: the body binds currentUser off its work, and the route that only sends does not", async () => {
    const bind = "const currentUser = work.caller.user;";
    const files = await generateSystemFiles(withPlurals(handWritten("node")));
    const dispatch = fileEndingWith(files, "tickets/dispatch.ts");
    // Gated handler + return-expression handler each bind it; the plain one does not.
    expect(dispatch.split(bind).length - 1).toBe(2);
    expect(fileEndingWith(files, "api/routes.ts")).not.toContain("currentUser");
    expect(dispatch).toContain(
      'if (!((!currentUser.isSystem) && (currentUser.role === "agent"))) throw new ForbiddenError(',
    );
    const plain = fileEndingWith(
      await generateSystemFiles(withPlurals(handWritten("node", false))),
      "api/routes.ts",
    );
    expect(plain).not.toContain("currentUser");
    const scaff = fileEndingWith(
      await generateSystemFiles(withPlurals(scaffolded("node"))),
      "tickets/dispatch.ts",
    );
    expect(scaff).toContain(bind);
  });

  for (const [label, platform] of [
    [".NET (EF)", "dotnet"],
    [".NET (Dapper)", DAPPER],
  ] as const) {
    it(`${label}: the Mediator handler injects ICurrentUserAccessor`, async () => {
      const files = await generateSystemFiles(withPlurals(handWritten(platform)));
      for (const suffix of [
        "Application/Tickets/Queries/FindForAgentHandler.cs",
        "Application/Handlers/WhoAmIHandler.cs",
      ]) {
        const h = fileEndingWith(files, suffix);
        expect(h).toContain("using Api.Platform.Auth;");
        expect(h).toContain("private readonly ICurrentUserAccessor _currentUser;");
        expect(h).toContain("ICurrentUserAccessor currentUser)");
        expect(h).toContain("_currentUser = currentUser;");
        expect(h).toContain("        var currentUser = _currentUser.User;\n");
      }
      const scaff = await generateSystemFiles(withPlurals(scaffolded(platform)));
      expect(
        fileEndingWith(scaff, "Application/Tickets/Queries/GetTicketBySubjectHandler.cs"),
      ).toContain("var currentUser = _currentUser.User;");
      await expectPlainUnchanged(platform, "Application/Tickets/Queries/FindPlainHandler.cs");
    });
  }

  it("java: the @Service handler injects CurrentUserAccessor", async () => {
    const files = await generateSystemFiles(withPlurals(handWritten("java")));
    for (const suffix of ["/FindForAgentHandler.java", "/WhoAmIHandler.java"]) {
      const h = fileEndingWith(files, suffix);
      expect(h).toContain("import com.loom.api.platform.auth.CurrentUserAccessor;");
      expect(h).toContain("    private final CurrentUserAccessor currentUserAccessor;");
      expect(h).toContain("this.currentUserAccessor = currentUserAccessor;");
      expect(h).toContain("        var currentUser = currentUserAccessor.user();\n");
    }
    const scaff = await generateSystemFiles(withPlurals(scaffolded("java")));
    expect(fileEndingWith(scaff, "/GetTicketBySubjectHandler.java")).toContain(
      "var currentUser = currentUserAccessor.user();",
    );
    await expectPlainUnchanged("java", "/FindPlainHandler.java");
  });

  // A tenant-scoped retrieval reads the actor off `opts[:current_user]`; the
  // single-row criterion read `getHandler` generates must pass it, or the
  // `tenant_id == ^nil` conjunct matches no row and every GET is a 404.
  it("elixir: a single-row criterion read over a tenantOwned aggregate passes the actor", async () => {
    const files = await generateSystemFiles(
      withPlurals(`
system Ten {
  roles { agent }
  user { id: guid  tenantId: Organization id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sales {
    tenancy using Organization
    context Orders has handlers, getHandler(of: ByCode) {
      aggregate Order is tenantOwned, optimisticallyConcurrent has crud { code: string }
      criterion ByCode(c: string) of Order = this.code == c
      query CodeTaken { c: string }
      queryHandler CodeTaken(q: CodeTaken): bool {
        let o = Order.find(ByCode(q.c))
        return o != null
      }
    }
    context Accounts has handlers {
      aggregate Organization is optimisticallyConcurrent { name: string }
    }
  }
  api OrdersApi has routes(of: Sales), getRoute(of: ByCode)
  storage pg { type: postgres }
  resource ordersState { for: Orders, kind: state, use: pg, index: [Order.code] }
  resource accountsState { for: Accounts, kind: state, use: pg }
  deployable d { platform: elixir design: coreComponents  contexts: [Orders, Accounts]  dataSources: [ordersState, accountsState]  serves: OrdersApi  port: 4000  auth: required tenant: user.tenantId }
}
`),
    );
    const h = fileEndingWith(files, "handlers/get_order_by_code.ex");
    expect(h).toContain("def run(params, current_user \\\\ nil) when is_map(params) do");
    expect(h).toContain("Orders.find_orders_by_code(c, limit: 1, current_user: current_user)");
    // The route sends the query record to the dispatch entry with the actor,
    // which hands both to the handler.
    expect(fileEndingWith(files, "/orders_api_routes_controller.ex")).toContain(
      "Dispatch.get_order_by_code(params, Map.get(conn.assigns, :current_user))",
    );
    expect(fileEndingWith(files, "orders/dispatch.ex")).toContain(
      "do: D.Orders.Handlers.GetOrderByCode.run(record, current_user)",
    );
    // The same read as a plain `let` (no `if let`).
    expect(fileEndingWith(files, "handlers/code_taken.ex")).toContain(
      "Orders.find_orders_by_code(c, limit: 1, current_user: current_user)",
    );
  });
});
