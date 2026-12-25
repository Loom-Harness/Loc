// The `version` line of a model written inside a test.
//
// Every model root states its language version (`loom.version-missing`), and a
// test's inline model is a root.  The number is the toolchain's, never the
// test's concern, so the helpers write the line and an inline model leaves it
// out.  A test ABOUT the line writes it itself and calls the product directly.
//
// The line goes in front of the model's own first line, so every line number a
// test reads off a diagnostic is the one it wrote.

import * as path from "node:path/posix";
import type { LangiumCoreServices } from "langium";
import * as langiumTest from "langium/test";
import type { ToolkitOptions } from "../../src/api/index.js";
import * as api from "../../src/api/index.js";
import { scanLanguageVersion } from "../../src/language/language-version.js";
import { LANGUAGE_VERSION } from "../../src/util/toolchain-version.js";

/** `source` as a model root: it opens with the current `version` line. */
export function asRoot(source: string): string {
  return scanLanguageVersion(source) ? source : `version ${LANGUAGE_VERSION}; ${source}`;
}

/** A project's files, by relative path: the line goes into each root, a file
 *  no other one of them imports. */
export function asRoots(files: Readonly<Record<string, string>>): Record<string, string> {
  const imported = new Set(
    Object.entries(files).flatMap(([file, text]) =>
      [...text.matchAll(/^\s*import\s+"([^"]+)"/gm)].map((m) =>
        path.join(path.dirname(file), m[1] ?? ""),
      ),
    ),
  );
  return Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      file.endsWith(".ddd") && !imported.has(path.normalize(file)) ? asRoot(text) : text,
    ]),
  );
}

/** The toolkit's `validate` over an inline model. */
export const validate = (source: string, options?: ToolkitOptions) =>
  api.validate(asRoot(source), options);

/** The toolkit's `generate` over an inline model. */
export const generate = (source: string, options?: ToolkitOptions) =>
  api.generate(asRoot(source), options);

/** `langium/test`'s `parseHelper`: a validated inline model is a root. */
export function parseHelper<T extends import("langium").AstNode = import("langium").AstNode>(
  services: LangiumCoreServices,
): ReturnType<typeof langiumTest.parseHelper<T>> {
  const parse = langiumTest.parseHelper<T>(services);
  return (input, options) => parse(options?.validation ? asRoot(input) : input, options);
}

/** `langium/test`'s `validationHelper`: every inline model is a root. */
export function validationHelper<T extends import("langium").AstNode = import("langium").AstNode>(
  services: LangiumCoreServices,
): ReturnType<typeof langiumTest.validationHelper<T>> {
  const run = langiumTest.validationHelper<T>(services);
  return (input, options) => run(asRoot(input), options);
}
