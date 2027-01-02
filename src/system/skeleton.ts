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
//                        with `manifest.json` giving the apply order, and
//                        `row-security.sql` where a context has `rowSecurity: on`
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
import { callerSettings, renderRowSecuritySql } from "../generator/typescript/emit/row-security.js";
import { chainPasses, passHistories } from "../ir/plan/migration-chains.js";
import { finalTables } from "../ir/plan/ops-jobs.js";
import { deployableRowSecurity, type RowSecurityPlan } from "../ir/plan/row-security.js";
import { systemTablesOf } from "../ir/plan/system-tables.js";
import type { DeclaredSystemIR, EnrichedSystemIR, SystemIR } from "../ir/types/loom-ir.js";
import type { MigrationsIR } from "../ir/types/migrations-ir.js";
import { columnNamingOf, withColumnNaming } from "../ir/util/column-name.js";
import { splitTransactionalSteps } from "../ir/util/migration-steps.js";
import { descriptorFor } from "../platform/metadata.js";
import { platformFor } from "../platform/registry.js";
import type { SkeletonShell } from "../platform/surface.js";
import { emissionSink } from "../util/emission-sink.js";
import { inLanguageOf } from "../util/naming.js";
import { identifierSlug, serviceSlug } from "../util/service-slug.js";
import { TOOLCHAIN_VERSION } from "../util/toolchain-version.js";
import { ARTIFACT_PATHS, openApiPath } from "./artifact-paths.js";
import { systemBriefs } from "./briefs.js";
import { e2eBaseEnvVar } from "./e2e-render.js";

/** The files of a bundle the agent writes: form C's, listed under
 *  \`agentFiles\` in its manifest.  A writer never replaces one that exists. */
export function skeletonAgentFiles(bundle: ReadonlyMap<string, string>): string[] {
  const manifest = bundle.get("skeleton.json");
  if (manifest === undefined) return [];
  const m = JSON.parse(manifest) as { agentFiles?: string[] };
  return m.agentFiles ?? [];
}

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
export function skeletonDeployables(sys: DeclaredSystemIR): string[] {
  return sys.deployables.filter((d) => !descriptorFor(d.platform).isFrontend).map((d) => d.name);
}

/** Why a skeleton cannot be built for the requested deployable. */
export class SkeletonTargetError extends Error {}

/** The deployable a skeleton is built for: `requested`, or the only backend
 *  deployable.  Throws a `SkeletonTargetError` naming the choices otherwise. */
export function skeletonTarget(sys: DeclaredSystemIR, requested?: string): string {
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
  readonly sys: EnrichedSystemIR;
  /** A backend deployable of `sys` (see `skeletonTarget`). */
  readonly deployable: string;
  /** The model's `.ddd` sources, each with its path under `model/`. */
  readonly sources: readonly { readonly path: string; readonly text: string }[];
  /** The migration generations the deployable applies
   *  (`SystemEmission.deployableMigrations`). */
  readonly migrations: readonly MigrationsIR[];
  /** The entry source's path under `model/`: what `ddd conform` is given. */
  readonly entry: string;
  /** `a` (default): the bundle alone.  `c`: the bundle plus the deployable
   *  platform's typed shell (`PlatformSurface.skeletonShell`). */
  readonly form?: SkeletonForm;
}

/** A skeleton's form (docs/skeleton.md). */
export type SkeletonForm = "a" | "c";

