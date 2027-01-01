# MCP server & agent tools

Loom ships an **MCP stdio server** (`ddd-mcp`) that exposes the `.ddd` authoring loop — validate, outline, generate, patch, and the LSP navigation/refactor verbs — to any Model Context Protocol host (Claude Code, Claude Desktop, an IDE agent). It is one thin transport over a transport-neutral **agent-tool catalog**, so the exact same tools that drive the server also back the in-browser playground's agentic chat with no schema drift.

The design rationale is [D-AGENT-TOOLS](decisions/D-AGENT-TOOLS.md); this doc is the shipped reference.

## Three layers

The server is the top of a strict three-layer stack — each layer pure, side-effect-free, and browser-safe except the last:

| Layer | Home | Role |
|---|---|---|
| **Toolkit** | `src/api/` | `validate` / `generate` / `applyPatches` over an in-memory `.ddd` source, plus the LSP-backed `findSymbol` / `references` / `hover` / `rename` / `quickfix` / `unfoldMacro`. Parses on `EmptyFileSystem`, returns the `src/diagnostics/contract.ts` wire shapes. Documented separately in [api-toolkit.md](api-toolkit.md). |
| **Tool catalog** | `src/tools/` | `TOOLS: ToolDef[]` — each a `{ name, description, inputSchema (JSON Schema), handler(args) }` pairing an LLM-facing schema with a toolkit call. `callTool(name, args)` is the single dispatch entry every transport reuses. No MCP dependency, no Node-only imports → imports cleanly into a browser bundle. |
| **MCP transport** | `src/mcp/` + `packages/ddd-mcp/` | The Node-only island: registers the catalog over `@modelcontextprotocol/sdk`, connects it to stdio. Owns no tool logic, only protocol wiring. |

The boundary is the same shape as the CLI: `src/cli/` and `src/mcp/` are both Node-only entrypoints over a browser-safe core. The catalog stays importable everywhere; the MCP SDK lives only in `src/mcp/` and the publish wrapper.

## The `loom_*` tool catalog

The tools (`src/tools/catalog.ts`) come in three families. Every tool is a **pure function of its inputs** — model `source` in, report or new-source out. There is no server-side model state and no filesystem side effect: the host owns the working model and threads it through each call. The rewrite verbs (`rename`, `quickfix`, `unfold_macro`) **return edits, never apply them** — the host applies them to its buffer.

**Generative family** — the authoring/repair loop, pure functions of `source`:

| Tool | Input | What it does |
|---|---|---|
| `loom_validate` | `{ source }` | Validate a model. Returns coded, located diagnostics (each with an optional fix-hint patch) plus the outline. The repair loop's oracle. |
| `loom_outline` | `{ source }` | The model's address book — contexts, aggregates, members. The addresses here are exactly the `target`s `loom_apply_patch` takes and the diagnostics point at. |
| `loom_read_model` | `{ source }` | The RESOLVED model: each system's deployables plus, per aggregate, its `wire` (the declared `<Agg>Response` record's rows — what the backends serve; empty while no deployable exposes the context) and its `members` (`id`, every declared field, containments, derived values — the shape an author works with before exposing it), each with rendered type, optionality and provenance; plus every `requirement` with its long-form body (`description`, `rationale`, `source`, `owner`, `tags`). The semantic contract `loom_outline` (a name-only address book) omits. Empty when the source cannot lower. |
| `loom_briefs` | `{ source, deployable?, unit? }` | The briefs of the model's backend deployables: one Markdown page per unit of work (aggregate create / operation / destroy, routed handler, workflow start) for an agent implementing it in another stack — who may call it, the order of checks and each refusal's status, merge-patch update, the rules every write checks with their `errors[].code`, reference admission, when writes commit, the `If-Match`/`ETag` convention, and the contract's statuses.  Rendered from the plan facts, as `docs/briefs/` in the generated tree is ([`loom-artifacts.md`](loom-artifacts.md#briefs)).  `unit` (`Invoice.writeOff`, `workflow payInvoice`, `handler ListInvoicesByNumber`) or `deployable` narrows it. |
| `loom_list_primitives` | `{}` | The closed page-body primitive vocabulary the UI walker admits — the only names valid as component types without declaring a domain type. |
| `loom_generate` | `{ source }` | Validate, and report the deployable manifest (name / platform / port). Writes no files. |
| `loom_apply_patch` | `{ source, patches[] }` | Apply node-addressed edits atomically. Each patch is `{ op: add\|replace\|remove\|insert\|rename, target, source?, position? }` (`rename` takes the new name as `source` and rewrites every cross-reference). If any patch fails to resolve, nothing is applied. Returns `{ ok, text, applied, errors }` — `text` is the patched source, or the original when a patch failed. |
| `loom_scaffold_tests` | `{ source, against? }` | Insert a `test e2e "<TC>: <title>" against <deployable> verifies <TC>` stub after every `testCase` with no executable test, from its title and requirement — the same operation `ddd scaffold` writes. A stub's body is comments only, so the patched model is refused (`loom.test-verifies-without-expect`) until its `expect(…)` is written; an existing test is never edited. Returns `{ ok, source, stubs: [{ testCase, patch }], reason? }`; each `patch` is a `loom_apply_patch` insert. `against` defaults to the model's only backend. |
| `loom_skeleton` | `{ source, deployable? }` | Skeleton form A of one backend deployable ([`skeleton.md`](skeleton.md)): the model, the reference contract, the briefs, the model's backend `test e2e` suite, the schema as plain SQL, the traceability evidence and diagrams, and the harness contract, as `{ deployable, files: [{ path, content }] }` — the same bundle `ddd generate skeleton` writes. `deployable` is required when the system has more than one backend; a model that does not validate answers `{ files: [], error }`. |

