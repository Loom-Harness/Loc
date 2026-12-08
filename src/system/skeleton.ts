// Skeleton form A: everything a team needs to build one backend deployable in
// a stack Loom does not emit, gathered into one tree with no target code in it.
//
// The bundle renders nothing of its own.  Every model-derived file is taken
// byte for byte from the `generate system` emission (the reference contract,
// the briefs, the backend `test e2e` suite, the traceability evidence and the
// diagrams), so a bundle and a generated tree built from the same model cannot
// disagree; `test/system/skeleton.test.ts` holds that.  The files written here
// are only the bundle's own: its README, its manifest, the model sources and
// the harness contract the conformance gate judges a server against.
//
// Layout (owner rulings on #6559): one bundle per backend deployable.
//
//   README.md            what each part is and how to run the tests and the gate
//   skeleton.json        manifest: versions, deployable, file list
//   model/…              the .ddd sources
//   contract/…           reference OpenAPI document, message catalog, AsyncAPI
//   briefs/…             one page per unit of work, with its index
//   tests/e2e/…          the model's backend `test e2e` suite (vitest + fetch)
//   schema/…             the deployable's migration chains as plain Postgres SQL,
//                        with `manifest.json` giving the apply order
//   docs/…               traceability evidence and the Mermaid / LikeC4 views
//   harness/…            the harness contract and an example config
//
// Pure and browser-safe: the CLI (`ddd generate skeleton`) and the
// `loom_skeleton` tool share it through `src/api/`.

import {
  HARNESS_CONTRACT_VERSION,
  HARNESS_NOT_REQUIRED,
  HARNESS_REQUIREMENTS,
  harnessContractDocument,
} from "../conformance/harness-contract.js";
import { chainFolder } from "../generator/_persistence/chain-folders.js";
import { renderPgStep, splitPgStatements } from "../generator/sql-pg.js";
import { migrationTag } from "../generator/typescript/emit/migrations.js";
import { chainHistories } from "../ir/plan/migration-chains.js";
import type { SystemIR } from "../ir/types/loom-ir.js";
import type { MigrationsIR } from "../ir/types/migrations-ir.js";
import { splitTransactionalSteps } from "../ir/util/migration-steps.js";
import { descriptorFor } from "../platform/metadata.js";
import { emissionSink } from "../util/emission-sink.js";
import { serviceSlug } from "../util/service-slug.js";
import { TOOLCHAIN_VERSION } from "../util/toolchain-version.js";
import { ARTIFACT_PATHS, openApiPath } from "./artifact-paths.js";
import { e2eBaseEnvVar } from "./e2e-render.js";

/** The bundle's own files. */
export const SKELETON_FILES = {
  readme: "README.md",
  manifest: "skeleton.json",
  harnessContract: "harness/harness-contract.json",
  harnessReadme: "harness/README.md",
  harnessExample: "harness/harness.example.json",
} as const;

/** The directory model sources are written under. */
const SKELETON_MODEL_DIR = "model";

/** The backend deployables of `sys`: the ones a skeleton is built for. */
export function skeletonDeployables(sys: SystemIR): string[] {
  return sys.deployables.filter((d) => !descriptorFor(d.platform).isFrontend).map((d) => d.name);
}

/** Why a skeleton cannot be built for the requested deployable. */
export class SkeletonTargetError extends Error {}

/** The deployable a skeleton is built for: `requested`, or the only backend
 *  deployable.  Throws a `SkeletonTargetError` naming the choices otherwise. */
export function skeletonTarget(sys: SystemIR, requested?: string): string {
  const backends = skeletonDeployables(sys);
  if (backends.length === 0) {
    throw new SkeletonTargetError(`system ${sys.name} declares no backend deployable`);
  }
  if (requested !== undefined) {
    if (backends.includes(requested)) return requested;
    throw new SkeletonTargetError(
      `no backend deployable named ${requested} (backends: ${backends.join(", ")})`,
    );
  }
  if (backends.length === 1) return backends[0]!;
  throw new SkeletonTargetError(
    `system ${sys.name} has ${backends.length} backend deployables; name one with --deployable (${backends.join(", ")})`,
  );
}

export interface SkeletonInput {
  /** The `generate system` emission of the model (`SystemEmission.files`). */
  readonly files: ReadonlyMap<string, string>;
  readonly sys: SystemIR;
  /** A backend deployable of `sys` (see `skeletonTarget`). */
  readonly deployable: string;
  /** The model's `.ddd` sources, each with its path under `model/`. */
  readonly sources: readonly { readonly path: string; readonly text: string }[];
  /** The migration generations the deployable applies
   *  (`SystemEmission.deployableMigrations`). */
  readonly migrations: readonly MigrationsIR[];
  /** The entry source's path under `model/`: what `ddd conform` is given. */
  readonly entry: string;
}

/** One generated file the bundle carries, and where it lands. */
interface Pick {
  readonly from: string;
  readonly to: string;
}

