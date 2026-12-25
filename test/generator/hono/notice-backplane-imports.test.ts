// String tier: import hygiene.  The booted check (`browser-backplane.mjs`)
// bundles without type-checking, so a type the module uses and never imports
// boots there and fails only the generated project's own `tsc`.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

it("a notice sent through the broker imports the transport types it names", async () => {
  const files = await generateSystemFiles(
    readFileSync("test/behavioral/browser-backplane.ddd", "utf8"),
  );
  const realtime = [...files].find(([path]) => path.endsWith("host/realtime.ts"))?.[1] ?? "";
  expect(realtime).toContain("connectNoticeBackplane(transport: ChannelTransport");
  expect(realtime).toMatch(
    /import type \{\s*ChannelTransport,\s*LoomEventEnvelope,?\s*\} from "[^"]*channels";/,
  );
});
