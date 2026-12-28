// The site a `with currentTenant` / `with currentUser` block names in its log line is
// the context that declares the body, also where the deployable hosts several and one
// file pools their workflows.  A log line is no answer of the api, so the emitted
// argument is what a test can see of it.

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";
import { workflowText } from "../_helpers/node-layout.js";

it("a tenant block of a workflow names the context that declares the workflow", async () => {
  const source = readFileSync(
    new URL("../fixtures/corpus/per-tenant-job.ddd", import.meta.url),
    "utf8",
  ).replace("__PLATFORM__", "node");
  const files = await generateSystemFiles(source);
  const sites = [...workflowText(files).matchAll(/\{ site: "(\w+):\d+" \}/g)];
  expect(sites.map((m) => m[1])).toEqual(["Night"]);
});
