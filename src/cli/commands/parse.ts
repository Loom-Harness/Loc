import * as path from "node:path";
import type { Command } from "commander";
import { diagnose } from "../../api/diagnose.js";
import { validateDocuments } from "../../api/index.js";
import { sharedContexts } from "../../ir/plan/event-org.js";
import { tenancyViews } from "../../ir/util/tenancy-view.js";
import { documentReports, hostValidateOptions, loadDocuments, withJsonStdout } from "../project.js";
import {
  ALL_WARNINGS_FLAG,
  ALL_WARNINGS_HELP,
  printAstDiagnostics,
  printIrDiagnostics,
  printSummary,
} from "../report.js";

/**
 * `ddd parse <file>` — "parse + validate, exit non-zero on errors".
 *
 * It runs what `generate system` runs, minus the emission: a pre-flight command that
 * checks less than the command it pre-flights asserts a file is fine that `generate
 * system` then rejects.  The project is loaded with its import graph, and its
 * diagnostics are the ones `--json`, the toolkit and the editor report (`diagnose`): the
 * whole-model checks run beside an AST error, and only a syntax error holds them back.
 *
 * A `.ddd` fragment meant to be imported by an entry file fails here, on its AST errors.
 */
async function runParse(file: string, opts: { allWarnings?: boolean } = {}) {
  const project = await loadDocuments(file);
  const reports = documentReports(project.all);
  const ast = printAstDiagnostics(reports);
  const { ir, loom } = diagnose(project, path.resolve(file), hostValidateOptions(file));
  const { errors, warnings } = printIrDiagnostics(ir, reports.sourceTexts, {
    ...opts,
    listSuggestions: true,
  });
  // One footer, counting every phase, after the last of them.
  printSummary(ast, { errors: errors.length, warnings: warnings.length });
  if (ast.errors + errors.length > 0) process.exit(1);

  // The tenant-less contexts: data every tenant shares (docs/tenancy.md).
  for (const sys of loom?.systems ?? []) {
    const shared = [...new Set(tenancyViews(sys).flatMap((v) => sharedContexts(v)))];
    if (shared.length > 0)
      console.log(`${sys.name}: shared (tenant-less) contexts: ${shared.join(", ")}`);
  }
  console.log(`OK: ${file}`);
}

/**
 * `ddd parse --json` — the structured-diagnostics contract
 * (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/ai-diagnostics-contract.md).  Thin wrapper over the toolkit
 * `validateDocuments()`, over the same project the human command loads: prints the `ValidateReport` to stdout, exits 1 when not `ok`.
 */
async function runParseJson(file: string): Promise<void> {
  const absolute = path.resolve(file);
  const report = await withJsonStdout(async () =>
    validateDocuments(await loadDocuments(absolute), {
      path: absolute,
      ...hostValidateOptions(absolute),
    }),
  );
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.ok) process.exit(1);
}

/** Registers `ddd parse` on the CLI program. */
export function registerParseCommand(program: Command): void {
  program
    .command("parse <file>")
    .description("Parse and validate a .ddd file")
    .option(
      "--json",
      "emit structured diagnostics + outline as JSON (also runs IR validation); see docs/api-toolkit.md",
    )
    .option(ALL_WARNINGS_FLAG, ALL_WARNINGS_HELP)
    .action(async (file: string, options: { json?: boolean; allWarnings?: boolean }) => {
      if (options.json) await runParseJson(file);
      else await runParse(file, { allWarnings: options.allWarnings });
    });
}
