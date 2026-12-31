// An inline (at-most-once) reactor logs in a frame of its own (ruling D1), on
// drizzle as on mikroorm: an event carried only by `retention: ephemeral`
// channels is dispatched inline on drizzle too.
//
// String tier, wiring nothing boots can tell apart: only the ids of log lines
// differ, so no `test e2e` observes the frame (`corpus/ephemeral-listeners.ddd`
// boots the same model).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

const dispatchOf = (wf: string, event: string): string => {
  const at = wf.indexOf(`case "${event}": {`);
  expect(at, `the dispatcher routes ${event}`).toBeGreaterThan(-1);
  return wf.slice(at, wf.indexOf("break;", at));
};

describe("an inline reactor logs in its own frame", () => {
  for (const persistence of [undefined, "mikroorm"]) {
    it(`on ${persistence ?? "drizzle"}`, async () => {
      const files = await generateSystemFiles(
        corpusSourceFor("ephemeral-listeners", "node", persistence),
      );
      const wf = files.get("d/host/workflows.ts") ?? "";
      expect(dispatchOf(wf, "OrderPlaced")).toContain(
        'runInOwnContext((origin as EventOrigin | null)?.causedBy ?? null, () => reacting(on, raised, "OrderPlaced starts Acknowledge", origin, (work) => acknowledgeStartOrderPlaced(work, event)))',
      );
    });
  }
});
