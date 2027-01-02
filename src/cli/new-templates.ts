// Starter-project templates for `ddd new` (the on-ramp verb).
//
// Pure string builders — no IR, no fs. `renderStarter` composes a shared
// DOMAIN block with a per-platform DEPLOYMENT block so the same model wires
// to whichever backend/frontend the author picked. The CLI validates the
// rendered source (via the in-memory `validate()` toolkit) before writing,
// so a template that drifts from the grammar fails fast rather than shipping
// a broken starter — `test/cli/new.test.ts` pins every combination.

import { hostReadsThroughApis } from "../platform/reads-through-apis.js";
import { frameworkFacts, TARGET_FACTS } from "../platform/target-facts.js";
import {
  BUILTIN_PACK_LATEST,
  type BuiltinPackFamily,
  type PackFormat,
  packFormatForBuiltin,
} from "../util/builtin-formats.js";
import { DEV_SCRAPE_TOKEN, RUNTIME_ENV } from "../util/runtime-wire-names.js";
import { LANGUAGE_VERSION } from "../util/toolchain-version.js";

export type StarterPlatform = "node" | "dotnet" | "elixir" | "java" | "python";
export type StarterTemplate = "blank" | "crud" | "tenant";
/** A design pack `ddd new` can scaffold = a registered built-in pack family.
 *  Not a second hand-written union: the packs this verb offers and the packs
 *  that exist are the same set by construction. */
export type DesignPack = BuiltinPackFamily;

export const STARTER_PLATFORMS: readonly StarterPlatform[] = [
  "node",
  "dotnet",
  "elixir",
  "java",
  "python",
];
export const STARTER_TEMPLATES: readonly StarterTemplate[] = ["blank", "crud", "tenant"];

/** The ui `framework:` a pack's FORMAT scaffolds into, rendered by a
 *  `platform: web` deployable.  `heex` packs are the exception: they mount on
 *  the Phoenix backend itself (one fullstack deployable), so they name no
 *  separate frontend. */
const FRONTEND_FRAMEWORK_FOR_FORMAT: Record<PackFormat, "react" | "svelte" | "vue" | "angular"> = {
  tsx: "react",
  svelte: "svelte",
  vue: "vue",
  angular: "angular",
  // Never read for a heex pack — `isLiveView` diverts those first — but the
  // record stays total so a NEW pack format cannot be added without deciding
  // what `ddd new` does with it.
  heex: "react",
};

/** The format the bareword `design: <family>` resolves to (via
 *  `BUILTIN_PACK_LATEST`), e.g. `mantine` → `tsx`. */
export function packFormatOf(design: DesignPack): PackFormat {
  const format = packFormatForBuiltin(design);
  if (!format) {
    // Unreachable: `design` is a registered family and every family's latest
    // version is in BUILTIN_PACK_FORMATS (pinned by builtin-pack tests).
    throw new Error(`no registered format for design pack '${design}'`);
  }
  return format;
}

/** The command that re-runs THIS CLI, derived from the process's own argv
 *  (`process.argv`: `[node, /abs/path/bin/cli.js, …]`), e.g.
 *  `node /home/me/Loc/bin/cli.js`.  `ddd new` prints this — in its `next:`
 *  hint, the `main.ddd` header and the README — instead of `npx ddd`: the
 *  scaffolded directory has no `package.json`, so `npx ddd` there resolves
 *  the unrelated public npm package named `ddd`, not Loom (ruling D11).
 *  Node hands `argv[1]` over already resolved to an absolute path, so the
 *  line works from any directory.  Falls back to `ddd` only when argv names
 *  no script (an embedder calling the CLI in-process). */
export function cliInvocation(argv: readonly string[]): string {
  const script = argv[1];
  if (!script) return "ddd";
  return `node ${shellQuote(script)}`;
}

