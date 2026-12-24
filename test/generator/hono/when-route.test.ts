// Hono emission for the `when` canCommand gate (criterion.md, use site 2).
//
// The operation route evaluates the predicate against the loaded aggregate
// before the body runs — false throws DisallowedError, which the shared
// onError maps to a 409 "Disallowed" ProblemDetails — and a side-effect-free
// `GET /{id}/can_<op>` companion returns `{ allowed }` for UI enablement.

import { describe, expect, it } from "vitest";
import { generateBackendFiles } from "../../_helpers/generate.js";
import { nodeFile } from "../../_helpers/node-layout.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = `
  context Orders {
    enum OrderStatus { Draft, Shipped, Cancelled }
    aggregate Order {
      status: OrderStatus
      operation cancel() when this.status != Shipped && this.status != Cancelled {
        status := Cancelled
      }
    }
  }
`;

async function emitted(): Promise<Map<string, string>> {
  return generateBackendFiles(withPlurals(SRC), "node");
}

async function routes(): Promise<string> {
  return nodeFile(await generateBackendFiles(withPlurals(SRC), "node"), "http/order.routes.ts")!;
}

describe("hono routes — when canCommand gate", () => {
  it("gates the operation with DisallowedError before the body", async () => {
    const files = await emitted();
    // The `when` gate runs inside the aggregate method, ahead of the body.
    expect(nodeFile(files, "domain/order.ts")!).toContain(
      "if (!(this._status !== OrderStatus.Shipped && this._status !== OrderStatus.Cancelled)) throw new DisallowedError(\"operation 'cancel' is not allowed in the current state of Order.\");",
    );
    // The route declares the 409 outcome.
    const api = [...files].find(([k]) => k.endsWith("-api/routes.ts"))![1];
    expect(api).toContain(
      '409: { description: "Conflict", content: { "application/problem+json": { schema: ProblemDetails } } },',
    );
  });

  it("emits the side-effect-free can_<op> companion route", async () => {
    const files = await emitted();
    const api = [...files].find(([k]) => k.endsWith("-api/routes.ts"))![1];
    const dispatch = [...files].find(([k]) => k.endsWith("orders/dispatch.ts"))![1];
    expect(api).toContain('path: "/orders/{id}/can_cancel"');
    expect(api).toContain("schema: z.object({ allowed: z.boolean() })");
    expect(dispatch).toContain(
      "return ({ allowed: ((order.status !== OrderStatus.Shipped && order.status !== OrderStatus.Cancelled)) }) as { allowed: boolean };",
    );
  });

  it("maps DisallowedError to a 409 Disallowed ProblemDetails in onError", async () => {
    const r = await routes();
    expect(r).toContain("if (err instanceof DisallowedError) {");
    expect(r).toContain('return problem(409, "Disallowed", err.message, "problem.state-gate");');
  });

  it("an ungated operation emits no gate, can-route, or 409", async () => {
    const files = await generateBackendFiles(
      withPlurals(`
        context Orders {
          aggregate Plain {
            note: string
            operation touch() { note := "x" }
          }
        }
      `),
      "node",
    );
    const r = nodeFile(files, "http/plain.routes.ts")!;
    expect(r).not.toContain("DisallowedError(");
    expect(r).not.toContain("can_touch");
  });
});