**Navigational family** — over the LSP providers, addressed by symbol name:

| Tool | Input | What it does |
|---|---|---|
| `loom_find_symbol` | `{ source, symbol, kind? }` | Locate a symbol by dotted name. Returns its canonical address, kind, name-token range, parent. Ambiguous/unknown → `{ error, candidates }` (never a silent pick). |
| `loom_references` | `{ source, symbol }` | Every usage site (incl. the declaration and member accesses the cross-reference index can't see). Returns located ranges. |
| `loom_hover` | `{ source, symbol }` | The hover bubble (markdown) — signature / type summary, exactly as the editor shows. |
| `loom_rename` | `{ source, symbol, newName }` | The text edits to rename everywhere (declaration + every use site), **without applying them**. A rename that would leave the model invalid — a site it cannot rewrite, or a taken name — is `{ error: "refused", message }` naming each site; `loom_apply_patch` refuses a `rename` the same way. |
| `loom_quickfix` | `{ source, code, at? }` | The fix-hint edits for a diagnostic code (from `loom_validate`), **without applying them**. `at` disambiguates when several diagnostics share the code. |
| `loom_unfold_macro` | `{ source, macro, on }` | Expand a `has <macro>(...)` item on a host into its source — the refactor edits, **without applying them**. |

**Evolution family** — what a change does to the database and the wire:

| Tool | Input | What it does |
|---|---|---|
| `loom_snapshot` | `{ source }` | Capture the provenance rule snapshots `ddd snapshot` writes. Returns the files; writes nothing. |
| `loom_diff` | `{ source, baseline?, migrations? }` | The schema migrations and the wire-contract delta from `baseline` (the previous `.ddd`) to `source`, with `breaking` set on any breaking wire change or destructive migration. Each change carries a `class` (`compatible` / `breaking-for-clients` / `breaking-for-data`) and the report splits `breaking` into `breakingForClients` and `breakingForData`, exactly as `ddd diff` reports it (one core, `diffModels`). `migrations` — the `{ name, content }` files of the committed `migrations/` directory — makes the chain's head the schema baseline, so the migrations reported are exactly what `ddd migrate add` would record; the chain holds no wire contract, so without `baseline` the report says `wireCompared: false` and `breakingForClients` (and `breaking`, unless a migration is destructive) is `null`: unknown, not compatible. A `source` the IR validator refuses fails the call with its diagnostics, as `ddd diff` does, since the migrations derived from it would not apply. A `baseline` that does not load (`loom.diff-baseline-invalid`) or a chain that does not read (`loom.migration-chain-invalid`) fails the call with `ok: false`; neither is ever read as "no baseline". |
| `loom_migration_status` | `{ source, migrations? }` | `ddd migrate status` as data: per owning module, the chain's head, `unrecordedSteps`, and `destructive` (recording them needs the acknowledgement); `unrecorded` / `destructive` roll them up. `migrations` is the `{ name, content }` files of the committed `migrations/` directory — omit it when the model has none, and every module reads as its unrecorded `Initial`. Same core as the CLI (`migrationStatus`, `src/system/migration-diff.ts`). A chain that does not read fails the call (`loom.migration-chain-invalid`). |
| `loom_migration_record` | `{ source, migrations?, name, allowDestructive?, now? }` | `ddd migrate add <name> [--allow-destructive]` as data: returns the new chain files (`{ name, path, content }`, `path` = `migrations/<name>`) for the host to write — byte-for-byte the entries the CLI writes for the same model, chain and clock (`now`, `YYYYMMDDHHMMSS` UTC; default now). A destructive change is refused (`ok: false`, `needsAcknowledgement: true`, the gate's own `loom.migration-destructive` / `loom.migration-shape-change` diagnostic) until `allowDestructive: true` acknowledges it; the entry then carries `allowDestructive`. A name that is not kebab-case or that the module already used fails with `loom.migration-name-invalid`. Nothing changed since the head ⇒ `files: []`, still `ok`. |
| `loom_render_file` | `{ source, path, migrations? }` | One output path, rendered exactly as `ddd generate system -o <out>` lays it out, without writing anything (`ddd render`). `role` is `generated`, `hatch-stub` (the fresh stub of an extern implementation file, with its `owner`), or `absent`. Diff a hatch stub against the user's file to carry a renamed or re-signed hook into it. |
| `loom_hatches` | `{ source, existing? }` | Every extern implementation (hatch) file the model calls for: `path`, `owner`, `kind`, the expected `signatures` as `.ddd` text, and the fresh `stub`. With `existing` (output-relative paths on disk) each carries `present` / `pending`; `ddd generate system` refuses while one is pending. Never reads the user's file. |

**Conformance family** — what a server built for the model, in any stack, is judged on:

| Tool | Input | What it does |
|---|---|---|
| `loom_conformance_probes` | `{ source, deployable? }` | Per backend deployable, every probe the conformance gate runs — its principals, requests, required answers and the model rule it names — the rules it cannot probe with the reason, and the [harness contract](harness-contract.md) the server must meet. Runs nothing: `ddd conform` runs the probes against a server ([conformance.md](conformance.md#the-conformance-gate)). |

Applying a recorded migration to a database is not a catalog tool: it has a side effect, so it belongs to a host. The playground's chat adds `loom_migration_apply` (see [playground.md](playground.md)); outside it, `ddd generate system` renders the chain and the generated backend applies it on boot.

**Host tool: running the tests**

| Tool | Input | What it does |
|---|---|---|
| `loom_run_tests` | `{ source, claims?, implementations? }` | Run the model's `test` blocks and its `test e2e` against the node backend as `ddd test` does ([`tools.md`](tools.md#test)): the generated node code in a process of its own, on an in-process Postgres. Returns `{ ok, summary, results, verification?, error?, diagnostics }`. Each result is `pass`, `fail` with `error`, or `skip` with the `reason` it did not run; `results` is what `ddd verify --results` reads, and `verification` is the verdict per requirement. `claims` are the development user's; `implementations` are your extern files, `{ path, content }` at the paths `loom_hatches` lists. |

It is not in the catalog, because it starts a process and installs npm packages
into the user's cache on first use.  The MCP server adds it with
`withHostTools`; a host without a `TestRunner` (`src/api/run-tests.ts`) does not
offer it.

A symbol address uses the same dotted space as `loom_outline` and the diagnostic `node` fields — short form `Order.customerId` when unambiguous, fully qualified `Sales.Order.customerId` otherwise. An address with its keyword (`context Sales`), as the outline and every `candidates` list write it, is accepted too.

## Running the stdio server

The bin is **`ddd-mcp`** (`packages/ddd-mcp/package.json`). Its shim (`bin.js`) launches the compiled entrypoint `out/mcp/main.js`, built from `src/mcp/` by `tsc -b`. So a local checkout runs it after a build:

```bash
npm run build          # tsc -b → out/mcp/main.js
node packages/ddd-mcp/bin.js
# or, once the package is on a registry / installed: npx ddd-mcp
```

The process speaks MCP over stdio and stays alive until the host closes it. Diagnostics go to **stderr** — stdout carries only protocol frames.

### Wiring into an MCP client

The server registers two handlers (`src/mcp/server.ts`): `tools/list` surfaces every catalog entry and the host tool (`name` + `description` + `inputSchema`), and `tools/call` dispatches to its handler. The result is returned as a single JSON text block (the MCP convention for structured output the host re-parses); a handler throw or unknown tool comes back as an MCP tool error (`isError: true`) the host can feed back to the model, not a protocol-level failure.

A host that spawns the server as a subprocess (e.g. Claude Code's `mcpServers` config) points at the bin:

```json
{
  "mcpServers": {
    "loom": { "command": "node", "args": ["packages/ddd-mcp/bin.js"] }
  }
}
```

(Use `"command": "npx", "args": ["ddd-mcp"]` once the package is installed/published rather than run from a checkout.)

A raw `tools/call` frame to validate a model:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "loom_validate",
    "arguments": { "source": "system Shop { subdomain Sales { context Orders { aggregate Order has crud { total: int } } } }" }
  }
}
```

The response `content[0].text` is the JSON `ValidateReport` (`ok`, `summary`, `diagnostics`, `outline`) — `"ok": true` for this model.

The advertised server identity is `{ name: "ddd-mcp", version: "0.0.0-experimental" }` — the package is currently `private` and experimental (`loom: { kind: "mcp-server" }`), so the `npx ddd-mcp` form depends on a published or locally-linked build.

## Browser-safety / the Node-only boundary

Everything below `src/mcp/` is browser-safe: `src/tools/` imports only `src/api/` and contract types — no MCP SDK, no `node:` modules. The MCP SDK (`@modelcontextprotocol/sdk`) and the `StdioServerTransport` live exclusively in `src/mcp/` and `packages/ddd-mcp/`. This is the same island discipline the CLI follows, and it's what lets the catalog ship into a browser bundle unchanged.

`createServer()` (`src/mcp/server.ts`) builds the registered server **without a transport attached** — `main.ts` connects it to stdio, while tests connect the same server to an `InMemoryTransport`. So the protocol wiring is exercised end-to-end without spawning a process.

## Same catalog, in-browser

Because the catalog has no transport baggage, an in-process host dispatches the LLM's `tool_use` calls **directly** to `callTool` — no subprocess, no stdio. `src/tools/agent-loop.ts` is the reference in-process driver: `runAgent({ complete, messages, ... })` asks an injected LLM (`Complete`), runs each requested tool through `dispatchToolUses` → `callTool`, feeds the JSON results back as `tool_result` blocks, and repeats until the model stops or a step cap is hit. The LLM call is the only injection point, so the loop is provider-neutral and unit-testable with a scripted fake; `toolSpecs()` exposes the catalog in the Anthropic-shaped `{ name, description, input_schema }` form a tool-use request expects.

This loop is the in-browser playground chat's intended driver (the playground reuses the catalog rather than a second copy of the schemas). An **external MCP host runs its own loop**, so `agent-loop.ts` is not used by the MCP server — the server is just the `tools/list` + `tools/call` surface, and the host orchestrates.

## Further reading

- [api-toolkit.md](api-toolkit.md) — the `src/api/` toolkit the catalog sits on (validate / generate / applyPatches + the navigation verbs and their wire shapes).
- [decisions.md → D-AGENT-TOOLS](decisions/D-AGENT-TOOLS.md) and D-API-TOOLKIT — why one catalog over one toolkit.
- [`docs/old/proposals/agent-tools-and-mcp.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/agent-tools-and-mcp.md) — the originating proposal (aspirational; this doc is the shipped subset).
