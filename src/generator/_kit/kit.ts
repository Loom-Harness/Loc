// ---------------------------------------------------------------------------
// The runtime kit: model-independent runtime code that ships as real,
// unit-tested source in the generated project instead of a string emitter.
//
// A kit file lives at `kit/<target>/<project path>` in the repository and is
// copied verbatim to `<project path>` in the generated project, so it is
// typechecked and tested here in its own language and the output stays
// dependency-free and ejectable.  Emitters generate only the model-specific
// wiring around it.
//
// This module is the browser-safe seam: `kitFile` reads through
// `loader-fs.ts` (Node fs), which the playground swaps for a bundled
// variant (`web/src/build/kit-bundled.ts`), exactly as it does for packs.
// ---------------------------------------------------------------------------

import { readKitSource } from "./loader-fs.js";

export type KitTarget = "node" | "react";

/** The verbatim text of the kit file that lands at `projectPath`. */
export function kitFile(target: KitTarget, projectPath: string): string {
  return readKitSource(target, projectPath);
}
