// Build-time script: assemble ./server/, the self-contained copy of the
// toolchain the extension runs — the parent project's compiled `out/` tree
// (the LSP server + CLI), the template folders the generator reads, and the
// parent's runtime dependencies.  An installed `.vsix` has nothing outside
// itself to resolve them from.  Also copies the hand-maintained TextMate
// grammar from ./grammars/ into the gitignored ./syntaxes/ build output the
// manifest points at.
//
// Run after `tsc -p .` in the extension directory.

import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const extRoot = path.resolve(here, "..");

const sourceOut = path.join(repoRoot, "out");
const targetServer = path.join(extRoot, "server");

const sourceGrammar = path.join(extRoot, "grammars", "ddd.tmLanguage.json");
const targetGrammar = path.join(extRoot, "syntaxes", "ddd.tmLanguage.json");

await rm(targetServer, { recursive: true, force: true });
await mkdir(targetServer, { recursive: true });

console.log(`copying ${sourceOut} → ${targetServer}`);
await cp(sourceOut, targetServer, { recursive: true });

// The generator finds its templates by walking up from its own file to the
// first folder holding `designs/`.
for (const dir of ["designs", "stacks", "vite", "api", "docker", "sveltekit", "vue", "angular", "kit"]) {
  await cp(path.join(repoRoot, dir), path.join(targetServer, dir), { recursive: true });
}

// Drop a tiny CLI shim that mirrors bin/cli.js but with the
// extension-bundled relative path.  Keeps the user-facing
// invocation `node server/cli.js generate …` consistent.
const cliShim = `#!/usr/bin/env node
import("./cli/main.js").catch((err) => {
  console.error(err);
  process.exit(1);
});
`;
console.log(`writing ${path.join(targetServer, "cli.js")}`);
await writeFile(path.join(targetServer, "cli.js"), cliShim, "utf8");

// The extension's outer package.json is CommonJS (default) so VS Code
// can require() the extension module.  The bundled server tree is the
// parent project's tsc output, which is ESM.  A package.json under server/
// pins `type: module` and names the parent's runtime dependencies.
console.log(`writing ${path.join(targetServer, "package.json")}`);
const { dependencies } = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
await writeFile(
  path.join(targetServer, "package.json"),
  `${JSON.stringify({ name: "loom-server-bundle", private: true, type: "module", dependencies }, null, 2)}\n`,
  "utf8",
);
console.log("installing the server's runtime dependencies");
execFileSync(
  process.platform === "win32" ? "npm.cmd" : "npm",
  ["install", "--omit=dev", "--no-audit", "--no-fund", "--no-package-lock", "--ignore-scripts"],
  { cwd: targetServer, stdio: "inherit", shell: process.platform === "win32" },
);

// Refresh the bundled grammar so an edited TextMate file is picked up
// without a manual copy step.
await mkdir(path.join(extRoot, "syntaxes"), { recursive: true });
console.log(`copying ${sourceGrammar} → ${targetGrammar}`);
await copyFile(sourceGrammar, targetGrammar);

console.log("done.");
