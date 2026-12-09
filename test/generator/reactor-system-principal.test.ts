// ---------------------------------------------------------------------------
// Item 3 / ruling D1 (docs/decisions.md D-REACTOR-SYSTEM-PRINCIPAL): an event
// reactor that calls a `requires`-gated operation binds the SYSTEM principal
// and evaluates the gate against it — on all five backends.
//
// Before: the `.ddd` below validated `0 error(s)` and generated a reactor that
//   - node:   read an undeclared `currentUser` (tsc TS2304);
//   - .NET:   the same (CS0103);
//   - java:   the same (javac: cannot find symbol);
//   - python: called `o.finish()` with the gate silently DROPPED (fail-open —
//             the dispatcher never looked the operation up);
//   - elixir: called `finish_order(o, %{})`, so the context function's gate
//             read `nil.permissions` and crashed.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { honoProjectDirs, unboundSymbols } from "../_helpers/emitted-binding.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { pyFile } from "../_helpers/python-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string, gate: string) => `
system S {
  user { id: guid  permissions: string[] }
  subdomain D {
    permissions { close }
    context Ord {
      aggregate Order with crudish {
        code: string
        done: bool
        derived display: string = code
        operation finish() {
          requires ${gate}
          done := true
        }
      }
      repository Orders for Order { }
      event Shipped { order: Order id, at: datetime }
      aggregate Box with crudish {
        label: string
        derived display: string = label
        operation ship(o: Order id) { emit Shipped { order: o, at: now() } }
      }
      repository Boxes for Box { }
      workflow closeOrder {
        orderRef: Order id
        create(e: Shipped) by e.order {
          let o = Orders.get(e.order)
          o.finish()
        }
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Ord, kind: state, use: primary }
  deployable api { platform: ${platformSource(platform)}, contexts: [Ord], dataSources: [st], port: 3000, auth: required }
}`;

const GATE = "currentUser.isSystem || currentUser.permissions.contains(permissions.close)";

async function file(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(system(platform, GATE));
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  expect(hit, `${suffix} not emitted; got:\n${[...files.keys()].join("\n")}`).toBeDefined();
  return hit![1];
}

describe("reactor binds the system principal (ruling D1)", () => {
  it("node: binds `systemPrincipal()` and every emitted symbol is bound", async () => {
    const files = await generateSystemFiles(system("node", GATE));
    const wf = files.get("api/host/workflows.ts") ?? "";
    expect(wf).toContain("  const currentUser = systemPrincipal();");
    expect(wf).toMatch(
      /import \{[^}]*\bsystemPrincipal\b[^}]*\} from "\.\.\/platform\/auth\/middleware";/,
    );
    expect(wf).toContain("(currentUser.isSystem === true) ||");
    const mw = files.get("api/platform/auth/middleware.ts") ?? "";
    expect(mw).toContain("export function systemPrincipal(): User {");
    expect(mw).toContain("    isSystem: true,");
    // Every claim is EMPTY on the system principal — never the dev stub's grant.
    expect(mw).toContain("    permissions: [],");
    for (const dir of honoProjectDirs(files)) expect(unboundSymbols(files, dir)).toEqual([]);
  });

  it("dotnet: binds `User.SystemPrincipal(...)` in the notification handler", async () => {
    const h = await file("dotnet", "CloseOrderStartShippedHandler.cs");
    expect(h).toContain(
      "var currentUser = global::Api.Kernel.User.SystemPrincipal(RequestContext.Current?.CurrentUser);",
    );
    expect(h).toContain("currentUser.IsSystem ||");
    const user = await file("dotnet", "Auth/User.cs");
    expect(user).toContain("public static User SystemPrincipal(User? origin)");
    expect(user).toContain("public bool IsSystem { get; init; }");
  });

  it("java: binds `User.systemPrincipal(...)` in the @EventListener", async () => {
    const d = await file("java", "OrdDispatcher.java");
    expect(d).toContain(
      "var currentUser = User.systemPrincipal(CurrentUserAccessor.currentOrNull());",
    );
    expect(d).toContain("import com.loom.api.platform.auth.User;");
    expect(d).toContain("import com.loom.api.platform.auth.CurrentUserAccessor;");
    expect(d).toContain("currentUser.isSystem() ||");
  });

  it("python: binds `system_principal()` and KEEPS the operation's gate", async () => {
    const d = await file("python", "app/dispatch.py");
    expect(d).toContain("    current_user = system_principal()");
    expect(d).toContain("from app.platform.auth.user import system_principal");
    // The gate the route enforces is enforced here too — it was dropped before.
    expect(d).toContain(
      'raise ForbiddenError("Forbidden: currentUser.isSystem || currentUser.permissions.contains(permissions.close)")',
    );
    expect(d).toContain("from app.kernel.errors import ForbiddenError");
  });

  it("python, `tenantRegistry` tenancy: `system_principal_for()` returns a flat User", async () => {
    // Tenancy is flat, so a registry tree adds no path slot to the principal:
    // the factory returns the User it builds directly.
    const files = await generateSystemFiles(`
system S {
  user { id: guid  tenantId: string }
  tenancy by user.tenantId of Org
  subdomain D {
    context Acc {
      aggregate Org with crudish {
        name: string
        implements tenantRegistry
      }
      policy { write Org requires currentUser.isSystem }
    }
  }
  storage primary { type: postgres }
  resource st { for: Acc, kind: state, use: primary }
  deployable api { platform: python, contexts: [Acc], dataSources: [st], port: 3000, auth: required }
}`);
    const u = pyFile(files, "api/app/auth/user.py") ?? "";
    expect(u).toContain("def system_principal_for(origin: Mapping[str, object] | None) -> User:");
    expect(u).toContain("    return User(");
    // Absence check: the principal carries no hierarchy path.
    expect(u).not.toContain("org_path");
  });

  it("elixir: binds `system_principal/0` and threads it to the gated context fn", async () => {
    const s = await file("elixir", "close_order/start_shipped.ex");
    expect(s).toContain("current_user = ApiWeb.Platform.Auth.system_principal()");
    expect(s).toContain("Api.Ord.__apply_finish_order(o, %{}, current_user)");
    const auth = await file("elixir", "api_web/platform/auth.ex");
    expect(auth).toContain(
      "  def system_principal, do: system_principal_for(current_event_origin())",
    );
    expect(auth).toContain("Process.put(:current_principal, user)");
  });

  it("node: a NON-optional id claim is the empty id, cast — no unbound `Ids`", async () => {
    // corpus `auth-id-claim-stub.ddd`: the dev-stub zero-id arm emitted
    // `Ids.CustomerId(...)` into middleware.ts, which imports no `Ids` (TS2304).
    const files = await generateSystemFiles(`
system S {
  user { id: string  permissions: string[]  customerId: Customer id }
  subdomain D {
    context Shop {
      aggregate Customer with crudish { name: string }
      repository Customers for Customer { }
    }
  }
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable api { platform: node, contexts: [Shop], dataSources: [st], port: 3000, auth: required }
}`);
    const mw = files.get("api/platform/auth/middleware.ts") ?? "";
    const sp = mw.slice(mw.indexOf("export function systemPrincipal"));
    expect(sp).toContain('    customerId: "" as UserClaims["customerId"],');
    expect(sp).not.toContain("Ids.");
    for (const dir of honoProjectDirs(files)) expect(unboundSymbols(files, dir)).toEqual([]);
  });

  it("a reactor that never reads the principal binds nothing", async () => {
    const files = await generateSystemFiles(system("node", 'this.code != ""'));
    expect(files.get("api/host/workflows.ts") ?? "").not.toContain("systemPrincipal");
  });
});
