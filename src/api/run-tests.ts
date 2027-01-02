// Running a model's own tests in the authoring loop: what can run, and the
// report that comes back.
//
// The tests run as the GENERATED node backend — the emitted suites against the
// emitted app — so there is one execution of the language, not two.  This
// module is the pure half: it reads a system emission and says which suites run
// and why the others do not, and it folds a runner's outcomes into a report.
// Executing the plan needs a process and a database, so it belongs to a host
// (`src/cli/fast/`); a host is handed to the tool catalog and the CLI as a
// `TestRunner`.
//
// The rule the report keeps: every test the model declares is in `results`.  A
// test that did not run is `skip` with the reason, never left out and never
// `pass`.

import type { JsonDiagnostic } from "../diagnostics/contract.js";
import type { EnrichedLoomModel, TestOutcome, VerificationIR } from "../ir/types/loom-ir.js";
import { e2eBaseEnvVar } from "../system/e2e-render.js";
import type { SystemEmission } from "../system/index.js";
import { inLanguageOf, lowerFirst } from "../util/naming.js";
import { serviceSlug } from "../util/service-slug.js";
import type { SignInPlan } from "../util/sign-in-plan.js";
import { attributeResults, computeVerification } from "../verify/verification.js";
import { loadMigratableSource } from "./evolve.js";
import { signInPlan } from "./sign-in.js";

/** One test's outcome.  A `TestOutcome` with detail, so a report's `results`
 *  is what `ddd verify --results` reads. */
export interface TestRunResult extends TestOutcome {
  kind: "unit" | "api" | "ui";
  durationMs?: number;
  /** Why the test failed. */
  error?: string;
  /** Why the test did not run. */
  reason?: string;
}

export interface RunTestsReport {
  /** The `ddd verify --results` document version. */
  version: 1;
  /** Every test that ran passed, and at least one ran if any is declared. */
  ok: boolean;
  summary: { passed: number; failed: number; skipped: number };
  results: TestRunResult[];
  /** The per-requirement verdicts; absent when the model has no requirement. */
  verification?: VerificationIR;
  /** What kept the run itself from completing (install, bundle, boot). */
  error?: string;
  diagnostics: JsonDiagnostic[];
  durationMs: number;
}

/** What a caller may say beyond the model. */
export interface RunTestsInput {
  /** Claims of the caller a test that names none runs as, by `user` field,
   *  merged over the default test principal's. */
  claims?: Record<string, unknown>;
  /** The hand-written extern implementations, by output-relative path. */
  implementations?: readonly { path: string; content: string }[];
}

/** A host that can execute a model's tests. */
export interface TestRunner {
  run(
    model: { loom: EnrichedLoomModel; diagnostics?: JsonDiagnostic[]; emission?: SystemEmission },
    input?: RunTestsInput,
  ): Promise<RunTestsReport>;
}

/** The api half of a plan: the one app to boot and the suites to run on it. */
export interface ApiPlan {
  /** Output-relative root of the deployable's project. */
  root: string;
  slug: string;
  /** The variable the suite reads the deployable's base URL from. */
  baseEnv: string;
  suites: string[];
  /** Whose tokens the requests carry, when the app signs its callers in. */
  signIn?: SignInPlan;
}

export interface TestRunPlan {
  /** The projects whose unit suites run, each with its test files. */
  units: { root: string; suites: string[] }[];
  /** The projects whose context integration suites run, each on its own database. */
  integration: { root: string; suites: string[] }[];
  /** Why a project's context integration suites do not run, by its root. */
  integrationSkipped: ReadonlyMap<string, string>;
  api?: ApiPlan;
  /** Why no `test e2e` against a backend runs, when none does. */
  apiSkipped?: string;
  /** The generated tree with the extern implementations in place. */
  files: ReadonlyMap<string, string>;
  /** Extern implementations the caller did not supply. */
  missing: string[];
}

/** Storage types whose service the in-process app has: its database, and what
 *  it keeps in its own memory. */
const IN_PROCESS_STORAGE: ReadonlySet<string> = new Set(["postgres", "inMemory"]);

