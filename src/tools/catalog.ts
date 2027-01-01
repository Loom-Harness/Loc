// ---------------------------------------------------------------------------
// The Loom agent-tool catalog (D-AGENT-TOOLS) — one transport-neutral set of
// tool definitions over the `src/api/` toolkit.  Every transport reuses it
// verbatim: the MCP stdio server (`packages/ddd-mcp`), the in-browser
// playground chat (direct dispatch), and any future HTTP host.
//
// Each entry pairs a JSON-Schema input with a handler that calls the toolkit
// and returns a contract wire shape.  Tools are PURE functions of their inputs
// (model `source` in → report / new-source out) — no server-side state, no
// filesystem side effect.  No MCP dependency, no Node-only imports → browser-safe.
//
// This module hosts the GENERATIVE family (the authoring loop), the EVOLUTION
// family (snapshot / diff / migration status + record — each RETURNS what the
// CLI would write), AND the full
// NAVIGATIONAL family (§4b) over the LSP providers, addressed by symbol name:
// the read verbs (find_symbol / references / hover) and the rewrite verbs
// (rename / quickfix / unfold_macro) — the latter RETURN edits, never applying
// them (contract §3).  See https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/agent-tools-and-mcp.md §4b.
// ---------------------------------------------------------------------------

import {
  applyPatches,
  briefs,
  conformanceProbes,
  diff,
  findSymbol,
  generate,
  hatches,
  hover,
  listPrimitives,
  migrationStatus,
  outline,
  quickfix,
  readModel,
  recordMigration,
  references,
  rename,
  renderFile,
  scaffoldTestStubs,
  skeleton,
  snapshot,
  unfoldMacro,
  validate,
} from "../api/index.js";
import type { ModelPatch } from "../diagnostics/contract.js";

/** A single agent tool: a name, an LLM-facing description, a JSON-Schema input,
 *  and a handler that runs it against the toolkit. */
export interface ToolDef {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments (what MCP / function-calling needs). */
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<unknown>;
}

const SOURCE_SCHEMA = {
  type: "object",
  properties: { source: { type: "string", description: "The .ddd model source." } },
  required: ["source"],
  additionalProperties: false,
} as const;

/** No-argument tool schema (loom_list_primitives is a static catalog). */
const EMPTY_SCHEMA = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

function reqString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string") throw new Error(`'${key}' must be a string`);
  return v;
}

function optString(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== "string") throw new Error(`'${key}' must be a string`);
  return v;
}

function optFiles(
  args: Record<string, unknown>,
  key: string,
): { name: string; content: string }[] | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  const ok =
    Array.isArray(v) &&
    v.every(
      (f) =>
        typeof f === "object" &&
        f !== null &&
        typeof (f as { name?: unknown }).name === "string" &&
        typeof (f as { content?: unknown }).content === "string",
    );
  if (!ok) throw new Error(`'${key}' must be an array of { name, content } strings`);
  return v as { name: string; content: string }[];
}

function optStrings(args: Record<string, unknown>, key: string): string[] | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    throw new Error(`'${key}' must be an array of strings`);
  }
  return v as string[];
}

function optBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") throw new Error(`'${key}' must be a boolean`);
  return v;
}

/** The files of a model's committed `migrations/` directory, as the
 *  migration-chain tools take them. */
const MIGRATIONS_SCHEMA = {
  type: "array",
  description:
    "The files of the model's committed migrations/ directory ({ name, content } each — `name` is the path inside migrations/, e.g. contexts/Sales/20260101000000_initial.json). Omit when the model has no migrations/ directory yet.",
  items: {
    type: "object",
    properties: { name: { type: "string" }, content: { type: "string" } },
    required: ["name", "content"],
    additionalProperties: false,
  },
} as const;

/** `{ source, symbol }` schema shared by the read-navigation tools. */
const SYMBOL_SCHEMA = {
  type: "object",
  properties: {
    source: { type: "string", description: "The .ddd model source." },
    symbol: {
      type: "string",
      description:
        "Dotted symbol path — short form 'Order.customerId' when unambiguous, fully qualified 'Sales.Order.customerId' or a whole address ('aggregate Sales.Order') otherwise. Same address space as loom_outline and the diagnostic node fields.",
    },
  },
  required: ["source", "symbol"],
  additionalProperties: false,
} as const;

