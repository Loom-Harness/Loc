import { expect } from "vitest";

/** The shape every backend's structured log line shares. */
export interface HandlerLogLine {
  event: string;
  request_id?: string;
  [k: string]: unknown;
}

/** Drive the explicit-handler routes of `fixtures/obs-handlers/shop.ddd`: a
 *  create, a named operation and a read of a row that is not there.  Returns
 *  the created id. */
export async function driveHandlerRoutes(base: string): Promise<string> {
  const json = { "content-type": "application/json" };
  const created = await fetch(`${base}/api/orders`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ customer: "ann", status: "new" }),
  });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const confirmed = await fetch(`${base}/api/orders/${id}/confirm`, {
    method: "POST",
    headers: json,
    body: "{}",
  });
  expect(confirmed.status).toBe(204);
  // A read of a row that is not there is a recoverable domain fault.
  const missing = await fetch(`${base}/api/orders/00000000-0000-4000-8000-000000000000`);
  expect(missing.status).toBe(404);
  return id;
}

/** What a derived route of the same aggregate raises for the same three
 *  requests: the create and operation lines carrying the row's id, the
 *  not-found line, and the two business counters. */
export function expectHandlerObservability(
  lines: readonly HandlerLogLine[],
  metrics: string,
  id: string,
): void {
  const ctx = `events: [${lines.map((l) => l.event).join(", ")}]`;
  const created = lines.find((l) => l.event === "aggregate_created");
  expect(created, ctx).toBeDefined();
  expect(created!.aggregate).toBe("Order");
  expect(String(created!.id)).toBe(id);
  expect(created!.request_id).toBeTruthy();
  const invoked = lines.find((l) => l.event === "operation_invoked");
  expect(invoked, ctx).toBeDefined();
  expect(invoked!.aggregate).toBe("Order");
  expect(invoked!.op).toBe("confirm");
  expect(String(invoked!.id)).toBe(id);
  expect(
    lines.some((l) => l.event === "not_found"),
    ctx,
  ).toBe(true);
  // Label order is the client library's, so each label is matched on its own.
  for (const op of ["create", "confirm"]) {
    expect(metrics, `domain_operations_total ${op}`).toMatch(
      new RegExp(
        `domain_operations_total\\{(?=[^}]*aggregate="Order")(?=[^}]*op="${op}")[^}]*\\} 1`,
      ),
    );
  }
  expect(metrics).toMatch(/domain_faults_total\{[^}]*kind="not_found"[^}]*\} 1/);
}