const APP_ENTRY = "/host/app.ts";

/** Decide what of `emission` runs in-process. */
export function planTestRun(
  loom: EnrichedLoomModel,
  emission: SystemEmission,
  input: RunTestsInput = {},
): TestRunPlan {
  return inLanguageOf(loom, () => planOf(loom, emission, input));
}

function planOf(
  loom: EnrichedLoomModel,
  emission: SystemEmission,
  input: RunTestsInput,
): TestRunPlan {
  const files = new Map(emission.files);
  const given = new Map((input.implementations ?? []).map((f) => [f.path, f.content]));
  const missing: string[] = [];
  for (const path of [...emission.hatches.keys()].sort()) {
    const content = given.get(path);
    if (content === undefined) missing.push(path);
    else files.set(path, content);
  }

  const roots = [...files.keys()]
    .filter((p) => p.endsWith(APP_ENTRY))
    .map((p) => p.slice(0, -APP_ENTRY.length))
    .sort();
  const suitesOf = (integration: boolean) =>
    roots
      .map((root) => ({
        root,
        suites: [...files.keys()]
          .filter((p) => p.startsWith(`${root}/`) && p.endsWith(".test.ts"))
          .filter((p) => p.endsWith(".integration.test.ts") === integration)
          .sort(),
      }))
      .filter((u) => u.suites.length > 0);
  const declared = suitesOf(true);
  const integrationSkipped = new Map(
    declared.flatMap(({ root }) => {
      const reason = databaseRefusal(loom, files, root);
      return reason === undefined ? [] : [[root, reason] as const];
    }),
  );
  const plan: TestRunPlan = {
    units: suitesOf(false),
    integration: declared.filter(({ root }) => !integrationSkipped.has(root)),
    integrationSkipped,
    files,
    missing,
  };

  const suites = [...files.keys()].filter((p) => /(^|\/)e2e\/[^/]+\.e2e\.test\.ts$/.test(p)).sort();
  if (suites.length === 0) return plan;
  const reason = apiRefusal(loom, files, roots);
  if (reason !== undefined) return { ...plan, apiSkipped: reason };
  const root = roots[0]!;
  const slug = root.split("/").at(-1)!;
  const of = (s: EnrichedLoomModel["systems"][number]) =>
    s.deployables.find((d) => serviceSlug(d.name) === slug);
  const sys = loom.systems.find(of);
  const signIn = sys && of(sys)?.auth?.required ? signInPlan(sys, input.claims) : undefined;
  return {
    ...plan,
    api: { root, slug, baseEnv: e2eBaseEnvVar(slug), suites, ...(signIn ? { signIn } : {}) },
  };
}

/** Why the model's backend cannot boot in one process, or undefined. */
function apiRefusal(
  loom: EnrichedLoomModel,
  files: ReadonlyMap<string, string>,
  roots: readonly string[],
): string | undefined {
  if (roots.length === 0) return "the model has no node deployable to boot";
  if (roots.length > 1) {
    return `the model has ${roots.length} node deployables (${roots.join(", ")}); the fast run boots one`;
  }
  const root = roots[0]!;
  const database = databaseRefusal(loom, files, root);
  if (database !== undefined) return database;
  const outside = new Set<string>();
  for (const sys of loom.systems) {
    const deployable = sys.deployables.find((d) => serviceSlug(d.name) === root);
    for (const name of deployable?.resourceNames ?? []) {
      const source = sys.resources.find((d) => d.name === name);
      if (!source) continue;
      const type = sys.storages.find((s) => s.name === source.storageName)?.type;
      if (type === undefined || !IN_PROCESS_STORAGE.has(type)) {
        outside.add(`${name} (${type ?? `api ${source.apiName}`})`);
      }
    }
  }
  if (outside.size === 0) return undefined;
  return `${root} uses services outside the process: ${[...outside].sort().join(", ")}`;
}

