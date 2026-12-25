// The compiler's source files a "decided once" census scans: every `.ts` file
// under a folder, without the frozen targets.
//
// A frozen emitter changes only by a declared change (`frozen-emitter-census`),
// and its output is locked (`frozen-output-lock-<k>`), so a scan that keeps
// emitters from deciding something again has nothing to hold there.  Which
// folders are frozen is `FROZEN_SOURCES`, which `frozen-emitter-census` holds to
// the `frozen` fact, so a target that is frozen or thawed moves in or out of
// every census at once.
//
// For source scans only.  A census over GENERATED output keeps its frozen
// cells: a shared change reaches them.

import fs from "node:fs";
import path from "node:path";
import { FROZEN_SOURCES } from "../../scripts/frozen-emitters.mjs";
import { REPO_ROOT } from "./ddd-corpus.js";

const FROZEN = [FROZEN_SOURCES.platform, FROZEN_SOURCES.framework].flatMap((byTarget) =>
  Object.values(byTarget).flat(),
);

/** Whether `file` (from the repository root) belongs to no frozen target. */
export const isLiveSource = (file: string): boolean =>
  !FROZEN.some((source) => file === source || file.startsWith(`${source}/`));

/** The live `.ts` files under `dir`, sorted; the generated parser is left out.
 *  An absolute `dir` answers absolute paths, any other one paths from the
 *  repository root. */
export function liveSourceFiles(dir: string): string[] {
  const from = path.isAbsolute(dir) ? path.relative(REPO_ROOT, dir) : path.posix.join(dir);
  const files = fs
    .readdirSync(path.join(REPO_ROOT, from), { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".d.ts"))
    .map((e) => path.relative(REPO_ROOT, path.join(e.parentPath, e.name)).replaceAll("\\", "/"))
    .filter((f) => isLiveSource(f) && !f.startsWith("src/language/generated/"))
    .sort();
  return path.isAbsolute(dir) ? files.map((f) => path.join(REPO_ROOT, f)) : files;
}
