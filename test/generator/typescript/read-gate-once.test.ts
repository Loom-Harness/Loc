// A read gate reaches a handler's body two ways: enrichment opens the body with
// it, and the by-id read owes it.  The body states it once.  Only the text shows
// this: a second copy answers every request alike, and would keep a gate standing
// in the undo census after the first is deleted.

import { expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { corpusSourceFor } from "../../fixtures/corpus/harness.js";

it("a by-id query handler over a closed built-in refuses with one guard", async () => {
  const files = await generateSystemFiles(corpusSourceFor("channels-broker", "node"));
  const [handler] = [...files.values()].flatMap(
    (text) => text.match(/function dispatchGetOrdersDeadLetterById\([\s\S]*?\n\}/g) ?? [],
  );
  expect(handler).toBeDefined();
  expect(handler!.match(/throw new ForbiddenError\(/g)).toHaveLength(1);
});
