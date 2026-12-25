// One `npm install` per distinct dependency set, for a compile tier that
// type-checks many generated projects: most of them declare the same set.
//
// The key is exactly what decides the installed tree — `dependencies`,
// `devDependencies`, `overrides` and the project's `.npmrc` — never a superset,
// so a project that imports a package it does not declare still fails.

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { installGeneratedProjectAsync } from "./npm-install.js";

/** A linker that installs under `root`, which the caller removes. */
export function sharedDependencies(root: string): (proj: string) => Promise<void> {
  const installs = new Map<string, Promise<string>>();

  const install = async (dir: string, manifest: string, npmrc: string): Promise<string> => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), manifest);
    if (npmrc) fs.writeFileSync(path.join(dir, ".npmrc"), npmrc);
    await installGeneratedProjectAsync(dir, { timeout: 300_000 });
    return path.join(dir, "node_modules");
  };

  /** Give `proj` the `node_modules` of its dependency set. */
  return async (proj: string): Promise<void> => {
    const pkg = JSON.parse(fs.readFileSync(path.join(proj, "package.json"), "utf8"));
    const deps = {
      dependencies: pkg.dependencies ?? {},
      devDependencies: pkg.devDependencies ?? {},
      overrides: pkg.overrides ?? {},
    };
    const rc = path.join(proj, ".npmrc");
    const npmrc = fs.existsSync(rc) ? fs.readFileSync(rc, "utf8") : "";
    const sig = createHash("sha256")
      .update(JSON.stringify([deps, npmrc]))
      .digest("hex")
      .slice(0, 16);
    let shared = installs.get(sig);
    if (!shared) {
      const manifest = JSON.stringify({ name: `deps-${sig}`, private: true, ...deps }, null, 2);
      shared = install(path.join(root, sig), manifest, npmrc);
      installs.set(sig, shared);
    }
    fs.symlinkSync(await shared, path.join(proj, "node_modules"), "dir");
  };
}