/** The generated files the bundle carries for deployable `slug`. */
function picks(files: ReadonlyMap<string, string>, slug: string): Pick[] {
  const out: Pick[] = [];
  const take = (from: string, to: string) => {
    if (files.has(from)) out.push({ from, to });
  };
  take(openApiPath(slug), "contract/openapi.json");
  for (const p of files.keys()) {
    const m = /^contracts\/(messages\.[^/]+\.json)$/.exec(p);
    if (m) take(p, `contract/${m[1]}`);
  }
  take(ARTIFACT_PATHS.asyncApi, "contract/asyncapi.yaml");
  const briefs = `docs/briefs/${slug}/`;
  for (const p of files.keys()) {
    if (p.startsWith(briefs)) take(p, `briefs/${p.slice(briefs.length)}`);
  }
  for (const p of files.keys()) {
    if (p.startsWith("e2e/")) take(p, `tests/${p}`);
  }
  for (const key of EVIDENCE) take(ARTIFACT_PATHS[key], ARTIFACT_PATHS[key]);
  return out;
}

/** The evidence and the views the bundle carries, at their generated paths. */
const EVIDENCE = [
  "traceability",
  "traceabilityMatrix",
  "traceabilityJson",
  "coverage",
  "gaps",
  "traceabilityDiagram",
  "domainDiagram",
  "workflowsDiagram",
  "erDiagram",
  "sequenceDiagram",
  "deploymentDiagram",
  "c4Model",
] as const satisfies readonly (keyof typeof ARTIFACT_PATHS)[];

