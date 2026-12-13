// Node-only reader for kit sources (`<repo>/kit/<target>/<path>`).  The
// playground swaps this module for `web/src/build/kit-bundled.ts`
// (see `web/vite.config.ts`).

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

function repoRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(dir, "kit"))) {
    const up = path.dirname(dir);
    if (up === dir) throw new Error("kit/ directory not found above " + import.meta.url);
    dir = up;
  }
  return dir;
}

export function readKitSource(target: string, projectPath: string): string {
  return fs.readFileSync(path.join(repoRoot(), "kit", target, projectPath), "utf8");
}
