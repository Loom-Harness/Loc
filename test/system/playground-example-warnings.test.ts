import { readdirSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { expect, it } from "vitest";
import { createDddServices } from "../../src/language/ddd-module.js";
import { loadProject } from "../../src/language/project-loader.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/src/examples");

// What the playground's Problems tab lists when a shipped example opens: the
// language server's errors and warnings.  `web/e2e/examples-sweep.spec.ts`
// requires that tab to be empty for every picker entry; this is the same claim
// without a browser.  The files are read from the folder, so a new example is
// covered without being listed.
const entries = [
  ...readdirSync(dir).filter((f) => f.endsWith(".ddd")),
  path.join("erp", "main.ddd"),
];

it.each(entries)("%s opens with an empty Problems tab", async (file) => {
  const { shared } = createDddServices(NodeFileSystem);
  const { all } = await loadProject(URI.file(path.join(dir, file)), shared);
  const problems = all.flatMap((doc) =>
    (doc.diagnostics ?? [])
      .filter((d) => (d.severity ?? 1) <= 2)
      .map((d) => `${path.basename(doc.uri.fsPath)}:${d.range.start.line + 1}: ${d.message}`),
  );
  expect(problems).toEqual([]);
});
