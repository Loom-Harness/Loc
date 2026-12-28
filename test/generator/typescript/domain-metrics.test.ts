// Per-operation / domain-fault Prometheus counters on the Hono backend
// (M-T7.1).  Every domain operation increments domain_operations_total
// {aggregate, op} at the same seam as the operation_invoked log line, and
// every recoverable fault increments domain_faults_total{kind} in the
// router's onError alongside the matching fault log line.  Only `kind` is
// labelled on the fault counter — several backends handle faults in a
// central seam where the aggregate isn't in scope, so an aggregate label
// wouldn't be uniform cross-backend.  Runtime contract gated by
// observability-events.test.ts (LOOM_OBS_E2E=1).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SYSTEM = `
system Shop {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        status: string
        operation confirm() { status := "confirmed" }
      }
    }
  }
  api OrdersApi has routes(of: Sales)
  storage primary { type: postgres }
  resource st { for: Orders, kind: state, use: primary }
  deployable api { platform: node contexts: [Orders] serves: OrdersApi dataSources: [st] port: 8080 }
}`;

function get(files: Map<string, string>, suffix: string): string {
  const key = [...files.keys()].find((k) => k.endsWith(suffix));
  expect(key, `expected a generated file ending in ${suffix}`).toBeDefined();
  return files.get(key!)!;
}

describe("Hono domain metrics (M-T7.1)", () => {
  it("emits the catalog-driven domain counters + record helpers in obs/metrics.ts", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const metrics = get(files, "/platform/obs/metrics.ts");
    expect(metrics).toContain('"domain_operations_total"');
    expect(metrics).toContain('"domain_faults_total"');
    expect(metrics).toContain('labelNames: ["aggregate", "op"]');
    // Fault counter is kind-only — no aggregate label (central-seam parity).
    expect(metrics).toContain('labelNames: ["kind"]');
    expect(metrics).toContain(
      "export function recordDomainOperation(aggregate: string, op: string): void {",
    );
    expect(metrics).toContain("export function recordDomainFault(kind: string): void {");
  });

  it("records operations + faults at the domain seams in the routes file", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const routes = get(files, "/order.routes.ts");
    const dispatch = get(files, "/dispatch.ts");
    const answers = get(files, "/platform/error-answers.ts");
    // The faults are counted by the error answers the router uses.
    expect(routes).toContain('app.onError(answerErrors("Order"));');
    expect(routes).not.toContain("recordDomainOperation");
    // Operation invoked → operation counter (op name), create → op="create".
    expect(get(files, "/order.gates.ts")).toContain('recordDomainOperation("Order", "confirm")');
    expect(dispatch).toContain('recordDomainOperation("Order", "create")');
    // Faults in onError → fault counter, keyed by the catalog kind only.
    expect(answers).toContain('recordDomainFault("forbidden")');
    expect(answers).toContain('recordDomainFault("domain_error")');
    expect(answers).toContain('recordDomainFault("not_found")');
  });
});