/** The skeleton bundle of `input.deployable`: path → content. */
export function renderSkeleton(input: SkeletonInput): Map<string, string> {
  const { files, sys, deployable } = input;
  const slug = serviceSlug(deployable);
  const out = emissionSink("system/skeleton");
  for (const s of input.sources) out.set(`${SKELETON_MODEL_DIR}/${s.path}`, s.text);
  for (const { from, to } of picks(files, slug)) out.set(to, files.get(from)!);
  for (const [p, text] of renderSchema(sys, input.migrations)) out.set(p, text);
  out.set(
    SKELETON_FILES.harnessContract,
    `${JSON.stringify(harnessContractDocument(), null, 2)}\n`,
  );
  out.set(SKELETON_FILES.harnessReadme, renderHarnessReadme());
  out.set(SKELETON_FILES.harnessExample, renderHarnessExample(deployable));
  out.set(SKELETON_FILES.readme, renderReadme(input, out));
  const listed = [...out.keys(), SKELETON_FILES.manifest].sort();
  out.set(
    SKELETON_FILES.manifest,
    `${JSON.stringify(
      {
        skeleton: 1,
        loomVersion: TOOLCHAIN_VERSION,
        harnessContract: HARNESS_CONTRACT_VERSION,
        system: sys.name,
        deployable,
        files: listed,
      },
      null,
      2,
    )}\n`,
  );
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The schema manifest: the chains in apply order. */
const SKELETON_SCHEMA_MANIFEST = "schema/manifest.json";

/**
 * The deployable's migration chains as plain Postgres SQL (owner ruling on
 * #6559): one folder per chain in the generated tree's layout
 * (`contexts/<Context>`, `deployables/<deployable>`), one file per
 * generation's unit, every statement `;`-terminated, no runner's markers.
 * `manifest.json` lists the chains in apply order, each with the schema its
 * history table lives in and its files in order; a file with
 * `"transaction": false` (a `CREATE INDEX CONCURRENTLY` unit) is applied
 * outside a transaction, one statement at a time.  The statements and the
 * file names are the ones node's migration files carry.
 */
function renderSchema(sys: SystemIR, migrations: readonly MigrationsIR[]): Map<string, string> {
  const out = emissionSink("system/skeleton");
  const sql = (statements: readonly string[]) => `${statements.join("\n\n")}\n`;
  const statementsOf = (steps: Parameters<typeof renderPgStep>[0][]) =>
    steps.flatMap((step) => splitPgStatements(renderPgStep(step)));
  const chains = chainHistories(sys, migrations).map((h) => {
    const folder = chainFolder(h);
    const files: { file: string; transaction: boolean }[] = [];
    for (const m of h.migrations) {
      const tag = migrationTag(m.version, m.module, m.name);
      const { transactional, nonTransactional } = splitTransactionalSteps(m.steps);
      if (transactional.length > 0) {
        files.push({ file: `${folder}/${tag}.sql`, transaction: true });
        out.set(`schema/${folder}/${tag}.sql`, sql(statementsOf(transactional)));
      }
      if (nonTransactional.length > 0) {
        files.push({ file: `${folder}/${tag}_concurrent.sql`, transaction: false });
        out.set(`schema/${folder}/${tag}_concurrent.sql`, sql(statementsOf(nonTransactional)));
      }
    }
    return { folder, schema: h.schema, files };
  });
  if (chains.length > 0) {
    out.set(SKELETON_SCHEMA_MANIFEST, `${JSON.stringify({ chains }, null, 2)}\n`);
  }
  return out;
}

function renderHarnessExample(deployable: string): string {
  return `${JSON.stringify(
    {
      harnessContract: HARNESS_CONTRACT_VERSION,
      baseUrl: "http://127.0.0.1:4000",
      deployable,
      issuer: { port: 9400, clientId: "loom-conformance" },
      server: {
        command: "./bin/server",
        env: { PORT: "4000", OIDC_ISSUER: "{issuer}", OIDC_CLIENT_ID: "{clientId}" },
        readyPath: "/ready",
      },
    },
    null,
    2,
  )}\n`;
}

function renderHarnessReadme(): string {
  const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
  return [
    `# Harness contract, version ${HARNESS_CONTRACT_VERSION}`,
    "",
    "What the conformance gate needs from your server beyond the model's own HTTP surface. The machine-readable form, with the JSON Schema of a harness config, is `harness-contract.json`; `harness.example.json` is a config to start from.",
    "",
    "| Id | Level | The server must | Why |",
    "| --- | --- | --- | --- |",
    ...HARNESS_REQUIREMENTS.map(
      (r) => `| \`${r.id}\` | ${r.level} | ${cell(r.statement)} | ${cell(r.why)} |`,
    ),
    "",
    "## Not required",
    "",
    "| Not required | Why |",
    "| --- | --- |",
    ...HARNESS_NOT_REQUIRED.map((n) => `| ${cell(n.item)} | ${cell(n.why)} |`),
    "",
  ].join("\n");
}

function renderReadme(input: SkeletonInput, bundle: ReadonlyMap<string, string>): string {
  const { sys, deployable } = input;
  const has = (prefix: string) => [...bundle.keys()].some((p) => p.startsWith(prefix));
  const slug = serviceSlug(deployable);
  const rows: string[] = [
    `| \`${SKELETON_MODEL_DIR}/\` | The model: the \`.ddd\` sources everything below is derived from. |`,
    "| `contract/openapi.json` | The reference contract: every operation with its bodies and statuses, and the rules each operation checks under `x-rules`. |",
  ];
  if (bundle.has("contract/asyncapi.yaml")) {
    rows.push("| `contract/asyncapi.yaml` | The channels and the events they carry. |");
  }
  if (has("contract/messages.")) {
    rows.push(
      "| `contract/messages.*.json` | The message catalog: the text behind each message key. |",
    );
  }
  if (bundle.has(SKELETON_SCHEMA_MANIFEST)) {
    rows.push(
      '| `schema/` | The database schema as a migration chain in plain Postgres SQL. `schema/manifest.json` lists the chains in apply order, each with its files; a file marked `"transaction": false` runs outside a transaction, one statement at a time. |',
    );
  }
  if (has("briefs/")) {
    rows.push(
      "| `briefs/` | One page per unit of work: who may call it, the order of checks and the status of each refusal, what it writes and when that commits. Start at `briefs/README.md`. |",
    );
  }
  if (has("tests/e2e/")) {
    rows.push(
      "| `tests/e2e/` | The model's own end-to-end tests, run over HTTP against your server. |",
    );
  }
  if (has("docs/")) {
    rows.push(
      "| `docs/` | Evidence: requirement traceability, coverage and gaps, and the domain, workflow, schema, sequence and deployment views. |",
    );
  }
  rows.push(
    "| `harness/` | The harness contract: what the conformance gate needs from your server beyond HTTP. |",
    "| `skeleton.json` | This bundle's manifest: versions and file list. |",
  );
  const lines = [
    `# ${deployable}: skeleton of system ${sys.name}`,
    "",
    `Everything needed to build the backend deployable \`${deployable}\` in any stack, and to check it against the model. It holds no generated code.`,
    "",
    "| Part | What it is |",
    "| --- | --- |",
    ...rows,
    "",
  ];
  if (has("tests/e2e/")) {
    lines.push(
      "## Running the model's tests",
      "",
      "The tests are a vitest suite that speaks HTTP only. They need Node.js, not Loom.",
      "",
      "```bash",
      "cd tests/e2e && npm install",
      `${e2eBaseEnvVar(slug)}=http://127.0.0.1:4000 E2E_BEARER_TOKEN=<token> npx vitest run`,
      "```",
      "",
      "`E2E_BEARER_TOKEN` is sent as `Authorization: Bearer <token>` on every request; a model without sign-in needs none.",
      "",
    );
  }
  lines.push(
    "## Running the conformance gate",
    "",
    "The gate judges your server against the model: tenant isolation, authorization, the model's rules and the wire contract. Write a harness config from `harness/harness.example.json`, then:",
    "",
    "```bash",
    `ddd conform ${SKELETON_MODEL_DIR}/${input.entry} --config harness.json`,
    "```",
    "",
  );
  return lines.join("\n");
}
