// Server-sourced create-path defaults — the BACKEND half of `now()` /
// `currentUser.*` field defaults (the frontend half, which fetches nothing, is
// `server-sourced-default.test.ts`).
//
// A non-constant default can't ride the wire as a serializer `.default(...)`:
// a Zod default literal is evaluated ONCE at schema build (module load), so
// `.default(new Date())` freezes every omitted row to the server's boot time.
// Instead the field is wire-OPTIONAL and the create handler applies the
// per-request value (`body.X ?? now()` / `?? currentUser.*`) — authoritative
// server-side, so a raw client that omits the field still gets the real value.

import { describe, expect, it } from "vitest";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";

const HONO = (field: string, extra = "") => `
  system S {
    ${extra}
    subdomain Sales {
      context Sales has handlers {
        aggregate Order has crud {
          customerId: string
          ${field}
        }
      }
    }
    api SalesApi has routes(of: Sales)
    storage db { type: postgres }
    resource st { for: Sales, kind: state, use: db }
    deployable api { platform: node contexts: [Sales] resources: [st] serves: SalesApi port: 3000${extra ? " auth: required" : ""} }
  }
`;

function routesOf(files: Map<string, string>): string {
  const hit = [...files.entries()].find(([k]) => k.endsWith("order.schemas.ts"));
  if (!hit) throw new Error("no order.schemas.ts");
  return hit[1];
}

/** The api unit's router: the scaffolded create route builds the command. */
function apiRoutesOf(files: Map<string, string>): string {
  const hit = [...files.entries()].find(([k]) => k.endsWith("-api/routes.ts"));
  if (!hit) throw new Error("no <api>/routes.ts");
  return hit[1];
}

describe("server-sourced create-path defaults — Hono", () => {
  it("a now() default is wire-optional and coalesced per-request (not a frozen wire default)", async () => {
    const files = await generateSystemFiles(HONO("createdAt: datetime = now()"));
    const routes = routesOf(files);
    // Wire field is optional — NOT a boot-frozen `.default(new Date())`.
    // (The declared ISO-datetime string parser replaced `z.coerce.date()` —
    // schemathesis F7, same wire declaration, no cross-type coercion.)
    expect(routes).toMatch(
      /createdAt:\s*z\.string\(\)\.datetime\(\{ offset: true, local: true \}\)\.transform\(\(s: string\) => new Date\(s\)\)\.optional\(\)/,
    );
    expect(routes).not.toMatch(/createdAt:[^\n]*\.default\(new Date\(\)\)/);
    // The factory coalesces the per-request value: omitted → a fresh `new Date()`.
    expect(apiRoutesOf(files)).toMatch(
      /const cmd = \{[^}]*createdAt: requestBody\.createdAt !== undefined \? requestBody\.createdAt : new Date\(\)[^}]*\};/,
    );
  });

  it("a currentUser.* default binds the ambient principal and coalesces", async () => {
    const files = await generateSystemFiles(
      HONO(
        "ownerId: string = currentUser.tenantId",
        "user { tenantId: string }  auth { provider: keycloak  enforcement: opt }",
      ),
    );
    const routes = routesOf(files);
    expect(routes).toMatch(
      /ownerId:\s*z\.string\(\)\.refine\(\(s: string\) => !s\.includes\("\\u0000"\)\)\.optional\(\)/,
    );
    // The route binds the principal ahead of the record.
    const api = apiRoutesOf(files);
    expect(api).toMatch(
      /const work = requestWork\(c\);\n\s*const currentUser = work\.caller\.user;/,
    );
    expect(api).toMatch(
      /const cmd = \{[^}]*ownerId: requestBody\.ownerId !== undefined \? requestBody\.ownerId : currentUser\.tenantId[^}]*\};/,
    );
  });

  it("a CONSTANT default is unchanged — still a wire `.default(...)`", async () => {
    const routes = routesOf(await generateSystemFiles(HONO(`status: string = "draft"`)));
    expect(routes).toMatch(
      /status:\s*z\.string\(\)\.refine\(\(s: string\) => !s\.includes\("\\u0000"\)\)\.default\("draft"\)/,
    );
    // The create schema only: the merge-patch update takes every key optional
    // (RS-47), which is not a default.
    const create = routes.slice(
      routes.indexOf("const CreateOrderRequest"),
      routes.indexOf("\n})", routes.indexOf("const CreateOrderRequest")),
    );
    expect(create).toContain("status:");
    expect(create).not.toMatch(/status:[^\n]*\.optional\(\)/);
  });
});