/** Why form C cannot be built for `deployable`, or undefined when it can. */
export function skeletonFormRefusal(sys: DeclaredSystemIR, deployable: string): string | undefined {
  const d = sys.deployables.find((x) => x.name === deployable);
  if (!d) return `no deployable named ${deployable}`;
  if (platformFor(d.platform).skeletonShell) return undefined;
  return `skeleton form C builds a node shell; deployable ${deployable} is platform ${d.platform}`;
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
  "tables",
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
  const security = rowSecurityOf(input);
  if (security) {
    const histories = passHistories(chainPasses(sys, input.migrations));
    const schemas = new Set(finalTables(histories).map(({ table }) => table.schema ?? "public"));
    out.set(
      ROW_SECURITY_SQL,
      renderRowSecuritySql(security, runtimeLogin(deployable), [...schemas]),
    );
  }
  const shell = input.form === "c" ? renderShell(input, out) : undefined;
  for (const [p, text] of shell?.files ?? []) out.set(p, text);
  out.set(
    SKELETON_FILES.harnessContract,
    `${JSON.stringify(harnessContractDocument(), null, 2)}\n`,
  );
  out.set(SKELETON_FILES.harnessReadme, renderHarnessReadme());
  out.set(SKELETON_FILES.harnessExample, renderHarnessExample(deployable, input.form === "c"));
  out.set(SKELETON_FILES.readme, renderReadme(input, out, security));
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
        ...(shell ? { form: "c", agentFiles: [...shell.agentFiles].sort() } : {}),
        files: listed,
      },
      null,
      2,
    )}\n`,
  );
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Form C's shell, from the bundle's contract, briefs and schema manifest.
 *  Throws a `SkeletonTargetError` when the deployable's platform builds none, or
 *  none for its contract. */
function renderShell(input: SkeletonInput, bundle: ReadonlyMap<string, string>): SkeletonShell {
  const { sys, deployable } = input;
  const refusal = skeletonFormRefusal(sys, deployable);
  if (refusal) throw new SkeletonTargetError(refusal);
  const d = sys.deployables.find((x) => x.name === deployable)!;
  const openapi = bundle.get("contract/openapi.json");
  if (openapi === undefined) {
    throw new SkeletonTargetError(`deployable ${deployable} serves no contract`);
  }
  const slug = serviceSlug(deployable);
  const briefs = (
    systemBriefs(sys, new Map([[slug, openapi]])).find((b) => b.slug === slug)?.briefs ?? []
  ).map((b) => ({ route: b.route, file: `briefs/${b.file}`, outline: b.outline }));
  const shell = platformFor(d.platform).skeletonShell!({
    sys,
    deployable: d,
    openapi,
    briefs,
    ...(bundle.has(SKELETON_SCHEMA_MANIFEST) ? { schemaManifest: SKELETON_SCHEMA_MANIFEST } : {}),
  });
  if ("refusal" in shell) {
    throw new SkeletonTargetError(
      `skeleton form C has no type for a part of deployable ${deployable}'s contract: ${shell.refusal}; form A (the default) carries the contract as it is`,
    );
  }
  for (const p of shell.files.keys()) {
    if (bundle.has(p)) throw new Error(`skeleton form C: the shell writes ${p}, a bundle file`);
  }
  return shell;
}

/** The README section on form C's shell. */
function shellReadme(entry: string): string[] {
  return [
    "## The shell (form C)",
    "",
    "A node project that starts, creates the tables from `schema/`, signs the caller in and checks every request against the contract's types. Every operation of the contract is mounted in `src/routes.ts`, each answering 501 with its brief above it. The bodies are yours: database access, tenant filters, `requires` checks, invariants and masks, in the order each brief gives.",
    "",
    "| File | What it is |",
    "| --- | --- |",
    "| `src/routes.ts` | Yours: one body per operation. |",
    "| `src/contract.ts` | The contract's types, one zod schema per record, and each operation's inputs and answers. Regenerated. |",
    "| `src/http.ts` | Mounting: sign-in, request validation (422), the answer shaped by its type, and `problem(c, …)` for a refusal in the contract's shape. |",
    "| `src/auth.ts` | Sign-in: the bearer token verified against `OIDC_ISSUER` and `OIDC_AUDIENCE`, `currentUser` from its claims. |",
    "| `src/db.ts` | The `pg` pool for `DATABASE_URL`, and the start-up step that runs `schema/` in order. |",
    "| `src/server.ts`, `src/config.ts` | Start-up: `PORT`, `DATABASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_AUDIENCE`; `GET /ready`. |",
    "",
    "```bash",
    "npm install && npm run typecheck",
    "(cd tests/e2e && npm install)",
    `ddd conform ${SKELETON_MODEL_DIR}/${entry} --config harness/harness.example.json --suite tests/e2e`,
    "```",
    "",
    "The example config starts the shell with `npm start` against the database `DATABASE_URL` names. The gate's probes and the model's own tests judge the bodies.",
    "",
  ];
}

/** The schema manifest: the chains in apply order. */
const SKELETON_SCHEMA_MANIFEST = "schema/manifest.json";

/**
 * The deployable's migration chains as plain Postgres SQL (owner ruling on
 * #6559): one folder per chain in the generated tree's layout
 * (`contexts/<Context>`, `deployables/<deployable>`), one file per
 * generation's unit, every statement `;`-terminated, no runner's markers.
 * `manifest.json` lists the chains in apply order, each with the schema its
 * history table lives in and its files in order (a chain whose tables another
 * chain takes over or refers to in between is listed once per run of files); a file with
 * `"transaction": false` (a `CREATE INDEX CONCURRENTLY` unit) is applied
 * outside a transaction, one statement at a time.  The statements and the
 * file names are the ones node's migration files carry.
 */
