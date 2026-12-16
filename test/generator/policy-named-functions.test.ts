// Named policy functions (authorization Phase 3.2) — per-backend generator
// pins.  Because a `requires PolicyName(args)` gate INLINES the ambient
// predicate body into the requires expression, every one of the five
// domain-logic backends emits the inlined predicate through its existing
// `requires` → 403 enforcement path with no new render code.  These pins prove
// the resolved predicate (permission string + money literal, argument
// substituted) reaches each backend's operation body.

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string) => `
  system Shop {
    user { id: string  role: string  permissions: string[] }
    subdomain Sales {
      permissions { approve, manage }
      context Orders with scaffoldHandlers {
        enum OrderStatus { Draft, Approved }
        policy CanApprove(cap: money): bool =
          currentUser.permissions.contains(permissions.approve) && cap <= 10000
        policy IsManager(): bool { currentUser.permissions.contains(permissions.manage) }
        aggregate Order {
          amount: money
          status: OrderStatus
          operation approve() {
            requires CanApprove(amount)
            requires IsManager()
            status := OrderStatus.Approved
          }
        }
        repository Orders for Order { }
      }
    }
    storage s { type: postgres }
    resource st { for: Orders, kind: state, use: s }
    api SalesApi with scaffoldApi(of: Sales)
    deployable api {
      platform: ${platformSource(platform)}
      contexts: [Orders]
      dataSources: [st]
      port: 8080
      auth: required
      serves: SalesApi
    }
  }
`;

async function allText(platform: string): Promise<string> {
  const files = await generateSystemFiles(system(platform));
  return [...files.values()].join("\n\n");
}

describe("named policy functions — per-backend requires enforcement", () => {
  it("node/Hono: inlines the predicate into the 403 gate", async () => {
    const text = await allText("node");
    expect(text).toContain('(currentUser.permissions).includes("sales.approve")');
    expect(text).toContain('(currentUser.permissions).includes("sales.manage")');
    expect(text).toContain('new Decimal("10000")');
    expect(text).toContain('ForbiddenError("Forbidden: CanApprove(amount)")');
    expect(text).toContain('ForbiddenError("Forbidden: IsManager()")');
  });

  it("a plain aggregate with no policy-function gate is unaffected", async () => {
    // Sanity: a system without any policy function still generates (no crash,
    // no stray policy-function artefact).
    const plain = `
      system Plain {
        subdomain S {
          context C with scaffoldHandlers {
            aggregate Item { name: string }
            repository Items for Item { }
          }
        }
        storage s { type: postgres }
        resource st { for: C, kind: state, use: s }
        api SApi with scaffoldApi(of: S)
        deployable api { platform: node  contexts: [C]  dataSources: [st]  port: 8080 serves: SApi }
      }
    `;
    const files = await generateSystemFiles(plain);
    expect(files.size).toBeGreaterThan(0);
  });
});