/** POSIX-quote `s` when it holds anything a shell would split or expand. */
function shellQuote(s: string): string {
  return /^[\w./@%+=:,-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

const FORMAT_ORDER: readonly PackFormat[] = ["tsx", "vue", "svelte", "angular", "heex"];

/** Every design pack `ddd new --design` accepts, DERIVED from the built-in
 *  pack registry (`src/util/builtin-formats.ts`) and grouped by format.
 *
 *  Derived, not listed, so `--help`, `--design` validation and the packs that
 *  ship are one set: adding a pack directory + its registry entry is the
 *  whole change, and no hand-written list can fall behind it. */
export const DESIGN_PACKS: readonly DesignPack[] = (
  Object.keys(BUILTIN_PACK_LATEST) as DesignPack[]
)
  .slice()
  .sort(
    (a, b) =>
      FORMAT_ORDER.indexOf(packFormatOf(a)) - FORMAT_ORDER.indexOf(packFormatOf(b)) ||
      a.localeCompare(b),
  );

/** The packs of one format, in `DESIGN_PACKS` order — the grouping every
 *  human-facing list (the `--design` help, the `new` README) reads. */
export function designPacksForFormat(format: PackFormat): readonly DesignPack[] {
  return DESIGN_PACKS.filter((d) => packFormatOf(d) === format);
}

/** Backend listen port per platform (mirrors `defaultPort` in
 *  `src/platform/registry.ts`). */
export const BACKEND_PORT: Record<StarterPlatform, number> = {
  node: 3000,
  dotnet: 8080,
  elixir: 4000,
  java: 8081,
  python: 8000,
};
/** The `web` frontend's port for a ui framework: its `webDefaultPort` in
 *  `src/platform/target-facts.ts`, the port generation itself defaults to. */
export function frontendPort(framework: string): number {
  const port = frameworkFacts(framework)?.webDefaultPort;
  if (port === undefined) throw new Error(`ui framework '${framework}' has no web default port`);
  return port;
}

/** Turn an arbitrary project name into a valid Loom system identifier
 *  (PascalCase, leading letter). `my-app` → `MyApp`, `123` → `App123`. */
export function toSystemName(name: string): string {
  const parts = name
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const id = parts.map((p) => p[0]!.toUpperCase() + p.slice(1)).join("");
  if (id.length === 0) return "App";
  return /^[A-Za-z]/.test(id) ? id : `App${id}`;
}

/** True when the (platform, design) pair is the Phoenix LiveView fullstack
 *  shape — one deployable that both serves the API and mounts a HEEx UI.
 *  Keyed on the pack's FORMAT, so every heex pack (coreComponents, daisyui,
 *  the next one) takes this shape without being named here. */
function isLiveView(platform: StarterPlatform, design: DesignPack): boolean {
  return platform === "elixir" && packFormatOf(design) === "heex";
}

interface DomainBlock {
  /** Source lines for the `subdomain`/`context` block (2-space indented). */
  source: string;
  /** The single bounded-context name the deployment wires to. */
  context: string;
  /** The `api` the backend deployable serves and the scaffolded pages call. */
  api: { name: string; source: string };
  /** The aggregates, to declare each one's plural. */
  aggregates: readonly string[];
  /** The `index:` entries of its state resource. */
  indexes?: readonly string[];
}

/** The `language` block of a starter.  A name is exposed exactly as written
 *  unless it declares a plural, so every starter aggregate declares one. */
function languageBlock(aggregates: readonly string[]): string {
  const terms = aggregates.map((a) => `  term ${a} { plural: ${a}s }`).join("\n");
  return `
// The plural each name is exposed under: routes, tables, pages.
language Domain {
${terms}
}
`;
}

function blankDomain(): DomainBlock {
  return {
    context: "Notes",
    aggregates: ["Note"],
    // The scaffolded pages call a named api, so even the smallest starter
    // declares one.
    api: { name: "NotesApi", source: `  api NotesApi has routes(of: Core) { }` },
    source: `  subdomain Core {
    context Notes has handlers {
      // \`has crud\` is for a simple record: every plain field is the client's to
      // change.  An aggregate with a lifecycle writes its own create and operations.
      aggregate Note is optimisticallyConcurrent, has crud {
        title: string
        body: string
        invariant title.length > 0
      }
    }
  }`,
  };
}

function crudDomain(platform: StarterPlatform): DomainBlock {
  // A frozen backend renders no search and no filters.
  const live = !TARGET_FACTS[platform].frozen;
  const handlers = live ? "handlers(search: searchFields(), filters: filterFields())" : "handlers";
  return {
    context: "Projects",
    ...(live ? { indexes: ["Project.search(name)", "Task.search(title)"] } : {}),
    aggregates: ["Project", "Task"],
    api: {
      name: "TasksApi",
      // The api half of the paged read: the GET route bound to the handler
      // `pagedHandler` emits on the context.  The aggregates' CRUD routes are
      // derived either way.
      source: `  api TasksApi has routes(of: Core), pagedRoute(of: TasksInProject) { }`,
    },
    source: `  subdomain Core {
    // \`pagedHandler\` exposes the named read below as a paged queryHandler,
    // ordered by the retrieval's \`sort:\` (unfold it to see the source).
${
  live
    ? `    // \`searchFields()\` and \`filterFields()\` give every list a search and filters over
    // the fields that qualify; unfold \`handlers\`, then a list, to choose them.
`
    : ""
}    context Projects has ${handlers}, pagedHandler(of: TasksInProject) {
      // \`has crud\` is for a simple record: every plain field is the client's to
      // change.  An aggregate with a lifecycle writes its own create and operations.
      aggregate Project is optimisticallyConcurrent, has crud {
        name: string
        invariant name.length > 0
        derived display: string = name
      }

      aggregate Task is optimisticallyConcurrent, has crud {
        title: string
        done: bool
        project: Project id
      }

      // A list read is a criterion + retrieval pair, not a bespoke repository
      // find (a list-returning "find byX(...)" is an error —
      // loom.list-find-removed).
      criterion InProject(p: Project id) of Task = project == p
      retrieval TasksInProject(p: Project id) of Task {
        where InProject(p)
        sort: [title asc]
      }
    }
  }`,
  };
}

function renderDeployment(
  platform: StarterPlatform,
  design: DesignPack,
  { context, api: { name: api }, indexes }: DomainBlock,
): string {
  const index = indexes ? `, index: [${indexes.join(", ")}]` : "";
  const storage = `  storage primary { type: postgres }
  resource appState { for: ${context}, kind: state, use: primary${index} }`;
  const serves = `\n    serves: ${api},`;

  if (isLiveView(platform, design)) {
    // Phoenix LiveView on `platform: elixir`: a single fullstack deployable
    // mounts the HEEx UI.  Field order follows the grammar: …ui → port → design.
    return `${storage}

  deployable app {
    platform: elixir,
    contexts: [${context}],
    resources: [appState],${serves}
    ui: ${uiBinding(platform, design, api, "app")},
    port: ${BACKEND_PORT.elixir},
    design: ${design}
  }`;
  }

  // Backend + a separate `platform: web` frontend.  The design pack picks the
  // ui's framework through its FORMAT (`vuetify` is a vue pack, therefore a
  // `framework: vue` ui) — one mapping, in FRONTEND_FRAMEWORK_FOR_FORMAT,
  // instead of one `includes()` chain per pack family.
  const frontendFramework = FRONTEND_FRAMEWORK_FOR_FORMAT[packFormatOf(design)];
  return `${storage}

  deployable api {
    platform: ${platform},
    contexts: [${context}],
    resources: [appState],${serves}
    port: ${BACKEND_PORT[platform]}${platform === "elixir" ? ",\n    design: coreComponents" : ""}
  }

  deployable webApp {
    platform: web,
    targets: api,
    ui: ${uiBinding(platform, design, api, "api")},
    port: ${frontendPort(frontendFramework)},
    design: ${design}
  }`;
}

/** Whether the starter's frontend renders a page's calls on an api, so its pages
 *  are built from the api.  A frozen one gets a page of its own instead. */
function callsApis(platform: StarterPlatform, design: DesignPack): boolean {
  return (
    !isLiveView(platform, design) &&
    hostReadsThroughApis({
      platform: "web",
      framework: FRONTEND_FRAMEWORK_FOR_FORMAT[packFormatOf(design)],
      design,
    })
  );
}

/** The starter's `ui` block. */
function renderUi(platform: StarterPlatform, design: DesignPack, sys: string, api: string): string {
  const framework = uiFrameworkLine(platform, design);
  if (callsApis(platform, design))
    return `  ui WebApp has pages(of: [${api}]), home {${framework}
  }`;
  return `  // The \`${design}\` design is frozen: its pages call no api, so this ui starts
  // with one static page.  With \`design: shadcn\` on a React
  // frontend, \`ui WebApp has pages(of: [${api}]), home\` builds the list, form
  // and detail pages.
  ui WebApp {${framework}
    page Home { route: "/" body: Heading { "${sys}", level: 1 } }
  }`;
}

/** The deployable's `ui:` clause: it binds the api the ui's pages call. */
function uiBinding(
  platform: StarterPlatform,
  design: DesignPack,
  api: string,
  backend: string,
): string {
  return callsApis(platform, design) ? `WebApp { ${api}: ${backend} }` : "WebApp";
}

/** The ui's `framework:` line, when the starter's frontend is a `web`
 *  deployable rendering a framework other than React (the `web` default). */
function uiFrameworkLine(platform: StarterPlatform, design: DesignPack): string {
  if (isLiveView(platform, design)) return "";
  const framework = FRONTEND_FRAMEWORK_FOR_FORMAT[packFormatOf(design)];
  return framework === "react" ? "" : `\n    framework: ${framework}`;
}

/** The signed-in, multi-tenant starter (`--template tenant`): the smallest
 *  model with sign-in (OIDC against the bundled dev Keycloak), tenant-scoped
 *  data and one permission.  Written for the reference pair only (`platform:
 *  node`, React with `shadcn`). */
function renderTenantStarter(sys: string, invocation: string): string {
  return `// ${sys} — scaffolded by \`ddd new\` (template: tenant, platform: node).
// Edit this model, then regenerate:
//   ${invocation} generate system main.ddd -o . && docker compose up --build

version ${LANGUAGE_VERSION}

system ${sys} {

  // What a signed-in caller's token says.  \`tenantId\` names their organization.
  user { id: string  tenantId: Organization id  permissions: string[] }

  // Deny by default: every write and read below needs a \`requires\` gate.
  // Your provider's address, client and audience come from OIDC_ISSUER,
  // OIDC_CLIENT_ID and OIDC_AUDIENCE; docker compose sets them.
  auth { provider: keycloak }

  subdomain Core {
    // The dev Keycloak's \`demo-admin\` holds it; \`demo\` does not.
    permissions { manage }

    // The registry: one record per tenant.
    tenancy using Organization

    context Accounts has handlers {
      policy Manager(): bool = currentUser.permissions.contains(permissions.manage)

      aggregate Organization has crud(requires: Manager) {
        name: string
        invariant name.length > 0
        derived display: string = name
      }
      policy { read Organization requires currentUser.id != "" }
    }

    // \`has multitenancy\`: every record here belongs to the caller's
    // organization, and every read is filtered to it.
    context Projects has multitenancy, handlers {
      policy Manager(): bool = currentUser.permissions.contains(permissions.manage)

      aggregate Project has crud(requires: Manager) {
        name: string
        invariant name.length > 0
        derived display: string = name
      }
      policy { read Project requires currentUser.id != "" }
    }
  }

  api ${sys}Api has routes(of: Core) { }

  ui WebApp has pages(of: [${sys}Api]), home { }

  // The dev realm's users: \`demo\` and \`demo-admin\` share one organization,
  // \`demo-other\` is in a second one.  Run with the stack up:
  // \`cd e2e && npm install && npx vitest run\`.
  test e2e "one organization cannot read another's projects" against api {
    as { permissions: ["core.manage"] }
    let ours = ${sys}Api.createProject(name: "Ours")
    expect(${sys}Api.getProjectById(id: ours.id).name).toBe("Ours")
    as { tenantId: "00000000-0000-4000-8000-00000000de41" }
    expect(${sys}Api.getProjectById(id: ours.id)).toThrow(404)
  }

  storage primary { type: postgres }
  resource accountsState { for: Accounts, kind: state, use: primary }
  resource projectsState { for: Projects, kind: state, use: primary }

  deployable api {
    platform: node,
    contexts: [Accounts, Projects],
    resources: [accountsState, projectsState],
    serves: ${sys}Api,
    auth: required,
    // Which claim names the caller's organization.
    tenant: user.tenantId,
    port: ${BACKEND_PORT.node}
  }

  deployable webApp {
    platform: web,
    targets: api,
    ui: WebApp { ${sys}Api: api },
    auth: ui,
    port: ${frontendPort("react")},
    design: shadcn
  }
}
${languageBlock(["Organization", "Project"])}`;
}

/** Render the starter `.ddd` source for the chosen template + platform. */
export function renderStarter(opts: {
  name: string;
  template: StarterTemplate;
  platform: StarterPlatform;
  design: DesignPack;
  /** The CLI invocation to print in the regenerate hint — `cliInvocation(process.argv)`. */
  invocation: string;
}): string {
  const sys = toSystemName(opts.name);
  if (opts.template === "tenant") return renderTenantStarter(sys, opts.invocation);
  const domain = opts.template === "crud" ? crudDomain(opts.platform) : blankDomain();
  const deployment = renderDeployment(opts.platform, opts.design, domain);

  return `// ${sys} — scaffolded by \`ddd new\` (template: ${opts.template}, platform: ${opts.platform}).
// Edit this model, then regenerate:
//   ${opts.invocation} generate system main.ddd -o . && docker compose up --build

version ${LANGUAGE_VERSION}

system ${sys} {

  // Authentication is not wired yet.  Adding an \`auth { … }\` block (with a
  // \`user { … }\` claim shape) turns on deny-by-default, the language default
  // for an \`auth\` block: every client-reachable command and declared read on
  // an \`auth: required\` deployable must then carry a \`requires <expr>\` gate,
  // and the frontend deployable says \`auth: ui\` to get a sign-in.
  // README.md § "Authentication and authorization" has the block to paste,
  // the gates it asks for, and the \`enforcement: opt\` escape.

${domain.source}

${domain.api.source}

${renderUi(opts.platform, opts.design, sys, domain.api.name)}

${deployment}
}
${languageBlock(domain.aggregates)}`;
}

/** README § for a starter with no auth yet: how to add it. */
const STARTER_README_AUTH_SECTION = `## Authentication and authorization

The model starts without auth.  To wire OIDC, add a claim shape and an
\`auth\` block inside \`system { … }\`, and mark the backend deployable
\`auth: required\` and the frontend deployable \`auth: ui\` (without it the app
has no sign-in):

\`\`\`ddd
user {
  id: string
  role: string
  permissions: string[]
}
auth { provider: keycloak }
\`\`\`

The service reads its provider's address, client and audience from
\`OIDC_ISSUER\`, \`OIDC_CLIENT_ID\` and \`OIDC_AUDIENCE\`, and does not start
without them; \`docker compose\` sets all three.  Any OIDC provider works.

\`docker compose up\` brings a dev Keycloak with a \`demo\`/\`demo\` user, at
\`http://keycloak.localhost:8081\` on a node backend; if your browser does not
resolve that name (Safari), add \`127.0.0.1 keycloak.localhost\` to \`/etc/hosts\`.

An \`auth\` block is **deny-by-default** unless it says otherwise: every
client-reachable command (operations, creates, destroys, workflow starters and
handlers) and every *declared* read (repository finds, projections) must carry
a \`requires <expr>\` gate, or the build fails with
\`loom.default-deny-ungated\`.  \`requires true\` is the explicit
"intentionally public" escape.  Two things to know:

- Reads need a gate too — one line per aggregate in the context's
  \`policy\` block, \`policy { read <T> requires <expr> }\`, gates every read
  of it (\`GET /api/<plural>\`, \`GET /api/<plural>/{id}\`, each find).
  Without that line the build fails
  (\`loom.default-deny-list-ungated\` / \`loom.default-deny-by-id-ungated\`);
  \`requires false\` keeps a read closed.
- An aggregate marked \`changeAudited\` appends every change to the built-in
  \`AuditEntry\` trail; gate the trail like any read, with a permission only
  auditors hold: \`policy { read AuditEntry requires
  currentUser.permissions.contains(permissions.auditor) }\`.
- \`has crud\` generates create/update/destroy — gate them by naming a
  \`policy\` and handing it to the macro:
  \`aggregate X has crud(requires: <Policy>)\`.  The paged read
  \`pagedHandler\` exposes takes the same argument:
  \`context X has pagedHandler(of: <Read>, requires: <Policy>)\`.

For the opt-in posture instead — only the members that declare a
\`requires\` are gated, everything else serves any authenticated caller —
say so explicitly:

\`\`\`ddd
auth { provider: keycloak  enforcement: opt }
\`\`\`

See https://github.com/Loom-Harness/loc/blob/main/docs/auth.md for the full
authorization layer (\`permissions\`, \`policy\`, \`mask unless\`).
`;

/** README § for `--template tenant`, which ships signed-in. */
const TENANT_README_SECTION = `## Sign in

The stack includes a development Keycloak, at \`http://keycloak.localhost:8081\`
on a node backend; if your browser does not resolve that name (Safari), add
\`127.0.0.1 keycloak.localhost\` to \`/etc/hosts\`.  Sign in at the
frontend as one of these (each password is the user name):

| User | Organization | \`manage\` permission |
| --- | --- | --- |
| \`demo\` | Demo Organization | no: it reads, and a create answers 403 |
| \`demo-admin\` | Demo Organization | yes: it creates projects and organizations |
| \`demo-other\` | Other Organization | no |

These users and the two organizations exist only in the development stack
\`docker compose\` starts.  A production deployment points \`OIDC_ISSUER\` at
your own identity provider instead.

\`main.ddd\` carries a \`test e2e\` that proves \`demo-other\` cannot read what
the first organization wrote.  With the stack up:

\`\`\`bash
cd e2e && npm install && npx vitest run
\`\`\`

## Organizations and gates

\`tenancy using Organization\` names the tenant registry; a context that
\`has multitenancy\` holds tenant data, which only its organization reads; the
backend's \`tenant: user.tenantId\` says which claim names the caller's
organization.  The model is **deny-by-default**: every write and every read
needs a \`requires\` gate (the \`policy\` lines in \`main.ddd\`).

See https://github.com/Loom-Harness/loc/blob/main/docs/tenancy.md and
https://github.com/Loom-Harness/loc/blob/main/docs/auth.md.
`;

/** Where the README sends a reader for the whole API.  The node backend
 *  serves its OpenAPI document to the scrape token alone. */
function surfaceLine(platform: StarterPlatform, port: number): string {
  const served =
    platform === "node"
      ? `\`curl -H 'Authorization: Bearer ${DEV_SCRAPE_TOKEN}' localhost:${port}/openapi.json\`\n(the \`${RUNTIME_ENV.scrapeToken}\` in docker-compose.yml)`
      : "`GET /openapi.json`";
  return `The full surface is in \`contracts/api.openapi.json\` once generated, and\nserved at ${served}.`;
}

/** Running the API outside Docker: with the two roles compose gives it, since an app
 *  with append-only tables refuses to start as their owner. */
const NODE_FROM_SOURCE_SECTION = `### Run the API from source

Give the database a port on your machine, in \`docker-compose.override.yml\`:

\`\`\`yaml
services:
  db:
    ports: ["5432:5432"]
\`\`\`

\`\`\`bash
docker compose up -d db db-bootstrap
cd api && npm install
DATABASE_URL=postgres://api_runtime:api_runtime@localhost:5432/api \\
MIGRATOR_DATABASE_URL=postgres://postgres:postgres@localhost:5432/api \\
npm run dev
\`\`\`

The app works as \`api_runtime\`, which owns no table, and only the migrations run
as the owner.  An app with rows that nobody may change (\`is changeAudited\`,
\`is appendOnly\`, the records of who entered another tenant) refuses to start with
the owner in \`DATABASE_URL\`.  Set the other variables of the \`api\` service in \`docker-compose.yml\` the same way.

`;

/** The project README — platform-aware run instructions. */
export function renderReadme(opts: {
  name: string;
  platform: StarterPlatform;
  design: DesignPack;
  /** The CLI invocation to print in the run instructions — `cliInvocation(process.argv)`. */
  invocation: string;
  template?: StarterTemplate;
}): string {
  const backendPort = BACKEND_PORT[opts.platform];
  const liveView = isLiveView(opts.platform, opts.design);
  // Same format→frontend mapping the model itself was rendered from, so the
  // README can never name a framework or a port the deployment doesn't use.
  const framework = FRONTEND_FRAMEWORK_FOR_FORMAT[packFormatOf(opts.design)];
  const frameworkLabel = { react: "React", svelte: "Svelte", vue: "Vue", angular: "Angular" }[
    framework
  ];
  const frontendLine = liveView
    ? `- Frontend (LiveView):  http://localhost:${backendPort}`
    : `- Frontend (${frameworkLabel}): http://localhost:${frontendPort(framework)}`;

  return `# ${opts.name}

A Loom project scaffolded with \`ddd new\` — platform **${opts.platform}**${
    liveView ? " (Phoenix LiveView)" : `, frontend **${opts.design}**`
  }.

\`main.ddd\` is the single source of truth for the whole stack.

## Run it

\`\`\`bash
# 1. Generate the project tree + docker-compose.yml in place
${opts.invocation} generate system main.ddd -o .

# 2. Build and start the stack
docker compose up --build
\`\`\`

(That is the command that ran \`ddd new\`.  Not \`npx ddd\`: this directory has
no \`package.json\`, so \`npx ddd\` here fetches an unrelated npm package named
\`ddd\`.  A bare \`ddd\` works only if you linked the CLI yourself.)

Then open:

- Backend API:          http://localhost:${backendPort}
${frontendLine}

Every REST route is mounted under \`/api\`, named by the aggregate's
snake_cased plural — \`curl localhost:${backendPort}/api/<aggregates>\`, e.g. a
\`Project\` aggregate serves \`GET /api/projects\` and \`GET /api/projects/{id}\`.
${surfaceLine(opts.platform, backendPort)}

${opts.platform === "node" ? NODE_FROM_SOURCE_SECTION : ""}## Edit the model

Change \`main.ddd\` and re-run \`${opts.invocation} generate system main.ddd -o .\`.
Generation overwrites its own output every run; pin any file you hand-edit
in \`.loomignore\` so it survives (see the comments in that file).
Rebuild the images afterwards with \`docker compose up --build\`: without
\`--build\`, compose keeps running the old ones.

Schema changes become migrations once you record them.  The first time the
database has to be kept rather than recreated, run
\`${opts.invocation} migrate add initial main.ddd\`; after every later schema
change, \`${opts.invocation} migrate add <what-changed> main.ddd\` (kebab-case).
Each run writes the change to \`migrations/\` — **commit that directory**.
\`generate\` renders every backend's migrations from it, and refuses to run
while the model has a schema change that is not recorded there.

The first \`migrate add\` renames the initial migration files.  The ones
generated before it (\`…_initial.sql\` under \`api/migrations/\`, not listed in
their folder's \`meta/_journal.json\`) are no longer run; delete them.

${opts.template === "tenant" ? TENANT_README_SECTION : STARTER_README_AUTH_SECTION}
## Learn more

- Language reference: https://github.com/Loom-Harness/loc/blob/main/docs/language.md
- CLI & workflow:     https://github.com/Loom-Harness/loc/blob/main/docs/tools.md
`;
}

/** A `.loomignore` seeded with the customary pins, commented out so nothing
 *  is pinned until the author opts in (uncomments a line). */
export function renderLoomignore(): string {
  return `# .loomignore — pin files you hand-edit so \`ddd generate system\` leaves
# them alone. gitignore syntax; paths are relative to this directory.
# See https://github.com/Loom-Harness/loc/blob/main/docs/tools.md#loomignore
#
# Uncomment the entrypoints/config you customise:
# Program.cs
# /host/index.ts
# package.json
# *.csproj
# tsconfig.json
# drizzle.config.ts
`;
}

/**
 * MIT grant written at the root of a project `ddd new` scaffolds.  Loom
 * itself is proprietary, but generated OUTPUT is licensed to the user
 * under MIT so that production users can ship it without inheriting the
 * generator's terms.  The companion FAQ lives at `docs/license-faq.md` in the Loom
 * repo.
 *
 * Scaffold-time only.  `ddd new` owns the project's identity files
 * (main.ddd / README.md / .loomignore), so the licence belongs with them;
 * `ddd generate` writes only build output.  Writing it on every generate
 * would drop a LICENSE into a tree the user may have licensed differently,
 * and re-create it after every delete — so a user generating into a tree
 * they did not scaffold keeps whatever LICENSE they already have.
 */
export const GENERATED_OUTPUT_LICENSE = `MIT License

Copyright (c) ${new Date().getFullYear()} the authors of this generated project.

This project was scaffolded by Loom (https://github.com/Loom-Harness/loc), a
proprietary DDD code generator.
The generator's license does NOT extend to this output: every file in
this directory is licensed to you under the MIT License below.  Any
runtime helper snippets that Loom embedded verbatim into this project
are dual-licensed MIT OR Apache-2.0 in this context.  See
https://github.com/Loom-Harness/loc/blob/main/docs/license-faq.md for the
full posture.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT.  IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS
BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN
ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
