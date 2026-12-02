// A one-backend model re-targeted at another backend, written to a file the
// CLI can generate from.  A context belongs to exactly one deployable, so a
// gate that compiles a model on every backend generates it once per backend;
// the build and boot legs run `bin/cli.js` on a path, which this provides.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { type AnyBackendPlatform, onBackend, renameDeployable } from "./backend-system.js";

/**
 * `file` (repo-relative or absolute) with deployable `deployable` re-targeted at
 * `platform`, written to a fresh temp directory under the same file name;
 * returns its absolute path.  The variant has no translator tree beside it, so
 * use it only for models that carry none.  `rename` renames the deployable
 * too, so its project lands under that name's slug.
 */
export function modelOnBackend(
  file: string,
  platform: AnyBackendPlatform,
  deployable = "api",
  root = process.cwd(),
  rename?: string,
): string {
  const source = readFileSync(path.resolve(root, file), "utf8");
  const dir = mkdtempSync(path.join(tmpdir(), `loom-${platform}-model-`));
  const out = path.join(dir, path.basename(file));
  const variant = onBackend(source, deployable, platform);
  writeFileSync(out, rename ? renameDeployable(variant, deployable, rename) : variant);
  return out;
}