function renderSchema(sys: SystemIR, migrations: readonly MigrationsIR[]): Map<string, string> {
  const out = emissionSink("system/skeleton");
  const sql = (statements: readonly string[]) => `${statements.join("\n\n")}\n`;
  const statementsOf = (steps: Parameters<typeof renderPgStep>[0][]) =>
    steps.flatMap((step) => splitPgStatements(renderPgStep(step)));
  const chains = chainPasses(sys, migrations).map(({ history: h, migrations: generations }) => {
    const folder = chainFolder(h);
    const files: { file: string; transaction: boolean }[] = [];
    for (const m of generations) {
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

function renderHarnessExample(deployable: string, shell: boolean): string {
  // Form C's shell starts with `npm start` and needs the database it creates
  // its tables in.
  const server = shell
    ? {
        command: "npm start",
        env: {
          PORT: "4000",
          DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/postgres",
          OIDC_ISSUER: "{issuer}",
          OIDC_CLIENT_ID: "{clientId}",
          OIDC_AUDIENCE: "{audience}",
        },
        readyPath: "/ready",
      }
    : {
        command: "./bin/server",
        env: {
          PORT: "4000",
          OIDC_ISSUER: "{issuer}",
          OIDC_CLIENT_ID: "{clientId}",
          OIDC_AUDIENCE: "{audience}",
        },
        readyPath: "/ready",
      };
  return `${JSON.stringify(
    {
      harnessContract: HARNESS_CONTRACT_VERSION,
      baseUrl: "http://127.0.0.1:4000",
      deployable,
      issuer: { port: 9400, clientId: "loom-conformance" },
      server,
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

/** The policies, run after the chains. */
const ROW_SECURITY_SQL = "schema/row-security.sql";

/** The login the policies name, as the generated compose stack spells it. */
const runtimeLogin = (deployable: string): string => `${identifierSlug(deployable)}_runtime`;

function rowSecurityOf({
  sys,
  deployable,
  migrations,
}: SkeletonInput): RowSecurityPlan | undefined {
  const d = sys.deployables.find((x) => x.name === deployable)!;
  const contexts = sys.subdomains
    .flatMap((s) => s.contexts)
    .filter((c) => d.contextNames.includes(c.name));
  return inLanguageOf(sys, () =>
    withColumnNaming(columnNamingOf(d), () =>
      deployableRowSecurity(sys, contexts, migrations, systemTablesOf(d)),
    ),
  );
}

/** What a server in another stack has to do for the policies to hold it. */
function rowSecurityReadme(plan: RowSecurityPlan, login: string): string[] {
  if (plan.secured.length === 0) {
    return [
      "## Row-level security",
      "",
      `The model turned it off: \`${ROW_SECURITY_SQL}\`, run once as the owner of the tables, takes the policies of an earlier version away.`,
      "",
    ];
  }
  const settings = callerSettings(plan);
  return [
    "## Row-level security",
    "",
    `**Open the request's transaction with the tenant set.** The policies of \`${ROW_SECURITY_SQL}\` show a statement the rows of that tenant beside those of no tenant:`,
    "",
    "```sql",
    "BEGIN;",
    `SELECT ${settings.map((s, i) => `set_config('${s}', $${i + 1}, true)`).join(", ")};`,
    "```",
    "",
    settings.length > 1
      ? `\`$1\` is the tenant the request works in; the others are the caller's claims of those names, which the rules for shared rows compare. Each is text, and empty where there is none. The \`true\` ends it with the transaction, so nothing stays on a pooled connection.`
      : "`$1` is the tenant the request works in, as text. The `true` ends it with the transaction, so nothing stays on a pooled connection.",
    "",
    `Sign in as \`${login}\`, a login that owns nothing and has the rights your server needs on the tables. Work for every tenant (an outbox relay, a sign-in lookup) runs \`SET LOCAL ROLE "${login}_platform"\` in a transaction of its own. Keep the tenant filter in every query: the policies are a second layer under it.`,
    "",
  ];
}

function renderReadme(
  input: SkeletonInput,
  bundle: ReadonlyMap<string, string>,
  security: RowSecurityPlan | undefined,
): string {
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
  if (security) {
    rows.push(
      `| \`${ROW_SECURITY_SQL}\` | The row-level security policies, run as the owner of the tables after the chains (below). |`,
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
    input.form === "c"
      ? `Everything needed to build the backend deployable \`${deployable}\` and to check it against the model, with a typed node shell to build it in (form C, below).`
      : `Everything needed to build the backend deployable \`${deployable}\` in any stack, and to check it against the model. It holds no generated code.`,
    "",
    "| Part | What it is |",
    "| --- | --- |",
    ...rows,
    "",
  ];
  if (input.form === "c") lines.push(...shellReadme(input.entry));
  if (security) {
    lines.push(...rowSecurityReadme(security, runtimeLogin(deployable)));
    if (input.form === "c") {
      lines.push(`The shell applies the chains alone: run \`${ROW_SECURITY_SQL}\` yourself.`, "");
    }
  }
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
