// Hono emission for the `when` canCommand gate (criterion.md, use site 2).
//
// The operation evaluates the predicate against the loaded aggregate before
// its body runs — false throws DisallowedError, which the shared onError maps
// to a 409 "Disallowed" ProblemDetails — and a side-effect-free
// `GET /{id}/can_<op>` companion returns `{ allowed }` for UI enablement.  The
// api routes (`http/<api>-routes.ts`) dispatch into the context's scaffolded
// handlers (`http/<ctx>-dispatch.ts`); the gate itself is the domain method's
// first statement.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";

const SRC = `
  context Orders {
    enum OrderStatus { Draft, Shipped, Cancelled }
    aggregate Order {
      status: OrderStatus
      operation cancel() when this.status != Shipped && this.status != Cancelled {
        status := Cancelled
      }
    }
    repository Orders for Order { }
  }
`;

async function files(): Promise<Map<string, string>> {
  return generateBackendFiles(SRC, "node");
}

describe("hono routes — when canCommand gate", () => {
  it("gates the operation route with DisallowedError before the body", async () => {
    const f = await files();
    const domain = f.get("domain/order.ts")!;
    const method = domain.slice(domain.indexOf("public cancel(): void {"));
    const gate =
      "if (!(this._status !== OrderStatus.Shipped && this._status !== OrderStatus.Cancelled)) throw new DisallowedError(\"operation 'cancel' is not allowed in the current state of Order.\");";
    expect(method).toContain(gate);
    expect(method.indexOf(gate)).toBeLessThan(
      method.indexOf("this._status = OrderStatus.Cancelled"),
    );
    // The dispatch reaches the gated method; the route declares the 409 outcome.
    expect(f.get("http/orders-dispatch.ts")!).toContain("o.cancel();");
    expect(f.get("http/fixtureApi-routes.ts")!).toContain(
      '409: { description: "Conflict", content: { "application/problem+json": { schema: ProblemDetails } } },',
    );
  });

  it("emits the side-effect-free can_<op> companion route", async () => {
    const f = await files();
    const r = f.get("http/fixtureApi-routes.ts")!;
    expect(r).toContain('path: "/orders/{id}/can_cancel"');
    expect(r).toContain('method: "get"');
    expect(r).toContain("schema: z.object({ allowed: z.boolean() })");
    expect(r).toContain("await dispatchCanCancelOrderQuery(db, events, query);");
    const can = f.get("http/orders-dispatch.ts")!;
    const handler = can.slice(can.indexOf("export async function dispatchCanCancelOrderQuery"));
    expect(handler).toContain(
      "return ({ allowed: ((o.status !== OrderStatus.Shipped && o.status !== OrderStatus.Cancelled)) }) as unknown;",
    );
    // Side-effect-free: no save, no domain call.
    expect(handler).not.toContain(".save(");
    expect(handler).not.toContain("o.cancel(");
  });

  it("maps DisallowedError to a 409 Disallowed ProblemDetails in onError", async () => {
    const r = (await files()).get("http/fixtureApi-routes.ts")!;
    expect(r).toContain("if (err instanceof DisallowedError) {");
    expect(r).toContain('return problem(409, "Disallowed", err.message, "problem.state-gate");');
  });

  it("an ungated operation emits no gate, can-route, or 409", async () => {
    const out = await generateBackendFiles(
      `
        context Orders {
          aggregate Plain {
            note: string
            operation touch() { note := "x" }
          }
          repository Plains for Plain { }
        }
      `,
      "node",
    );
    const surface = [...out].filter(([p]) => p.startsWith("http/") || p.startsWith("domain/plain"));
    expect(surface.length).toBeGreaterThan(0);
    for (const [, r] of surface) {
      expect(r).not.toContain("DisallowedError(");
      expect(r).not.toContain("can_touch");
    }
  });
});