/** Why the project at `root` cannot store in the run's own database, or undefined. */
function databaseRefusal(
  loom: EnrichedLoomModel,
  files: ReadonlyMap<string, string>,
  root: string,
): string | undefined {
  if (files.has(`${root}/platform/databases.ts`)) {
    return `${root} keeps its state in several databases; the fast run has one`;
  }
  if (persistenceAt(loom, root) === "mikroorm") {
    return `${root} stores through MikroORM, which opens a Postgres connection of its own; the fast run's database is in the process`;
  }
  return undefined;
}

/** The persistence of the deployable whose project is at `root`. */
const persistenceAt = (loom: EnrichedLoomModel, root: string): string | undefined =>
  loom.systems.flatMap((s) => s.deployables).find((d) => serviceSlug(d.name) === root)?.persistence;

/** What the host knows about the run as a whole. */
interface RunFacts {
  durationMs: number;
  error?: string;
  diagnostics?: JsonDiagnostic[];
}

/** Fold what ran into the report, adding a `skip` for every declared test no
 *  outcome is attributed to. */
export function buildRunReport(
  loom: EnrichedLoomModel,
  plan: TestRunPlan | undefined,
  ran: readonly TestRunResult[],
  run: RunFacts,
): RunTestsReport {
  return inLanguageOf(loom, () => reportOf(loom, plan, ran, run));
}

function reportOf(
  loom: EnrichedLoomModel,
  plan: TestRunPlan | undefined,
  ran: readonly TestRunResult[],
  run: RunFacts,
): RunTestsReport {
  const index = loom.traceability;
  const serviceSlugs = loom.systems.flatMap((s) => s.deployables.map((d) => serviceSlug(d.name)));
  const results = [...ran];
  const attributed = attributeResults(index, ran, { serviceSlugs });
  for (const ref of index.execTests) {
    if ((attributed.byRef.get(ref) ?? []).length > 0) continue;
    results.push({
      name: ref.name,
      suite: ref.suite,
      kind: ref.kind,
      status: "skip",
      reason: skipReason(ref, plan, run.error),
    });
  }
  const count = (s: TestOutcome["status"]): number => results.filter((r) => r.status === s).length;
  const summary = { passed: count("pass"), failed: count("fail"), skipped: count("skip") };
  return {
    version: 1,
    ok:
      run.error === undefined &&
      summary.failed === 0 &&
      (summary.passed > 0 || results.length === 0),
    summary,
    results,
    ...(loom.requirements.length > 0
      ? {
          verification: computeVerification(
            index,
            loom.requirements.map((r) => r.id),
            results,
            { serviceSlugs },
          ),
        }
      : {}),
    ...(run.error !== undefined ? { error: run.error } : {}),
    diagnostics: run.diagnostics ?? [],
    durationMs: run.durationMs,
  };
}

function skipReason(
  { kind, suite }: Pick<TestRunResult, "kind" | "suite">,
  plan: TestRunPlan | undefined,
  error: string | undefined,
): string {
  if (kind === "ui") return "a ui test drives the generated frontend in a browser";
  if (plan && plan.missing.length > 0) {
    return `extern implementation missing: ${plan.missing.join(", ")}`;
  }
  if (error !== undefined) return `the run stopped before this test: ${error.split("\n")[0]}`;
  if (kind === "api") return plan?.apiSkipped ?? "it is declared against another backend";
  const own = `/test/${lowerFirst((suite ?? "").replace(/ \(integration\)$/, ""))}.integration.test.ts`;
  const refused = [...(plan?.integrationSkipped ?? [])].find(([r]) => plan?.files.has(r + own));
  if (refused) return refused[1];
  return "no node deployable hosts its context";
}

/** Run the tests of one in-memory source on `runner`.  A source that does not
 *  validate runs nothing and answers its diagnostics. */
export async function runTests(
  source: string,
  runner: TestRunner,
  input: RunTestsInput = {},
): Promise<RunTestsReport> {
  const loaded = await loadMigratableSource(source);
  if ("error" in loaded) {
    return {
      version: 1,
      ok: false,
      summary: { passed: 0, failed: 0, skipped: 0 },
      results: [],
      error: "the model does not validate",
      diagnostics: loaded.error,
      durationMs: 0,
    };
  }
  return runner.run(loaded, input);
}
