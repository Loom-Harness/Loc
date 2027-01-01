// An app for a script that calls the app's own helpers (`platform/store.ts`,
// `platform/work.ts`, …).  The app `ddd generate system` writes holds only the helpers
// something in it reads; this one holds each of them.  A script that boots the app as its
// user does generates with the CLI (`test/system/app-helper-census.test.ts`).

import { assertFreshBuild } from "../../bin/fresh-build.mjs";

/** Generate the model at `src` into `gen`.  The compiler is loaded here and not with this
 *  module, which a vitest file may import without the compiled build. */
export async function generateWithHelpers(src, gen) {
  assertFreshBuild();
  const { generateHere } = await import("./generated-app.mjs");
  const { parseProject } = await import("../../out/cli/project.js");
  const parsed = await parseProject(src);
  const refused = !parsed.loom || parsed.errorCount > 0
    ? "it does not validate"
    : generateHere(parsed, src, gen, { wholeHelpers: true });
  if (refused) throw new Error(`${src}: ${refused}`);
}
