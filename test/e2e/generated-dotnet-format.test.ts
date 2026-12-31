import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { generateBackendProject } from "./support/backend-project.js";

// ---------------------------------------------------------------------------
// Generated .NET project is `dotnet format`-clean.  Mirrors
// `generated-dotnet-build.test.ts` (the compile gate) — emit each
// example as a dotnet deployable via `ddd generate system`, then run
// `dotnet format --verify-no-changes` which exits non-zero if any
// file would be modified by the SDK formatter.
//
// Catches generator drift that produces syntactically valid but
// non-canonical C# (inconsistent spacing, wrong using ordering,
// trailing whitespace, missing final newline, etc.).  The build gate
// doesn't see these because they compile; the format gate does.
//
// Opt-in via LOOM_DOTNET_FORMAT=1 so the default `npm test` stays
// fast.  CI's `.github/workflows/dotnet-build.yml` runs the same
// check as a second step after `dotnet build`.
//
// Requires the .NET SDK on PATH (10.0).
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

const ENABLED = process.env.LOOM_DOTNET_FORMAT === "1";

describe.skipIf(!ENABLED)(
  "generated .NET project is `dotnet format`-clean (LOOM_DOTNET_FORMAT=1)",
  () => {
    it.each([
      "test/fixtures/dotnet-sales.ddd",
      "examples/banking.ddd",
      "examples/inventory.ddd",
      "examples/roster.ddd",
      "examples/lifecycle.ddd",
      "test/fixtures/dotnet-document.ddd",
      "examples/seeding.ddd",
    ])("%s — `dotnet format --verify-no-changes` exits 0", (example) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-dotnet-fmt-"));
      try {
        const outDir = generateBackendProject(repoRoot, example, "dotnet", tmpDir);
        // `dotnet restore` is needed because `dotnet format` resolves
        // analyzers + project references against the restored graph.
        execSync(`dotnet restore --nologo`, {
          cwd: outDir,
          stdio: "inherit",
          timeout: 240_000,
        });
        // `--verify-no-changes` makes format a checker (exit non-zero
        // on any change needed) rather than a fixer.  `--severity info`
        // covers whitespace/style; CA-prefixed analyzer rules are a
        // separate gate (see https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/cross-stack-static-analysis.md).
        execSync(`dotnet format --verify-no-changes --severity info --no-restore`, {
          cwd: outDir,
          stdio: "inherit",
          timeout: 180_000,
        });
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
    }, 600_000);
  },
);
