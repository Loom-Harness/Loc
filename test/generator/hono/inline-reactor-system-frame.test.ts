// An inline (at-most-once) reactor runs in a frame of its own whose principal
// is the system principal (ruling D1), on drizzle as on mikroorm: an event
// carried only by `retention: ephemeral` channels is dispatched inline on
// drizzle too, and without that frame its reactor would run in the requesting
// user's frame — every ambient-principal reader under it (audit actor, the
// origin a raised event records, `with currentTenant`) would see the
// caller instead of the system.
//
// String tier, wiring nothing boots can tell apart: in one tenant the reactor
// body's own `currentUser` is already the system principal and the caller and
// the system share the tenant and `causedBy`, so no `test e2e` observes the
// frame (`corpus/ephemeral-listeners.ddd` boots the same model).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

const dispatchOf = (wf: string, event: string): string => {
  const at = wf.indexOf(`case "${event}": {`);
  expect(at, `the dispatcher routes ${event}`).toBeGreaterThan(-1);
  return wf.slice(at, wf.indexOf("break;", at));
};

describe("an inline reactor runs as the system principal", () => {
  for (const persistence of [undefined, "mikroorm"]) {
    it(`on ${persistence ?? "drizzle"}`, async () => {
      const files = await generateSystemFiles(
        corpusSourceFor("ephemeral-listeners", "node", persistence),
      );
      const wf = files.get("d/host/workflows.ts") ?? "";
      expect(dispatchOf(wf, "OrderPlaced")).toContain(
        'runAsEventOrigin(origin as EventOrigin | null, () => reacting(on, raised, "OrderPlaced starts Acknowledge", origin, (work) => acknowledgeStartOrderPlaced(work, event)))',
      );
    });
  }

  // Wiring no model can show: `loom.tenantless-tenant-work` refuses a reaction to an
  // event of no tenant that touches a tenant's rows, and the outbox stores such an event
  // without a tenant already.
  it("an event of no tenant is reacted to without the tenant it was raised in", async () => {
    const files = await generateSystemFiles(corpusSourceFor("tenant-with", "node"));
    const reaction = dispatchOf(files.get("d/host/workflows.ts") ?? "", "PlanRepriced");
    expect(reaction).toContain("const from = orglessOrigin(origin as EventOrigin | null);");
    expect(reaction).toContain('"PlanRepriced starts remind", from, (work)');
  });
});
