// ---------------------------------------------------------------------------
// D-REACTOR-SYSTEM-PRINCIPAL: an event reactor that sends a command whose
// handler calls a `requires`-gated operation runs that handler as the SYSTEM
// principal, which the gate is evaluated against.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { honoProjectDirs, unboundSymbols } from "../_helpers/emitted-binding.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { workflowText } from "../_helpers/node-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string, gate: string) => `
system S {
  user { id: guid  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    permissions { close }
    context Ord {
      response OrderResponse { code: string  done: bool }
      response BoxResponse { label: string }
      aggregate Order has crud {
        code: string
        done: bool
        derived display: string = code
        operation finish() requires ${gate} {
          done := true
        }
      }
      event Shipped { order: Order id, at: datetime }
      aggregate Box has crud {
        label: string
        derived display: string = label
        operation ship(o: Order id) { emit Shipped { order: o, at: now() } }
      }
      command FinishOrder { id: Order id }
      commandHandler FinishOrder(cmd: FinishOrder) {
        let o = Order.get(cmd.id)
        o.finish()
      }

      workflow closeOrder {
        orderRef: Order id
        create(e: Shipped) by e.order {
          send FinishOrder { id: e.order }
        }
      }
    }
  }
  storage primary { type: postgres }
  resource st { for: Ord, kind: state, use: primary }
  deployable api { platform: ${platformSource(platform)}, contexts: [Ord], resources: [st], port: 3000, auth: required, serves: none }
}`;

const GATE = "currentUser.isSystem or currentUser.permissions.contains(permissions.close)";

async function file(platform: string, suffix: string): Promise<string> {
  const files = await generateSystemFiles(system(platform, GATE));
  const hitPath = dotnetPaths(files, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, files.get(hitPath)!] as const);
  expect(hit, `${suffix} not emitted; got:\n${[...files.keys()].join("\n")}`).toBeDefined();
  return hit![1];
}

describe("reactor binds the system principal (ruling D1)", () => {
  it("node: runs in the event's frame and every emitted symbol is bound", async () => {
    const files = await generateSystemFiles(system("node", GATE));
    const relay = files.get("api/host/outbox.ts") ?? "";
    // The reaction is handed its event's origin, whose caller is the system principal.
    expect(relay).toContain(" as unknown as Events.DomainEvent, origin ?? null)");
    expect(files.get("api/ord/order.gates.ts") ?? "").toContain(
      "work.caller.user.isSystem !== true && ",
    );
    const mw = files.get("api/platform/auth/middleware.ts") ?? "";
    expect(mw).toContain("export function systemPrincipalFor(origin: EventOrigin | null): User {");
    expect(mw).toContain("    isSystem: true,");
    // Every claim is EMPTY on the system principal.
    expect(mw).toContain("    permissions: [],");
    for (const dir of honoProjectDirs(files)) expect(unboundSymbols(files, dir)).toEqual([]);
  });

  it("java: binds `User.systemPrincipal(...)` in the @EventListener", async () => {
    const d = await file("java", "OrdEventListener.java");
    expect(d).toContain(
      "var currentUser = User.systemPrincipal(CurrentUserAccessor.currentOrNull());",
    );
    expect(d).toContain("import com.loom.api.platform.auth.User;");
    expect(d).toContain("import com.loom.api.platform.auth.CurrentUserAccessor;");
    expect(await file("java", "FinishOrderHandler.java")).toContain("currentUser.isSystem() ||");
  });

  it("node: a NON-optional id claim is missing, cast — no unbound `Ids`", async () => {
    // middleware.ts imports no `Ids`, so an `Ids.CustomerId(...)` there is TS2304.
    const files = await generateSystemFiles(
      `
system S {
  user { id: string  permissions: string[]  customerId: Customer id }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context Shop has handlers {
      aggregate Customer is optimisticallyConcurrent, has crud { name: string }
    }
  }
  storage primary { type: postgres }
  resource st { for: Shop, kind: state, use: primary }
  deployable api { platform: node, contexts: [Shop], resources: [st], port: 3000, auth: required, serves: none
}
}`,
      { wholeHelpers: true },
    );
    const mw = files.get("api/platform/auth/middleware.ts") ?? "";
    const sp = mw.slice(mw.indexOf("export function systemPrincipalFor"));
    expect(sp).toContain('    customerId: null as unknown as UserClaims["customerId"],');
    expect(sp).not.toContain("Ids.");
    for (const dir of honoProjectDirs(files)) expect(unboundSymbols(files, dir)).toEqual([]);
  });

  it("a reactor that never reads the principal binds nothing", async () => {
    const files = await generateSystemFiles(system("node", 'this.code != ""'));
    expect(workflowText(files)).not.toContain("systemPrincipal");
  });
});