export const TOOLS: ToolDef[] = [
  {
    name: "loom_validate",
    description:
      "Validate a .ddd model source. Returns coded, located diagnostics (each with an optional fix-hint patch) plus the model outline. Use this as the repair loop's oracle.",
    inputSchema: SOURCE_SCHEMA,
    handler: (args) => validate(reqString(args, "source")),
  },
  {
    name: "loom_outline",
    description:
      "Return the model's outline — the address book of contexts, aggregates, and members. The addresses here are exactly the `target`s loom_apply_patch takes and the diagnostics point at.",
    inputSchema: SOURCE_SCHEMA,
    handler: (args) => outline(reqString(args, "source")),
  },
  {
    name: "loom_read_model",
    description:
      "Return the RESOLVED model — each system's deployables (name/platform/port) plus every aggregate's canonical wire shape (the ordered DTO fields id → properties → containments → derived, each with rendered type, optionality, and provenance), plus every requirement with its long-form body (description, rationale, source, owner, tags). This is the semantic wire contract loom_outline (a name-only address book) omits — use it to see what a field's type actually is and what the backend will emit. Runs lowering + enrichment; empty when the source can't lower.",
    inputSchema: SOURCE_SCHEMA,
    handler: (args) => readModel(reqString(args, "source")),
  },
  {
    name: "loom_briefs",
    description:
      "Return the BRIEFS of the model's backend deployables: one Markdown page per unit of work (each aggregate create / operation / destroy, each routed handler, each workflow start), written for an agent implementing that unit in another stack. Each brief states who may call it (sign-in, tenancy stance, `requires` gates), the order of checks and the status each refusal answers, merge-patch update semantics, the rules every write checks (invariants with their `errors[].code`, reference admission scopes), when writes commit, the If-Match/ETag convention, and the status table of the reference OpenAPI contract. Rendered from the compiler's plan facts — the same facts as the contract's `x-rules`. `unit` narrows to one unit (e.g. 'Invoice.writeOff', 'workflow payInvoice', 'handler ListInvoicesByNumber'); `deployable` to one deployable.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        deployable: { type: "string", description: "Only this backend deployable's briefs." },
        unit: { type: "string", description: "Only this unit's brief." },
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) =>
      briefs(reqString(args, "source"), {
        ...(optString(args, "deployable") !== undefined
          ? { deployable: optString(args, "deployable") }
          : {}),
        ...(optString(args, "unit") !== undefined ? { unit: optString(args, "unit") } : {}),
      }),
  },
  {
    name: "loom_skeleton",
    description:
      "Return SKELETON form A of one backend deployable: every file a team needs to build that deployable in a stack Loom does not emit, and to check it against the model, with no generated code. The bundle holds the model source (`model/`), the reference OpenAPI contract with its `x-rules`, the message catalog and the AsyncAPI document (`contract/`), one brief per unit of work (`briefs/`), the model's backend `test e2e` suite as a vitest + fetch project (`tests/e2e/`), the migration chains as plain Postgres SQL with an apply-order manifest (`schema/`), the traceability evidence and the Mermaid / LikeC4 views (`docs/`), the harness contract the conformance gate needs (`harness/`), a README and a manifest (`skeleton.json`). Each model-derived file is the one `generate system` emits. `deployable` is required when the system has more than one backend deployable. Answers `error` instead of files when the model does not validate.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        deployable: {
          type: "string",
          description: "The backend deployable to build the bundle for.",
        },
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) =>
      skeleton(reqString(args, "source"), {
        ...(optString(args, "deployable") !== undefined
          ? { deployable: optString(args, "deployable") }
          : {}),
      }),
  },
  {
    name: "loom_list_primitives",
    description:
      "List the closed page-body primitive vocabulary the UI walker admits (layout/display/input primitives — Stack, Group, Grid, Table, Field, Heading, Button, Card, CreateForm, … — plus the sub-primitives Tab/Column). These are the ONLY names valid as component types in a page/component body without declaring a domain type — consult this before authoring UI to avoid inventing primitives the validator rejects. Takes no arguments.",
    inputSchema: EMPTY_SCHEMA,
    handler: () => Promise.resolve(listPrimitives()),
  },
  {
    name: "loom_generate",
    description:
      "Validate a .ddd model and report the deployable manifest (name / platform / port). Writes no files.",
    inputSchema: SOURCE_SCHEMA,
    handler: (args) => generate(reqString(args, "source")),
  },
  {
    name: "loom_apply_patch",
    description:
      "Apply node-addressed model patches to a .ddd source. Each patch is { op: add|replace|remove|insert|rename, target: <node address>, source?: <.ddd text>, position? }. add appends a member to a free-body container; replace/remove edit the targeted node; insert places source before/after a sibling or at header-end (before the target's opening '{', for header clauses); rename changes a declaration's name and every cross-reference to it (source is the new name). Atomic — if any patch fails to resolve, nothing is applied. Returns the patched source or per-patch errors.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        patches: {
          type: "array",
          description: "Node-addressed edits, applied atomically.",
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["add", "replace", "remove", "insert", "rename"] },
              target: {
                type: "string",
                description:
                  "Canonical node address, e.g. 'aggregate Sales.Order.status' or 'context Sales' (an add target is the container; a rename target is the declaration).",
              },
              source: {
                type: "string",
                description:
                  ".ddd text for the new/replacement node (required for add/replace/insert); the new name for rename.",
              },
              position: {
                type: "string",
                enum: ["before", "after", "header-end"],
                description:
                  "For op=insert only: place source before/after the target sibling, or at header-end (before its '{'). Default 'after'.",
              },
            },
            required: ["op", "target"],
            additionalProperties: false,
          },
        },
      },
      required: ["source", "patches"],
      additionalProperties: false,
    },
    handler: (args) => {
      const source = reqString(args, "source");
      if (!Array.isArray(args.patches)) throw new Error("'patches' must be an array");
      return applyPatches(source, args.patches as ModelPatch[]);
    },
  },
  {
    name: "loom_scaffold_tests",
    description:
      "Insert a `test e2e \"<TC>: <title>\" against <deployable> verifies <TC> { … }` stub after every testCase that has no executable test, built from the test case's title and its requirement. Each stub's body is comments only, so the patched model is REFUSED (loom.test-verifies-without-expect) until you write the expect(…) that shows the requirement holds. Never edits an existing test. Returns { ok, source (patched), stubs: [{ testCase, patch }], reason? } and writes nothing; the stubs are loom_apply_patch patches. `against` names the deployable the stubs run against (default: the model's only backend).",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        against: {
          type: "string",
          description:
            "The deployable the stubs run against; required when the model has more than one backend.",
        },
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) => {
      const against = optString(args, "against");
      return scaffoldTestStubs(reqString(args, "source"), against !== undefined ? { against } : {});
    },
  },
  {
    name: "loom_find_symbol",
    description:
      "Locate a symbol by name. Returns its canonical address, kind, name-token range, and parent declaration. Optional 'kind' (e.g. 'aggregate', 'property', 'operation') disambiguates a name shared across kinds. An ambiguous or unknown symbol returns { error, candidates } — never a silent pick.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        symbol: {
          type: "string",
          description:
            "Dotted symbol path — short form 'Order.customerId' when unambiguous, fully qualified otherwise.",
        },
        kind: {
          type: "string",
          description:
            "Optional kind filter — the node's own kind (aggregate / valueobject / property / containment / derived / operation / function / event / enum / value / repository / find / context / deployable / …).",
        },
      },
      required: ["source", "symbol"],
      additionalProperties: false,
    },
    handler: (args) =>
      findSymbol(reqString(args, "source"), reqString(args, "symbol"), optString(args, "kind")),
  },
  {
    name: "loom_references",
    description:
      "Find every usage site of a symbol (including its declaration) — member accesses and bare refs the cross-reference index can't see are included. Returns located ranges. Ambiguous/unknown symbol returns { error, candidates }.",
    inputSchema: SYMBOL_SCHEMA,
    handler: (args) => references(reqString(args, "source"), reqString(args, "symbol")),
  },
  {
    name: "loom_hover",
    description:
      "The hover bubble (markdown) for a symbol — its signature / type summary, exactly as the editor shows. Ambiguous/unknown symbol returns { error, candidates }.",
    inputSchema: SYMBOL_SCHEMA,
    handler: (args) => hover(reqString(args, "source"), reqString(args, "symbol")),
  },
  {
    name: "loom_rename",
    description:
      "Rename a symbol everywhere — returns the text edits (declaration + every use site, including member accesses the cross-reference index can't see), WITHOUT applying them. Apply the edits to your buffer. Ambiguous/unknown symbol returns { error, candidates }.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        symbol: {
          type: "string",
          description: "Dotted symbol path of the declaration to rename.",
        },
        newName: { type: "string", description: "The new name." },
      },
      required: ["source", "symbol", "newName"],
      additionalProperties: false,
    },
    handler: (args) =>
      rename(reqString(args, "source"), reqString(args, "symbol"), reqString(args, "newName")),
  },
  {
    name: "loom_quickfix",
    description:
      "Return the fix-hint edits for a diagnostic code (from loom_validate), WITHOUT applying them. 'at' is the diagnostic's node address — required when several diagnostics share the code. Returns { edits, title } or { error } (not-found / ambiguous / no-fix).",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        code: {
          type: "string",
          description: "The diagnostic code to fix, e.g. 'loom.bare-aggregate-in-type'.",
        },
        at: {
          type: "string",
          description:
            "Optional node address (the diagnostic's 'node' field) — disambiguates when several diagnostics share the code.",
        },
      },
      required: ["source", "code"],
      additionalProperties: false,
    },
    handler: (args) =>
      quickfix(reqString(args, "source"), reqString(args, "code"), optString(args, "at")),
  },
  {
    name: "loom_unfold_macro",
    description:
      "Unfold a 'with <macro>(...)' clause on a host into its expanded source — returns the refactor edits, WITHOUT applying them. 'on' is the host symbol (e.g. an aggregate). Returns { edits, title } or { error } (not-found with the macros it does carry / cannot-unfold).",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        macro: { type: "string", description: "The macro name to unfold, e.g. 'crud'." },
        on: {
          type: "string",
          description: "The host symbol the macro is applied to (e.g. 'Order').",
        },
      },
      required: ["source", "macro", "on"],
      additionalProperties: false,
    },
    handler: (args) =>
      unfoldMacro(reqString(args, "source"), reqString(args, "macro"), reqString(args, "on")),
  },
  {
    name: "loom_snapshot",
    description:
      "Capture the provenance rule snapshots a .ddd model would write — the toolkit equivalent of the CLI `ddd snapshot` prebuild step (and the playground's snapshot button). Returns immutable `provenance/*.json` files (path + content); `files` is empty (still ok) when the model writes no `provenanced` field, so there is nothing to snapshot. Writes nothing to disk.",
    inputSchema: SOURCE_SCHEMA,
    handler: (args) => snapshot(reqString(args, "source")),
  },
  {
    name: "loom_diff",
    description:
      "The evolution diff between a previous `.ddd` source (`baseline`) and the new one (`source`) — the same signals the playground's Migrations dock surfaces for a human. Returns (a) the schema migrations the change implies per migration chain, rendered to Postgres SQL, with each migration's `destructive` data-loss flag (the `--allow-destructive` gate), and (b) the wire-contract delta classified breaking vs additive. `breaking` is true on ANY breaking wire change or destructive migration; each change's `class` (compatible / breaking-for-clients / breaking-for-data) and the report's `breakingForClients` / `breakingForData` say who it breaks — the same verdict `ddd diff` gives. Omit `baseline` to derive the first-run (\"Initial\") migration with the wire diff skipped. Whenever the wire was not compared, `wireCompared` is false and `breakingForClients` (and `breaking`, unless a migration is destructive) is null, meaning unknown, not compatible. A broken `source` returns ok:false with diagnostics — repair with loom_validate first.",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description: "The NEW (current) .ddd model source — the target of the diff.",
        },
        baseline: {
          type: "string",
          description:
            "The PREVIOUS .ddd model source to diff against. Omit for the first-run migration (everything reads 'Initial', wire diff skipped). A baseline that does not parse or validate fails the call (ok:false) rather than reading as absent.",
        },
        migrations: {
          ...MIGRATIONS_SCHEMA,
          description:
            "The files of the model's committed migrations/ directory ({ name, content } each). When given, the chain's head is the schema baseline, so the migrations reported are exactly what `ddd migrate add` would record; the wire diff still needs `baseline` (without it `wireCompared` is false).",
        },
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) =>
      diff(reqString(args, "source"), optString(args, "baseline"), optFiles(args, "migrations")),
  },
  {
    name: "loom_migration_status",
    description:
      "What the model's committed migration chain records against what the model describes — the toolkit twin of `ddd migrate status`. Per chain (one per context, one per backend deployable for its runtime tables): the chain's head entry, `unrecordedSteps` (schema changes no migration records yet) and `destructive` (recording them loses or refuses data, so it needs the explicit acknowledgement). `unrecorded: true` means a migration must be recorded (loom_migration_record) before a database can be brought to the model; nothing records or applies one implicitly. Pass the chain's files as `migrations`; omit them when the model has no `migrations/` directory yet (then every chain's schema is unrecorded and records as its `Initial`). Writes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        migrations: MIGRATIONS_SCHEMA,
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) => migrationStatus(reqString(args, "source"), optFiles(args, "migrations")),
  },
  {
    name: "loom_migration_record",
    description:
      "Record the model's schema changes since each chain's head as a new named migration — the toolkit twin of `ddd migrate add <name> [--allow-destructive]`. Returns the new chain files (`{ name, path, content }`, path `migrations/<name>`, where `name` is `contexts/<Context>/…` or `deployables/<deployable>/…`) for you to add to the model's `migrations/` directory; writes nothing. A destructive change (a dropped column or table, a NOT NULL add with no backfill, a narrowing type, a reshape) is REFUSED (`ok: false`, `needsAcknowledgement: true`) unless `allowDestructive` is true — set it only once the data loss is intended, never as a default. `files` is empty (still ok) when nothing changed since the head. Check loom_migration_status first.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        migrations: MIGRATIONS_SCHEMA,
        name: {
          type: "string",
          description:
            "kebab-case migration name describing the change, e.g. 'add-order-note' ('initial' for the first recording).",
        },
        allowDestructive: {
          type: "boolean",
          description:
            "The explicit destructive acknowledgement (`--allow-destructive`): let data-losing steps into the migration. Default false.",
        },
        now: {
          type: "string",
          description:
            "The UTC clock the entries are numbered from, as YYYYMMDDHHMMSS. Default: now. Pass it for a reproducible result.",
        },
      },
      required: ["source", "name"],
      additionalProperties: false,
    },
    handler: (args) => {
      const now = optString(args, "now");
      if (now !== undefined && !/^\d{14}$/.test(now)) {
        throw new Error("'now' must be a UTC timestamp YYYYMMDDHHMMSS");
      }
      return recordMigration(reqString(args, "source"), optFiles(args, "migrations"), {
        name: reqString(args, "name"),
        allowDestructive: optBoolean(args, "allowDestructive"),
        now,
      });
    },
  },
  {
    name: "loom_render_file",
    description:
      "Render one output path exactly as `ddd generate system -o <out>` lays it out, without writing anything — the toolkit twin of `ddd render`. `role` says what the path is: `generated` (a file generation overwrites), `hatch-stub` (the fresh stub of an extern implementation file, which is the user's once it exists — diff it against their file to carry a renamed or re-signed hook into it; `owner` names the construct), or `absent` (the model produces no such path). Pass `migrations` so migration files render as the CLI writes them.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        path: {
          type: "string",
          description: "Output-relative path, e.g. 'api/domain/order.ts'.",
        },
        migrations: MIGRATIONS_SCHEMA,
      },
      required: ["source", "path"],
      additionalProperties: false,
    },
    handler: (args) =>
      renderFile(reqString(args, "source"), reqString(args, "path"), {
        migrations: optFiles(args, "migrations"),
      }),
  },
  {
    name: "loom_hatches",
    description:
      "Every extern implementation (hatch) file the model calls for: its output path, owning construct (`Ctx.Agg` for an aggregate's extern operations, `Ctx.Handler` for an extern handler), the expected signatures as .ddd text, and the fresh stub. Pass `existing` (the output-relative paths that exist) to get `present` / `pending` per file — `ddd generate system` refuses while one is pending, and `ddd scaffold` writes the pending ones. Reads no user file and does not check what an existing file implements; diff it against `stub` yourself.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        existing: {
          type: "array",
          items: { type: "string" },
          description: "Output-relative paths that exist on disk.",
        },
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) =>
      hatches(reqString(args, "source"), { existing: optStrings(args, "existing") }),
  },
  {
    name: "loom_conformance_probes",
    description:
      "What the conformance gate checks on a server built for this model, in any stack: per backend deployable, every tenant, authorization and rule probe (the principals it presents, the requests it makes, the answers it requires, and the model rule it names), the rules it cannot probe with the reason, and the harness contract a server must meet to be judged (base URL, trust of the gate's own OIDC issuer, claims as the principal, UUID ids). `ddd conform` runs them against a server; this tool runs nothing.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        deployable: { type: "string", description: "Only this backend deployable." },
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) => {
      const deployable = args.deployable;
      if (deployable !== undefined && typeof deployable !== "string") {
        throw new Error("'deployable' must be a string");
      }
      return conformanceProbes(reqString(args, "source"), deployable ? { deployable } : {});
    },
  },
];

/** Catalog indexed by tool name. */
export const TOOLS_BY_NAME: Record<string, ToolDef> = Object.fromEntries(
  TOOLS.map((t) => [t.name, t]),
);

/** Dispatch a tool call by name — the one entry point every transport uses. */
export async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const tool = TOOLS_BY_NAME[name];
  if (!tool) throw new Error(`unknown tool '${name}'`);
  return tool.handler(args);
}
