import * as fs from "node:fs";
import * as path from "node:path";
import type { Command } from "commander";
import type { RunTestsReport } from "../../api/run-tests.js";
import { DEFAULT_SOURCE_LOCALE, sourceLocaleOf } from "../../ir/types/loom-ir.js";
import { validateLoomModel } from "../../ir/validate/validate.js";
import { generateSystemsFromLoom } from "../../system/index.js";
import { createFastHost } from "../fast/host.js";
import { loadSourceOverrides, loadTranslations } from "../i18n/index.js";
import { hostValidateOptions, parseProject, withJsonStdout } from "../project.js";
import { printAstDiagnostics, printIrDiagnostics, printSummary } from "../report.js";

interface TestOptions {
  out?: string;
  claims?: string;
  locales?: string;
  timeout: string;
  json?: boolean;
}

/** Exit with 2: the command could not run, as opposed to a failing test. */
function refuse(message: string): never {
  console.error(message);
  process.exit(2);
}

function parseClaims(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // reported below with the other wrong shapes
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    refuse(`Invalid --claims ${text}: expected a JSON object, e.g. '{"role":"agent"}'.`);
  }
  return value as Record<string, unknown>;
}

/** `ddd test` — run the model's tests as the generated node backend, in one
 *  process and without Docker.  See docs/tools.md. */
async function runTest(file: string, options: TestOptions): Promise<void> {
  const seconds = Number(options.timeout);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    refuse(`Invalid --timeout "${options.timeout}": expected a number of seconds.`);
  }
  const claims = options.claims !== undefined ? parseClaims(options.claims) : undefined;

  const project = await parseProject(file);
  const ast = printAstDiagnostics(project);
  if (project.errorCount > 0) {
    printSummary(ast);
    process.exit(2);
  }
  const { loom } = project;
  const ir = printIrDiagnostics(
    validateLoomModel(loom, hostValidateOptions(file)),
    project.sourceTexts,
  );
  printSummary(ast, { errors: ir.errors.length, warnings: ir.warnings.length });
  if (ir.errors.length > 0) process.exit(2);

  const locale = loom.systems[0] ? sourceLocaleOf(loom.systems[0]) : DEFAULT_SOURCE_LOCALE;
  // The database starts from the model as it is now, so an edit whose migration
  // is not recorded yet is testable.
  const emission = generateSystemsFromLoom(loom, {
    translations: loadTranslations(file, { dir: options.locales, source: locale }),
    sourceOverrides: loadSourceOverrides(file, { dir: options.locales, source: locale }),
  });
  const implementations = options.out
    ? [...emission.hatches.keys()].flatMap((p) => {
        const full = path.join(options.out!, p);
        return fs.existsSync(full) ? [{ path: p, content: fs.readFileSync(full, "utf8") }] : [];
      })
    : [];

  const host = createFastHost({
    timeoutMs: seconds * 1000,
    onProgress: (line) => console.error(line),
  });
  let report: RunTestsReport;
  try {
    report = await withJsonStdout(() =>
      host.run({ loom, emission }, { ...(claims ? { claims } : {}), implementations }),
    );
  } finally {
    await host.close();
  }
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report);
  process.exitCode = report.ok ? 0 : 1;
}

function printReport(report: RunTestsReport): void {
  const mark = { pass: "✓", fail: "✗", skip: "○" } as const;
  for (const r of report.results) {
    console.log(`${mark[r.status]} ${r.suite ? `${r.suite} › ` : ""}${r.name}`);
    const detail = r.error ?? r.reason;
    if (detail) console.log(`    ${detail.split("\n").join("\n    ")}`);
  }
  if (report.error) console.error(`The run did not complete: ${report.error}`);
  const { passed, failed, skipped } = report.summary;
  const took = `${(report.durationMs / 1000).toFixed(1)} s`;
  console.log(`${passed} passed, ${failed} failed, ${skipped} did not run (${took}).`);
  const v = report.verification?.summary;
  if (v) console.log(`Requirements: ${v.verified}/${v.total} verified, ${v.failing} failing.`);
}

/** Registers `ddd test` on the CLI program. */
export function registerTestCommand(program: Command): void {
  program
    .command("test <file>")
    .description(
      "Run the model's `test` blocks, and its `test e2e` blocks against the node backend, in one process: the generated node code on an in-process Postgres, with no Docker and nothing written to the project. A test that cannot run this way is reported with the reason, never as passed. Exits 1 when a test fails or none ran, 2 when the model does not validate.",
    )
    .option("--fast", "the in-process run; the default, and the only mode")
    .option("-o, --out <dir>", "the generated tree that holds your extern implementation files")
    .option("--claims <json>", "claims of the caller a test without `as` runs as, as a JSON object")
    .option("--locales <dir>", "translator tree (default: locales/ beside the .ddd)")
    .option("--timeout <seconds>", "how long the tests may take", "60")
    .option("--json", "print the report as JSON; `ddd verify --results` reads it")
    .action(runTest);
}
