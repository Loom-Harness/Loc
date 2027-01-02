# Loom — Tools & Workflow

This document covers the CLI, the `.loomignore` escape hatch, watch
mode, the dev/test loop with Docker, the Playwright UI suite, the
cross-platform OpenAPI parity check, and how migrations interact with
the native database tooling (Drizzle Kit and EF Core migrations).

- For language syntax see [`language.md`](language.md).
- For per-platform feature reference (what each backend emits, file
  by file) see [`generators.md`](generators.md).
- For architecture (AST → IR → templates) see
  [`technical.md`](technical.md).
- For licensing see [the LICENSE file](../LICENSE) and the
  [license FAQ](license-faq.md) — the toolchain is proprietary; the
  code it generates is yours under MIT.

---

## CLI

The `ddd` binary lives at `bin/cli.js` and exposes these sub-commands.

**Spell it `node bin/cli.js …` (or `npx ddd …` inside the clone — outside it,
`npx ddd` fetches an unrelated npm package named `ddd`).**  A clone's `npm install`
does NOT put a `ddd` on your PATH — `which ddd` exits 1 — so the bare `ddd`
below is shorthand for one of those two.  (`alias ddd='node "$PWD/bin/cli.js"'`
makes the shorthand real for a shell session.)

```bash
ddd new <name> [--platform …] [--template …]      # scaffold a starter project
ddd parse <file.ddd>                              # parse + validate (AST + IR), multi-file aware
ddd generate system <file.ddd> -o <outdir>        # emit every deployable + docker-compose.yml
ddd generate skeleton <file.ddd> -o <outdir> [--deployable <d>] [--form a|c]  # skeleton of one backend deployable: model, contract, briefs, backend tests, schema, evidence, harness contract; form A (default) holds no generated code, form C adds a typed node shell (skeleton.md)
ddd scaffold <file.ddd> -o <outdir> [--against <d>] # write the missing extern implementation (hatch) files and a test stub per test case with no test; never touches an existing file or test
ddd render <file.ddd> <path>                      # print one output path as generate renders it (a generated file or a hatch stub); writes nothing
ddd render <file.ddd> --hatches [-o <outdir>] [--json]  # every hatch file with its expected signatures (present / pending with -o)
ddd migrate add <name> <file.ddd>                 # record schema changes in migrations/ (see Migrations workflow)
ddd migrate status <file.ddd> [--json]            # each module's recorded head and its unrecorded changes
ddd migrate remove <file.ddd>                     # delete the newest recorded migration
ddd migrate rebase <file.ddd> [--allow-destructive]  # after a merge leaves two heads, re-record one on top of the other
ddd diff <file.ddd> [--baseline <old.ddd> | --git <ref>] [--json]  # classify changes as compatible / breaking-for-clients / breaking-for-data; exit 1 on breaking
ddd test <file.ddd> [--json]                      # run the model's own tests in one process, no Docker (see `test` below)
ddd verify <file.ddd> --results <results.json>    # join test results onto the requirements graph
ddd verify <file.ddd> --from-vitest <report.json> # …the same, straight from `vitest run --reporter=json`
ddd verify <file.ddd> --from-vitest unit.json --from-vitest e2e.json --from-playwright ui.json --from-conform gate.json  # every flag repeatable — one per runner report
ddd conform <file.ddd> --config <harness.json> [--suite <dir>] [--json <out>] [--expect-fail <file>]  # the conformance gate: judge a server in any stack against the model (conformance.md)
ddd snapshot <file.ddd> [-o <dir>]                # capture provenance rule snapshots into provenance/ beside the .ddd
ddd emit-frontend-contract <file.ddd> [--system <name>]  # the Frontend Contract (resolved UI + exposed wire surface) as JSON on stdout
ddd patch <file.ddd> --patches <patches.json>     # apply node-addressed model patches
ddd trace <logfile>                               # translate a runtime stack-trace back to .ddd source
ddd unfold <file.ddd> [--macro <name>] [--on <name>]  # print what the macros stand for, as .ddd text; writes nothing
ddd breakpoints <file.ddd> --line <n>             # resolve a .ddd source line to the generated file:line(s), or file:line:col when the construct maps to a fine expression region — the reverse of `trace`
```

`generate system` also accepts `--verify-ir`: it runs the IR verifier
(`src/ir/verify/verify-ir.ts` — the compiler checking its own lowering/enrichment
output, e.g. an `enum-value` ref that lost its `enumName`) before phase ⑦ and exits
non-zero, listing each violation, if any invariant is broken. A violation is a
compiler bug, never a model error; off by default. The same check is
`GenerateSystemOptions.verifyIr` for in-process callers (throws). Its semantic
twin, the post-lowering well-formedness verifier (`src/ir/verify/verify-lowered.ts`,
see `docs/technical.md`), always runs and refuses an ill-formed lowering as
`loom.ir-ill-formed`.

`generate system` additionally accepts `--sourcemap`, which also emits
`debug/sourcemap.json` (construct- and statement-granular `.ddd` ↔ generated-line
origins). `ddd trace <logfile>` reads that file to rewrite a backend stack-trace so
each frame points at the `.ddd` line it was generated from — the debugging companion
to the source map. For Node/V8 frames (the only dialect whose frames carry a column),
the column selects the expression-level `targetCol` region containing it and the
annotation prints the exact `.ddd` `path:line:col` of that sub-expression; every other
format (and any column matching no region) keeps the line-granular `path:line`.
The Source Map v3 `.ts.map` sidecars it also writes name their `.ddd` by absolute
path and do not inline its text; pass `--inline-sources` alongside `--sourcemap`
to embed a copy in each sidecar (only worth it when the maps will be read where
the `.ddd` files are not — on the ERP example it takes the sidecars from 95 KB to
763 KB). See [`loom-artifacts.md`](loom-artifacts.md) and
[`debugging.md`](debugging.md).

`ddd breakpoints <file.ddd> --line <n>` is the reverse lookup: given a
`.ddd` source line, it prints every generated `file:line` that line produced
(narrowest construct first — a line can host nested constructs, e.g. an
aggregate declaration and a narrower operation inside it), sourced from the
same `debug/sourcemap.json` (`--map`/`-o, --out` follow the identical
discovery rule as `trace`). When the matched construct is a fine expression
region carrying a `targetCol` (the same TS/Hono marks `trace`'s column-aware
path already consumes), it resolves to `file:line:col` instead — the
column-precise armable site a real DAP `setBreakpoints` (V8
`setBreakpointByUrl` takes url+line+column) needs; every coarser
statement/structural region keeps the line-granular `file:line`. Two
distinct fine regions on the same generated line at different columns both
print as separate targets. A line with no mapping prints an informative
message and still exits 0 — a future editor/DAP integration's primitive for
translating "set a breakpoint on this `.ddd` line" into the real
backend-native breakpoint(s) to arm. See
[`docs/old/plans/dap-node-debug.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/dap-node-debug.md).

### `unfold` — what a macro stands for

`ddd unfold <file.ddd>` prints the file with every macro written out. `--macro <name>` and
`--on <name>` (an aggregate, context, api, ui or page) pick calls, and then only the
declaration they write into is printed:

```bash
$ ddd unfold shop.ddd --macro crud --on Item
aggregate Item has softDelete {
  title: string

  operation update(title: string) {
    patch(title)
  }

  create(title: string) {
    title := title
  }

  destroy {}
}
```

It is the editor's "Unfold macro", repeated until nothing of the chosen macros is left. The
file is read and never written. A call that no text can replace (`routes(of: …)`) stays, and
stderr says why. A file with a syntax or naming error is refused. In the agent-tool catalog
the same expansion is `loom_unfold_macro`, which answers the edits of one level.

### `patch` — apply node-addressed model patches

`ddd patch <file.ddd> --patches <patches.json>` applies a list of
node-addressed model patches (the protocol from
[`proposals/ai-authoring-loop.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/proposals/ai-authoring-loop.md) §4 —
the same patch shape that `parse --json` / `generate --json`
diagnostics carry in their `fixHint`). `--patches -` reads the JSON
from stdin; the file may be a bare array or `{ "patches": [...] }`.

By default the **patched source is printed to stdout** so the command
composes (`ddd patch m.ddd --patches p.json > m2.ddd`); `--json` emits
the structured `PatchResult` instead. Exits non-zero if any patch fails
to apply.

A `rename` is refused when it would leave a model invalid: the file with
what it imports, or any project that imports the file. Importers are
looked for under the repository that holds the file (the nearest `.git`
directory; without one, the working directory, else the file's own
directory). An importer outside that is not seen.

### `new` — scaffold a starter project

`ddd new <name>` is the on-ramp: it writes a small, **already-valid**
starter into `./<name>/` (or `--out <dir>`) so a newcomer goes from
nothing to an editable model without hand-assembling `system` /
`deployable` / `resource` wiring.

```bash
ddd new acme                                   # hono backend + React (shadcn), crud template
ddd new acme --platform dotnet --design mui    # .NET backend + React (mui)
ddd new acme --platform elixir                 # Phoenix LiveView fullstack (coreComponents)
ddd new acme --platform elixir --design mui    # Phoenix backend + a React (mui) frontend
ddd new acme --platform java                   # Spring Boot backend + React (shadcn)
ddd new acme --platform python                 # FastAPI backend + React (shadcn)
```

| Flag | Default | Meaning |
| --- | --- | --- |
| `--platform <node\|dotnet\|elixir\|java\|python>` | `node` | Backend platform (ports: node 3000, dotnet 8080, elixir 4000, java 8081, python 8000). Prints a hint listing the alternatives when defaulted. |
| `--template <blank\|crud\|tenant>` | `crud` | `blank` = one aggregate; `crud` = two aggregates with a `criterion` + `retrieval` list read; `tenant` = sign-in, tenant-scoped data and one permission (dev Keycloak, a registry, gates on every write and read), for `--platform node` with `--design shadcn`. |
| `--design <pack>` | `shadcn` (`coreComponents` for elixir) | Frontend design pack — **every** built-in family (the list is derived from the pack registry, `src/util/builtin-formats.ts`, so `ddd new --help` and `designs/` cannot disagree): React `mantine`/`shadcn`/`mui`/`chakra`, Vue `vuetify`/`shadcnVue`, Svelte `shadcnSvelte`/`flowbite`, Angular `angularMaterial`/`primeng`/`spartanNg`, Phoenix LiveView `coreComponents`/`daisyui`. The pack's FORMAT picks the frontend: a React, Vue, Svelte or Angular pack scaffolds a `platform: web` deployable whose ui states the matching `framework:`, and a HEEx pack makes Phoenix a single LiveView fullstack (so it requires `--platform elixir`). |
| `-o, --out <dir>` | `./<name>` | Output directory. |
| `--force` | off | Scaffold into an existing, non-empty directory. |

It writes exactly four files — `main.ddd`, `README.md` (the run steps),
a commented `.loomignore`, and `LICENSE` (the MIT grant over generated
output; see [`license-faq.md`](license-faq.md)) — and **validates the
rendered model in-memory before writing anything**, so a starter is never
emitted in a broken state.  `ddd generate` writes none of these: it emits
build output into a tree whose identity files are yours (M-FT.13, finding
G9). It does not emit the project tree; the README walks you
through `ddd generate system main.ddd -o .` and `docker compose up`.

`generate system` works on a source that declares a `system { … }` with at
least one deployable and produces a multi-project tree:

```
<outdir>/
    <deployable-1>/        # full per-deployable project
    <deployable-2>/
    docker-compose.yml     # at the system root
```

### Multi-file projects

`generate system` accepts an entry file (conventionally `main.ddd`)
that may declare per-file `import "./path"` statements at the top.
The CLI walks the import graph transitively, registers every
reachable document with the Langium workspace, and produces a single
project from the merged model.  See
[`import` / multi-file source](language-reference/01-lexical-structure.md#import--multi-file-source)
for the language surface; the original design rationale is preserved
at [`plans/multi-file-source.md`](https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/old/plans/multi-file-source.md).

A source with contexts but no deployable generates nothing: the run fails
with a hint showing the `system` to add — platform and database are the
author's choice, so there is no implicit default deployable:

```ddd
// The lines the hint adds:
system SalesSystem {
  storage db { type: postgres }
  resource salesState { for: Sales, kind: state, use: db }
  deployable sales { platform: node, contexts: [Sales], resources: [salesState], serves: none
}
}

// The existing source, unchanged:
context Sales has handlers {
  aggregate Order is optimisticallyConcurrent {
    total: int
  }
}
```

A root-level `context` is re-parented into the system, so these lines go
beside the existing source unchanged.

Each deployable's folder name is a lowercase slug derived from the
deployable's name (e.g. `orderService` → `order-service`); inside the
project the .NET namespace and `.csproj` keep the capitalised form.

### Common options

| Flag | Applies to | Effect |
| --- | --- | --- |
| `-o, --out <dir>` | `generate system`, `scaffold`, `snapshot`, `new`, `trace`, `breakpoints`, `i18n extract` | Output directory.  Created if missing.  Required on `generate system` (unless `--json`) and `scaffold`; `snapshot` defaults to the `.ddd` file's directory.  `verify` takes `--out <dir>` (long form only; defaults to `verification/` beside the `.ddd`). |
| `-w, --watch` | `generate system` | Re-run the generator whenever an input of the run changes (see [Watch mode](#watch-mode) below). |
| `--dry-run` | `generate system`, `scaffold`, `snapshot` | List every path that would be written (plus any paths skipped via `.loomignore`).  Writes nothing. |
| `--merge`, `--check` | `generate system` | Regenerate through git — commit the rendered output as a generated commit and merge it, or exit 1 when the branch is not up to date with the model — see [Regenerating through git](#regenerating-through-git---merge-and---check). |
| `--prune` | `generate system` | Delete the files under the generated folders that the run did not produce — see [Regeneration](#regeneration-what-generate-reads-writes-and-leaves). |
| `--json` | `parse`, `generate system`, `patch`, `diff`, `migrate status`, `verify` | Print the structured result (diagnostics + outline, deployable manifest, patch result, report, verification) as JSON instead of the human summary.  On `generate system` it writes no files. |
| `--k8s` | `generate system` | Also emit a Helm chart (`helm/`) and raw manifests (`k8s/`) beside `docker-compose.yml` — see [`kubernetes.md`](kubernetes.md). |
| `--sourcemap`, `--inline-sources` | `generate system` | Emit `debug/sourcemap.json` mapping generated code back to `.ddd` spans; `--inline-sources` also inlines each `.ddd`'s text into every v3 sidecar — see [`debugging.md`](debugging.md). |
| `--locales <dir>` | `generate system` | Translator tree root to read locale catalogs from (default `<.ddd dir>/locales`); each locale found is emitted into every frontend with a translation runtime — see [i18n](#i18n-translator-workflow-ddd-i18n). |
| `--verify-ir` | `generate system` | Run the IR verifier (a compiler self-check of the lowering/enrichment output) before validation and exit non-zero on a violation. |
| `--trace` | `generate system` | Emit trace-level domain instrumentation (`value_computed`, `precondition_evaluated`, …) into the generated project.  Off by default — see [`observability.md`](observability.md). |
| `--allow-destructive` | `migrate add` | Permit destructive steps (column/table drops, narrowing type changes, reshapes) in the recorded migration. A column that becomes NOT NULL with no value for the stored rows needs a backfill either way.  Off by default a destructive delta aborts with a `loom.migration-destructive` error — see [`migrations.md`](migrations.md) § Destructive changes. |
| `--all-warnings` | `parse`, `generate system` | Print every IR-level warning in full.  By default a warning code that fires more than three times (a per-field `exposed` warning, typically) prints its first occurrence plus one line naming the rest — `… and 3 more loom.field-exposed warning(s): Desk/Agent.note, Desk/Queue.note, Desk/Tag.note`.  The `N warning(s)` count and `--json` output always carry every diagnostic. |

`ddd parse` exits non-zero if the source has errors.  `ddd generate`
runs validation first and refuses to emit if there are any errors.

**`parse` now runs the same validation `generate` does.**  It walks the
import graph (so a multi-file entry resolves its siblings rather than
reporting them as unresolved references) and runs BOTH validation
tiers: syntax + AST-level (phases ①–④) *and* **IR-level** (phases ⑤–⑦)
— queryability of a `retrieval` / `view` `where`, cross-aggregate
reference rules, persistence-binding, wire-shape and migration checks.
A source that `parse`s clean is one `generate` will accept; the only
thing `parse` skips is the emission itself.  The human output, `--json`
and the editor report the same diagnostics: the IR-level checks run beside
an AST-level error, and only a syntax error holds them back.  An internal failure in those
phases (a lowering throw) is reported as a `loom.ir-internal` error and
exits non-zero, as it would abort `generate`.

This was not always true, and the old behaviour is worth knowing if you
have scripts built on it: `parse` used to run phase ④ only — it
*computed* the IR diagnostics and then discarded everything except the
advisory `loom.index-suggestion` lint before printing `OK`.  A model
`generate system` rejected with six errors parsed clean, which made
`parse` useless as a pre-flight and actively misleading as a scan
(`experience_gathered.md` §62).  Index suggestions remain advisory and
never fail the parse.

**Advisory diagnostics — the `Suggestions (N):` channel.**  A few phase-⑦
codes are advice rather than a verdict: the model is legal and the author
decides.  The set lives in `src/diagnostics/advisory.ts`:

| Code | Advises on |
|---|---|
| `loom.index-suggestion` | a query-filtered column with no covering leading-column index |
| `loom.crud-hard-delete` | a `softDeletable` aggregate whose `crud` destroy is a hard `DELETE` |
| `loom.aggregate-not-constructible` | an aggregate no code path can construct |
| `loom.called-operation-gate-not-in-can` | an operation with a `can` query that calls another whose `requires` is judged at the call, or reads an argument: `can` does not answer it |
| `loom.called-operation-gate-refuses` | a listener or a service-principal block runs an operation that may call one whose `requires` never admits it |
| `loom.loop-gate-not-implied` | a loop over a list read calling a `when`-gated operation, or sending the command that runs one, whose gate the read's predicate does not carry |

`parse` lists these under `Suggestions (N):` with their `file:line:col`
locator, and so does the editor.  Every other command that validates
(`generate system`, `test`, `migrate`, `verify`, `snapshot`, …) prints their
number on one line, ``3 suggestions; `ddd parse` lists them.``  All leave them
out of the `N error(s), N warning(s).` footer.  They never change an exit code.  In
`--json` output an advisory diagnostic keeps `severity: "warning"` (so LSP
clients and the playground still surface it) but carries `advisory: true` and
is counted in `summary.suggestions`, never `summary.warnings` — the same
numbers the human footer prints.  `loom.update-gate-suggestion` is not
advisory: an operation that can rewrite a gated field is a security finding,
and it counts as a warning.

For the last mile a `tsc` / compiler run on the emitted target is still
the stronger gate — it catches emitter bugs no model-level check can.
See the pipeline phases in [`technical.md`](technical.md).

### `test`

`ddd test` runs the model's tests while you write it: every `test` block, and
every `test e2e` against the node backend.  They run as the generated node
code, in one process, on an in-process Postgres (PGlite).  It needs no Docker
and writes nothing into the project.  A context-level `test` runs on that database
too, with the migrations applied, and each is rolled back.

```ddd
test "raising adds" verifies TC-2 {
  let order = Order.create(total: 1)
  order.raise(2)
  expect(order.total).toBe(4)
}
```

```text
$ ddd test shop.ddd
✓ Order › a negative total is refused
✗ Order › raising adds
    AssertionError: expected 3 to be 4 // Object.is equality
✓ Shop e2e › an order reads back against api
○ Shop e2e › place an order through the UI
    a ui test drives the generated frontend in a browser
2 passed, 1 failed, 1 did not run (1.7 s).
```

A test that cannot run this way is listed with the reason, never as passed:

- a ui test, which needs a browser;
- a test against a backend that is not node;
- a `test e2e` of a model with several node deployables, with state in several
  databases, on `persistence: mikroorm`, or with a resource outside the process
  (object store, mailer, queue, remote api, redis cache). Its `test` blocks still run,
  but a context-level one stores rows, so it needs one database and the default
  persistence too;
- any test of a model with an extern implementation it cannot find. `-o <dir>`
  names the generated tree that holds yours.

What the run does differently from a deployed app: tokens come from an
identity provider inside the run (`--claims '{"role":"agent"}'` sets the claims of
the caller a test without `as` runs as), brokers are in memory, and the database starts from the model as it is, so a change whose
migration is not recorded yet is testable.  Listeners run after the reply, as
when deployed: a test that reads what one writes needs a `settle` first.

`--json` prints the report, which `ddd verify --results` reads.  `--timeout
<seconds>` bounds the tests (default 60).  The exit code is 1 when a test fails
or none ran, and 2 when the model does not validate.

The first run for a set of dependencies installs the generated backend's npm
packages into `~/.cache/loom/fast-tests` (`LOOM_CACHE_DIR` moves it), without
running install scripts.  Later runs need no network.

### `verify` and `snapshot`

`ddd verify` joins one or more test-results reports onto the requirements graph
built from `requirement` / `solution` / `testCase` declarations, writes
`verification/verification.json` + `verification/verification.md` under `--out`, and
sets a non-zero exit code if any requirement is `FAILING`, if a declared
test produced **no result at all** (unless `--allow-missing` — "we have
no result" is not "it passed"), if `--require-all` is set and any
requirement remains unverified, or if `--min <pct>` is set and the
verified percentage is below it.  `--json` also prints the verification
JSON to stdout.  A report is Loom's own `{ version, results: [...] }`
(`--results`), a vitest / jest `--reporter=json` report (`--from-vitest`)
or a Playwright `--reporter=json` report (`--from-playwright`) — the two
adapters apply the `(suite, name)` join convention for you.  Every flag is
repeatable and they mix: a generated tree's unit and e2e tiers each write
their own report, and all of them are merged into one verdict.  See [`verify.md`](verify.md)
for the full contract and [`traceability.md`](traceability.md) for the
artefact format.

`ddd snapshot` captures one immutable `<ts>-<guid>.json` per system under
`provenance/` beside the `.ddd` (or `<out>/provenance/` with `-o`), recording the current provenance
rules for every `provenanced` field.  Run it as an explicit prebuild
step whenever your provenance rules change; the generated runtime
loads the latest snapshot at startup so live writes preserve full
history.  See [`language.md`](language.md) for the `provenanced`
keyword.

### Writing a model in Markdown: `scripts/md2ddd.mjs`

`md2ddd` converts a model written as Markdown (`*.loom.md`) into `.ddd`, which every `ddd` command then reads. It is a preprocessor, not a second syntax of the compiler: the Markdown is the source you edit, and the `.ddd` is a build output.

```sh
node scripts/md2ddd.mjs shop.loom.md            # writes shop.ddd beside it, and every imported .loom.md
node scripts/md2ddd.mjs shop.loom.md -o build   # writes under build/, keeping the folder layout
node scripts/md2ddd.mjs shop.loom.md --stdout   # prints the entry's .ddd, writes nothing
node bin/cli.js parse shop.ddd
```

What is Loom in the Markdown; everything else is documentation:

| Markdown | Becomes |
| --- | --- |
| A fenced code block tagged `loom` | Its content, verbatim. A block tagged `ddd` is prose, so docs keep that tag for snippets. |
| A heading that starts with a code span opening with a block keyword: ``#### `aggregate Order has crud` `` | `aggregate Order has crud {`, closed by the next heading of the same or a higher level. Text after the span is prose, except on `requirement`, `solution` and `testCase`, where it is the `title`. |
| Inside such a block, a list item that starts with a code span: ``- `quantity: int` — never negative`` | `quantity: int` |
| Inside such a block, a table with a `Field` (or `Name`) column | The code spans of its `Access`, `Field`, `Type`, `Modifiers` and `Default` columns as `access field: Type modifiers = default`, in the order the columns stand in, so `Access` (`protected`, `internal`, …) goes first; other columns are prose. |
| Front matter `system: Shop` and `imports:` (a list of paths) | `import "…"` lines, then `system Shop { }`. An import of a `.md` file is converted too and respelled to its `.ddd`. |

Every Loom token keeps the line and column it has in the Markdown, so a diagnostic at `shop.ddd:43:17` points at `shop.loom.md:43:17`. A heading that starts with a code span but names no block keyword is reported as a warning, not dropped silently. Constructs without a `{ … }` body (`criterion`, `function`, a union `payload`) go in a block tagged `loom`.

Tools that write source (`ddd scaffold`, `ddd patch`, the `unfold` code action) edit the generated `.ddd`, and the next conversion overwrites it: make those changes in the Markdown. `md2ddd` refuses to overwrite a `.ddd` it did not write. The fixtures under `test/fixtures/md2ddd/` are worked examples.

### Moving storage layout onto the binding: `scripts/codemod-binding-layout.mjs`

`shape:` and `inheritanceUsing:` are written per aggregate on the context's `resource` binding, never on the aggregate header (`shape: { Cart: document }`, `inheritanceUsing: { Party: ownTable }`; [language reference, chapter 14](language-reference/14-apis-storage-resources-channels.md#per-aggregate-layout-shape-and-inheritanceusing)). A model written with the old spelling gets `loom.removed-aggregate-layout-header` (or `loom.removed-binding-shape-scalar` for a bare `shape: document` on a binding). The codemod rewrites it:

```bash
node scripts/codemod-binding-layout.mjs --dry-run models/        # list the files it would change
node scripts/codemod-binding-layout.mjs models/ examples/ docs/  # rewrite in place
```

It handles `.ddd`, `.ddd.txt`, the string and template literals of `.ts` / `.js` / `.mjs` files, and the fenced blocks of `.md` files. Each header clause is removed and added to the `kind: state` binding of the aggregate's context. Give it the whole project (every `.ddd` file at once): a clause whose binding is in another of the given files is added to that file's binding. A file with no binding for the context anywhere gets a `storage` and a `resource`, unless it imports other files: its binding may sit in a file that was not given, so the clause stays and the codemod names the context. A clause on an aggregate that sits in no context stays too, and the exit code is 2 whenever a clause was left. The generated output of a rewritten model is byte-identical.

### `extern` before the gates: `scripts/codemod-extern-first.mjs`

A handler writes `extern` right after its signature and the gates after it
(`commandHandler H(cmd: C): R extern requires g;`). `node
scripts/codemod-extern-first.mjs [--dry-run] <file>…` moves an `extern` written
after the gates, in `.ddd` files, fenced blocks and template literals.

### Routes that send a record: `scripts/codemod-send-routes.mjs`

A route sends a request record, and a handler takes that record as its one
parameter. `node scripts/codemod-send-routes.mjs [--dry-run] <file>…` rewrites
`route … -> Ctx.Handler` to `send Ctx.<Record>` and gives every handler with
loose parameters (or none) a record named after it, with those parameters as its
fields. It reads `.ddd` files, fenced blocks and template literals, lists what it
cannot settle, and exits 2 when anything is left.

### Paging hand-written tables: `scripts/codemod-paged-table.mjs`

A `Table` over a paged read with no pager is an error (`loom.table-paged-read`). The codemod applies the diagnostic's own quick fix until none is left:

```bash
npm run build
node scripts/codemod-paged-table.mjs --dry-run models/*.ddd   # list the files it would change
node scripts/codemod-paged-table.mjs models/*.ddd
```

It handles `.ddd`, `.ddd.txt`, the template literals of `.ts` / `.mjs` files that hold no `${…}`, and the fenced blocks of `.md` files. A table with `filter:` has no paged form and is reported, with exit code 2.

### Writing the records of hosted contexts: `scripts/codemod-hosted-records.mjs`

A context a deployable hosts declares a response record for every aggregate and part, or it is an error (`loom.hosted-context-without-records`). The codemod adds `has handlers` to such a context, or the records themselves:

```bash
npm run build
node scripts/codemod-hosted-records.mjs models/*.ddd             # has handlers
node scripts/codemod-hosted-records.mjs --records models/*.ddd   # the records by hand; generated output stays the same
```

A context that already uses a name `has handlers` would take gets the records in both modes. It handles the same files as the paging codemod above, one file at a time: in a project whose deployable sits in another file, use the editor's quick fix on the context.

---

## `.loomignore`

The contract is intentionally simple: **every file the model produces is
overwritten on every run**.  When a user wants generation to leave a file
alone, they pin it in a `.loomignore` at the output-directory root.

The file uses gitignore syntax (parsed by the `ignore` npm package), so
the rules will feel familiar:

```gitignore
# Pin our hand-tuned hosting entry
Program.cs
/host/index.ts     # only the node entry (anchored)

# Ignore an entire generated folder of legacy aggregates
Domain/Legacy/

# Re-include something previously excluded
!Domain/Legacy/keep-this.cs
```

Patterns match against forward-slash-normalised paths relative to the
output directory.  Anchor with a leading `/` to match only the root;
otherwise `host/index.ts` matches that path at any depth.

### Why no "seed" or "first-run" magic?

Two reasons:

1. **No surprises across regens.**  If `package.json` is generated, it
   is always generated; if it is pinned, it is always pinned.  No
   "the first time it was written, the second time it wasn't" mode.
2. **Git already handles merging.**  When a user introduces a
   customisation they want to keep, they pin the file and commit.
   When they want Loom to take over again, they remove the pin and
   resolve any merge conflict normally.

### What to pin and what not to

Pin when you've made a change you want to survive regeneration:

- `Program.cs` — adding middleware, custom DI registrations, telemetry.
- `host/index.ts` (TS entry) — adding Hono middleware, custom routes outside
  Loom's per-aggregate `*.routes.ts`.
- `package.json` / `*.csproj` — adding application-level dependencies
  beyond what Loom emits.
- `tsconfig.json` — adjusting compiler options.
- `drizzle.config.ts` — alternate connection-string source, custom
  migration directory.

Don't pin Loom's domain artefacts (a node context's folder, its `schema.ts`,
`<Context>/Infrastructure/Configurations/*`, controllers, repository
implementations, command/query handlers).  Those are auto-derived from
the `.ddd` source — pinning them defeats the point of the generator.

### Discovering the pin set

`ddd generate system <file> -o <out> --dry-run` prints, for every generated path,
whether it would be `write`-en or `skip`-ped via `.loomignore`:

```
  write               orders/order.ts  (4.3 KB)
  skip (.loomignore)  Program.cs  (1.0 KB)
  unchanged           Sales.csproj  (1.2 KB)
Would write 18 file(s) in ./out, unchanged: 1, skipped (.loomignore): 1
```

## Regeneration: what `generate` reads, writes and leaves

`generate system` reads the model, the `migrations/` chain and `locales/`
beside it, and the output's `.loomignore`.  It reads nothing it wrote on an
earlier run: the output holds no record of what was generated, so the result
of a run depends only on those inputs.  Git is the record of what the tree
looked like before.

- **Generated files** are written when their content changed and left alone
  when it did not, so file mtimes stay a precise reload signal for watchers.
- **Files the model does not produce** — a file a rename orphaned, or one the
  team added inside a generated folder — are **left in place**.  The run counts
  them in one line:

  ```
  Wrote 4 file(s) in ./out, unchanged: 150
  6 file(s) not produced by the model (2.5 KB), left untouched; `--prune` deletes them.
  The image build compiles 1 of these source file(s) with the rest. One that an earlier generation wrote can fail it, so delete those:
    api/test/orders.integration.test.ts
  ```

  `--prune` deletes exactly those files (and directories the deletion
  empties), naming each one; `--prune --dry-run` lists them first.  Only the
  folders the run writes into are looked at, so files at the output root (the
  team's `README.md`, `LICENSE`, the model itself when the project is generated
  into its own root) are never counted or pruned.  Dot-entries (`.env`,
  `.git`, `.venv`), a build tool's directories (`node_modules`, `bin`, `obj`,
  `_build`, `deps`, `target`, `build`, `dist`, `out`, `__pycache__`) and
  `.loomignore`d paths are skipped too, as are
  two kinds of file that are yours wherever they sit: the `*.crt` files in a
  deployable's `certs/` ([Proxy CAs](#proxy-cas-sandboxed-builds)) and package
  managers' lock files (`package-lock.json`, `mix.lock`, `uv.lock`, …).  A
  hand-written file you keep inside
  a generated folder belongs in `.loomignore`: otherwise it is counted with
  the unproduced files and `--prune` deletes it.
- **Hatch files** — the `extern` implementations, [`extern.md`](extern.md) —
  are the user's code and generation never writes one.  A hatch is present
  when its file exists and pending when it does not; nothing else records it.
  While one the model calls for is missing, `generate` **refuses**, names each
  missing file, and writes nothing:

  ```
  main.ddd: 1 escape-hatch file(s) the model calls for do not exist yet:
    api/orders/order.ts
  Run `ddd scaffold main.ddd -o out` to write them (only missing files are written), then generate again.
  ```

  `ddd scaffold <file.ddd> -o <out>` writes every missing hatch file from its
  stub (a body that throws until you fill it in) and never touches an existing
  one; `--dry-run` lists what it would write.  A hatch file whose `extern` was
  removed from the model is no longer a hatch: it is reported with the other
  files the model does not produce, and `--prune` deletes it unless
  `.loomignore` names it.
- **`ddd render`** prints any output path as this run would render it,
  without writing: a generated file, or the fresh stub of a hatch file.  Diff
  the stub against your file to carry a renamed or re-signed hook into it.
  `ddd render <file.ddd> --hatches [-o <out>]` lists every hatch file with the
  signatures it is expected to implement, as `.ddd` text, and with `-o`
  whether each is present or pending.  The agent tools `loom_render_file` and
  `loom_hatches` ([`mcp.md`](mcp.md)) return the same.

### Regenerating through git: `--merge` and `--check`

In a git work tree, `ddd generate system <file.ddd> -o <out> --merge` keeps
the previous generation as the merge base, so your edits to generated files
and your hatch implementations are merged with the model's changes instead of
being overwritten:

1. It renders the output — every generated file and every hatch stub — into a
   **generated commit** whose tree holds only `<out>/`.  The commit's message
   ends with the trailers `Generated-from: <HEAD>` and `Generated-into: <out>`;
   its parents are the generated commits the branch already contains.  The
   working tree is not touched while the commit is built.
2. It runs `git merge` of that commit into the current branch.  A clean merge
   is committed; a conflict stops exactly as `git merge` does — resolve and
   `git commit`, or `git merge --abort`.

What the merge does with each kind of change:

- an edit you made to a generated file survives a model change to that file;
- a new `extern` hook's stub is inserted into your hatch file;
- a renamed or re-signed hook conflicts in your hatch file — `ddd render
  <file.ddd> <path>` prints the fresh stub: take the signature from it and
  keep your body.  On .NET a re-signed hook merges cleanly into the new
  signature and the compiler checks your body.  On Elixir a re-signed hook
  merges silently, because the hook takes the request as a map: nothing
  reports the new parameter until it is missing at runtime;
- a generated file the model stops producing is deleted, unless you edited it
  (then git reports a modify/delete conflict);
- a `.loomignore`d path keeps the branch's version: a pin is a fork.

`--merge` refuses while the model's files (the `.ddd` sources, `migrations/`,
`locales/`) have uncommitted changes, because the generated commit names the
source commit it was rendered from.  Two branches that each regenerated merge
like any branches; one more `--merge` afterwards joins the two generated lines.
When both branches add imports at the same line of a generated file, git reports
a conflict there as it does in any source: keep both sides.

`ddd generate system <file.ddd> -o <out> --check` is the CI step: it exits 1
when the model at `HEAD` renders a different `<out>/` than the branch's last
generated commit, and writes nothing.  Generated commits are ordinary commits
in your history (`git log --grep '^Generated-from:'`); there is no extra branch,
ref or hook.

---

## i18n translator workflow (`ddd i18n`)

User-visible strings in generated UIs route through a `t(key, default)` catalog.
`ddd i18n` is the translator side: `git merge` for strings, backed by the pure
three-way merge core in `src/i18n/merge.ts` (CLI in `src/cli/i18n/`).

Every `ddd` command that takes a model, the `i18n` ones included, loads and
validates the whole project first: on an invalid model it prints the
diagnostics, exits non-zero and writes nothing. Two are exceptions: `ddd patch`,
the repair surface, and `ddd migrate remove`, which reads only the chain.

| Command | What it does |
|---|---|
| `ddd i18n extract <file> [-o out]` | write the fresh source catalog to `<out>/contracts/messages.<source>.json` (no codegen) |
| `ddd i18n init <file> <locale>` | scaffold an empty `locales/<locale>/<ns>.json` set (untranslated = absent) and the source lock if absent; the source language gets no scaffold; `en-XA` is generated (see Pseudo-locale) |
| `ddd i18n sync <file> [--locale l] [--keep-stale]` | three-way merge every locale (one file at a time), then advance the lock; migrates a flat `locales/<locale>.json` tree to the split layout and lifts legacy `TODO:` / conflict-block / `_stale.*` values out of band; `--keep-stale` parks source-deleted translations in `locales/.sync/stale/` |
| `ddd i18n status <file>` | what `sync` would do, including a pending layout or legacy-marker migration; exits non-zero if anything is pending |
| `ddd i18n check <file> [--strict]` | per locale: invalid ICU, placeholder-set or plural-form mismatches against the source, untranslated keys, translations needing review, keys the source no longer emits, leftover legacy markers; plus source overrides the source no longer emits. It also names each rule whose message is only its name (`emailLooksRight` reads "Not met: email looks right" under a wrong address), with the directory to word it in, each error whose message is only its name, and the texts an app shows as written because it uses the value too ([i18n.md](i18n.md#what-is-translated)); none of them is a finding. `--strict` exits non-zero on any finding, or when there are no locale files at all (the CI gate) |
| `ddd i18n approve <file> [keys…] [--locale l]` | clear the needs-review flag on translations that still read right after a source change (every open flag when no key is given) |
| `ddd i18n export <file> --locale l [--format xliff\|po] [-o out]` | write one locale as XLIFF 1.2 (default) or gettext PO for a translation tool; default path `locales/.sync/exchange/<locale>.xlf\|.po` |
| `ddd i18n import <file> <exchange> [--locale l] [--format xliff\|po]` | read a translated XLIFF / PO back into the locale files; units with invalid ICU, placeholders or plural forms are rejected and reported (exit 1), the rest are written |
| `ddd i18n prune <file>` | delete keys (and source overrides) the source no longer emits (deliberate, never automatic) |

The translator tree defaults to `locales/` next to the `.ddd` file (`--dir`
overrides it; `generate system --locales <dir>` reads the same tree):

- **BASE** — `locales/.sync/source.lock/<ns>.json`, the source catalog as of the
  last successful sync;
- **OURS** — `locales/<locale>/<ns>.json`, owned by the translator;
- **THEIRS** — the fresh extraction.

**Layout.** One file per namespace, where `<ns>` is `_chrome`, `_system`, a
bounded-context name or a `ui` name. `_chrome.json` stores keys verbatim
(`chrome.*`, `pack.*`, anything outside the other namespaces); every
other file drops its `<ns>.` prefix, so `WebApp.page.Home.heading.k2f` lives in
`locales/de/WebApp.json` as `page.Home.heading.k2f`. The mapping is
`src/i18n/namespace.ts`. The merge runs per key and per file.

A pre-split tree (`locales/<locale>.json` + `locales/.sync/source.lock.json`) is
rewritten by `ddd i18n sync` (idempotent; legacy `page.*`/`component.*`/`menu.*`
keys are re-filed under their ui). `sync` refuses a locale present in both
layouts.

**Source-language overrides.** `locales/<source>/<ns>.json` (the language named by
`i18n { source }`, `en` by default) holds *overrides* of the source text, keyed
like any other namespace file. They change the default every `t()` carries, the
generated source catalog and the extraction, so editing one makes `sync` flag
every translation of that string.

**Untranslated and needs-review are out of band.** A locale file holds finished
translations only, so a translation tool (Crowdin, Lokalise, Weblate, Phrase)
reads every value in it as a real translation.

- *Untranslated* is **absence**: `init` and `sync` write no placeholder for a new
  source string. `check` lists the gaps; `status` stays quiet about a gap the
  lock already knows.
- *Needs review* (the source changed under an existing translation) keeps the
  translation as the value and records the flag in
  `locales/.sync/review/<locale>/<ns>.json` as `{ translation, previousSource,
  source }`. The flag clears when the value is edited, or with `ddd i18n approve`.
  A reworded string re-keys (its hash changes); where the old and new key differ
  only in the trailing hash and the pairing is 1:1, the new, untranslated key gets
  a hint entry (`previousSource`, `previousTranslation`) so the translator sees
  what it replaced.
- *Stale* translations (`--keep-stale`) live in `locales/.sync/stale/<locale>/<ns>.json`.
- *Renames and moves.* A model-identity key (`<Ctx>.<Type>.<facet>[.<member>]`)
  changes when the model element does. `sync` re-keys the translation (and its
  review flag) in every locale, into the new namespace file on a context move,
  instead of dropping it and starting a new untranslated key. Two sources, in
  order:
  1. **Declared** — the same `migration "<name>" { … }` steps `ddd migrate`
     reads: `Order -> PurchaseOrder` (every facet of the type),
     `Order.qty -> quantity` (the `field` key), `Status.Draft -> Pending` (the
     enum `value` key), `Sales.Order -> Billing.Order` (a move). No
     i18n-specific syntax; steps are ledger-inert once carried.
  2. **Inferred** — for what no block names (ops, enum values, rules,
     error messages, or a project with no block): exactly one key vanished and
     one appeared with the same shape (same member facet in the same type, same
     name/message facet in the same context, or same type and member in another
     context) *and* the same source text. Ambiguous groups are left alone.

  Each carried key prints under the locale as `renamed: <old> -> <new>
  (migration block | inferred …)`, and `status` counts it as pending. When the
  English text changed with the rename (a default label derives from the
  identifier, so `qty -> quantity` does), the translation is kept and flagged
  needs-review through the ordinary source-changed path. Source-language
  overrides are not re-keyed; `check` lists the old ones as stale.

A tree written by an older Loom (`TODO: …` values, diff3 conflict blocks inside
values, `_stale.<key>` entries) migrates through `ddd i18n sync`: `TODO:` values
become absent keys, a conflict block becomes its OURS text plus a review flag,
`_stale.*` entries move to the stale sidecar. `status` and `check` report the
pending migration until `sync` has run; it is idempotent.

**What `check` validates.** Each translation must parse as ICU MessageFormat
(`{name}`, `{n, number}`, `plural` / `selectordinal` / `select`, apostrophe
quoting) and reference exactly the placeholder names its source does (order is
free). Every `plural` / `selectordinal` must supply each CLDR form the locale
uses and none it lacks (Polish: `one few many other`; Japanese: `other`);
`=N` selectors are always allowed. The rules are in `src/i18n/icu.ts`.

**Exchange files.** `export` lists every source key of the locale: XLIFF
`<trans-unit id="<runtime key>">` (PO: `msgctxt`) with the source, the current
translation, its state (`new` / `translated` / `needs-review`, as
`state="needs-review-translation"` / `#, fuzzy`), context notes (key family, page
or component, slot, namespace, key, source length) and, when known, the previous
source and previous translation. `import` matches by key, skips untranslated
units, ignores keys the source no longer emits, validates like `check`, and sets
or clears the review flag from the unit's state.

**Pseudo-locale `en-XA`.** `ddd i18n init <file> en-XA` generates a full locale
from the source: accented letters, ~30% padding and `[ … ]` brackets, with ICU
placeholders and plural branches intact (`Welcome` → `[Ŵéļçöɱé ~~~]`). `sync`
regenerates it (it is never merged), `status` reports it out of date, and it
ships like any locale. Run a UI in `en-XA`: text that is still plain ASCII is
a string that bypassed `t()`.

**Why `sync` is a separate, deliberate step.** Codegen stays idempotent on the
source tree and never writes under `locales/`; reconciling translations is a
commit-worthy intent (like a migration), and conflicts need a human. The lock
advances only after every locale has reconciled: rewriting it on every codegen
would make BASE equal THEIRS, and the merge would have nothing to act on.

**What ships.** `generate system` emits each locale it finds into every frontend
with a translation runtime. Untranslated keys are simply absent, and any legacy
in-band `TODO:` / conflict-marker / `_stale.*` value still on disk is dropped, so
`t(key, default)` falls back to the source-language default per key. A
translation flagged needs-review still ships. A locale created by
`init` is registered even while its catalog is still empty.

## Watch mode

Useful during model design — a change to any input of the run triggers a
regen: the entry `.ddd` and every file it imports, the `migrations/` chain
beside it, and the translator tree (`locales/`, or `--locales <dir>`).

```bash
ddd generate system examples/sales.ddd -o ./out --watch
```

Implementation note: `fs.watch` on the inputs' directories with a 100ms
debounce, filtered by the inputs' modification times and sizes.  No fancy
incremental regeneration — the whole project is regenerated on every
change, then `.loomignore` filters out pinned files.  Fast enough for
sub-second feedback on real-world models.

---

## Migrations workflow

Loom **owns migration generation** end-to-end.  `ddd migrate add` diffs
the current source against the head of the **migration chain** — the
committed `migrations/` directory beside the `.ddd` — and records the
platform-neutral delta (`MigrationsIR`, `src/ir/types/migrations-ir.ts`)
as a new entry.  `generate system` renders every backend's migration
files from the whole chain; adding a property produces one
`ALTER TABLE … ADD COLUMN …` per backend.  See
[`migrations.md`](migrations.md) § The migration chain, and
[`generators.md` § Migrations](generators.md) for the per-platform
output table and the runtime application path.

The user-facing workflow is **record, regenerate, then run**:

```bash
ddd migrate add add-order-notes ./model.ddd   # records the schema change in ./migrations/
ddd generate system ./model.ddd -o ./out     # emits SQL/migrations alongside the rest
cd out
docker compose up                          # backends apply migrations at boot
```

There is no separate `db:generate` / `dotnet ef migrations add` step
— Loom owns the diff.  Every DB backend self-applies on boot:

| Backend | Files emitted | Applied by |
|---|---|---|
| Hono (Drizzle) | `<deployable>/migrations/<chain>/<ts>_<name>.sql` + `<chain>/meta/_journal.json`, listed in `migrations/chains.json` | `migrate()` from the generated `platform/migrate.ts` (Drizzle's migrator, one `__migrations` ledger per chain in the chain's schema, plus the non-transactional `CREATE INDEX CONCURRENTLY` files, see [migrations.md](migrations.md#locks-on-a-populated-table)) called from `host/index.ts` at startup; `npm run db:migrate` runs the same `migrate()` out of band (`tsx platform/migrate-cli.ts` against `DATABASE_URL`). |
| .NET (EF Core) | `<deployable>/Migrations/<chain>/<Ts>_<Module>_<Name>.cs` with `b.Sql(...)` raw-SQL `Up` / `Down` bodies, plus the chain's migrations DbContext | `Database.Migrate()` on each chain's DbContext in `Program.cs` at startup (idempotent — each chain's `__EFMigrationsHistory`, in the chain's schema, tracks what's been applied). |
| Phoenix (Ecto) | `<deployable>/priv/repo/migrations/<chain>/<ts>_<name>.exs` Ecto migrations | the release entrypoint `rel/overlays/bin/server` runs `./bin/<app> eval "<App>.Release.migrate()"` before `start`, one `Ecto.Migrator.run` per chain with its schema as prefix; `mix ecto.migrate` is an alias for the same. |
| Python (SQLAlchemy) | `<deployable>/migrations/<chain>/<version>_<module>_<name>.sql` raw-SQL files, listed in `migrations/chains.json` | `run_migrations()` from the FastAPI lifespan applies each chain's pending files in order, tracking applied tags in the chain's `"<schema>"._migrations` table (the Drizzle-runtime-migrator pattern). |
| Java (Spring/Flyway) | `<deployable>/src/main/resources/db/migration/<chain>/V<version>__<Module>_<Name>.sql` Flyway scripts | one Flyway run per chain on Spring Boot startup (tracked in the chain's `"<schema>".flyway_schema_history`). |

Commit `migrations/` with the model: it is the whole migration history,
and the output tree carries none of it.  A source with no `migrations/`
yet gets each module's initial migration derived from the model; once
the chain exists, `generate system` refuses a schema change that is not
recorded in it.

### Renames

Declare a rename in a `migration` block (`migration "rename-qty" {
Order.qty -> quantity }`, or `Order -> PurchaseOrder` for a table) so
`migrate add` records a `RENAME COLUMN` / `RENAME TO` instead of a
data-losing drop+add.  An undeclared single drop+add of the same type
on one table is collapsed into a rename too, and announced with
`loom.migration-rename-inferred`.  See [`migrations.md`](migrations.md)
§ Destructive changes.

### `diff` — is this change compatible?

`ddd diff` compares the model with a baseline and classifies every change
by who it breaks:

| Class | Raised by | Examples |
|---|---|---|
| `breaking-for-clients` | the reference OpenAPI document of a backend deployable (`contracts/<deployable>.openapi.json`) moved under an existing client — an operation, a parameter, a request or response body, a schema | an operation removed or renamed (a rename is a removal plus an addition), a parameter removed, retyped or newly required, a success status changed, a request or response body swapped, a field dropped or renamed, a type changed (an enum member removed, a carrier narrowed such as `decimal` → `int`), optional → required, a newly required field |
| `breaking-for-data` | the destructive migration gate — the same one `migrate add` applies without `--allow-destructive` | a column or table drop, a NOT NULL add with no default or backfill, a narrowing column type, a reshape |
| `compatible` | everything else | a new operation, a new optional parameter or field, required → optional, a new aggregate, a declared `RENAME COLUMN`, a component schema that only changed its name (the order of `contexts:` decides which of [two declarations of one name](language-reference/02-systems-and-topology.md#two-declarations-of-one-name) has the bare one) |

```bash
ddd diff model.ddd --baseline old/model.ddd   # against another file
ddd diff model.ddd --git origin/main          # against the entry as committed at a ref
ddd diff model.ddd                            # against the committed migrations/ chain
```

`--git <ref>` reads every `.ddd` of that commit, so the old entry's `import`s
resolve to the old files and a multi-file project diffs as a whole. With no
flag the committed `migrations/` chain is the baseline; the chain records a
schema, not a wire contract, so that run classifies only the data side. It
says so, and never answers "compatible": it exits `1` on a change that breaks
data and `2` otherwise.

```text
Diff against the migration chain in migrations:
  no schema changes
  the wire was NOT compared: the migration chain records the schema, not the wire contract; pass --baseline <old.ddd> or --git <ref> to compare it
Undecided: no change that breaks data, but a change that breaks clients would not show.
```

To gate a pull request, pass `--git <base>`, which compares both sides.

Both models' reference documents are rendered from the model, so `ddd diff`
needs no generated or installed backend. A change that only moves what a
route accepts is caught like any other. Dropping the `reason` parameter of
`operation relabel(to: string, reason: string)` touches no column and no
read field; removing the operation altogether removes the operation:

```text
Diff against m.ddd:
  breaking-for-clients  property 'reason' removed from RelabelOrderRequest
BREAKING for clients.

Diff against m.ddd:
  breaking-for-clients  operation POST /api/orders/{}/relabel removed
  breaking-for-clients  schema RelabelOrderRequest removed
BREAKING for clients.
```

A rename declared in a `migration` block is reported as one
`property-renamed` (or `entity-renamed`) change, not as a dropped field plus
an added one, on the read record and on each request record that carries
the field. Its data side is a `RENAME COLUMN`, which is compatible. Its
wire side is still `breaking-for-clients`, because no backend keeps serving
the old field name.

```text
Diff against old/model.ddd:
  breaking-for-clients  property 'qty' on OrderResponse renamed to 'quantity' (declared in migration "rename-qty")
  breaking-for-clients  schema Status changed: enum(New|Paid|Lost) → enum(New|Paid)
  breaking-for-data     module Sales: 4 schema step(s), refused by the destructive gate without --allow-destructive
      ALTER TABLE "sales"."orders" DROP COLUMN "note";
      …
BREAKING for clients and data.
```

The exit code is the gate: `0` compatible, `1` breaking, `2` when it cannot
diff (the model or the baseline does not load, or there is no baseline at
all) or found nothing breaking but did not compare the wire (the baseline is
the chain, or the baseline's system is not in the model). `--json` prints the toolkit's `DiffReport` (the shape `loom_diff`
returns; the CLI and the MCP tool share one core, `diffModels` in
`src/api/evolve.ts`), plus a `baseline` field naming where the baseline came
from. Each wire change and migration carries `class`, and the report carries
`breakingForClients` and `breakingForData`. `wireCompared` says whether the
wire was compared; when it is `false`, `breakingForClients` is `null`, and so
is `breaking` unless the data side breaks.

### Cross-backend data migrations

Out of scope for Loom.  When you need to populate a column or
transform values, write it in whichever backend's native form —
raw SQL inside the Drizzle `.sql` migration or an EF `Migration.Up`
body.  Loom doesn't try to translate between them.

---

## Docker

Every backend ships with a multi-stage `Dockerfile` and a
`.dockerignore`.  Build and run with the standard commands; verified
end-to-end against `docker build` and `docker run`.  The TypeScript and
.NET images are walked through below as representatives; the Python,
Java, and Phoenix images follow the same multi-stage shape.

### TypeScript

```bash
cd ./out                                # the generator's output dir
docker build -t my-sales:latest .
docker run --rm -p 3000:3000 \
    -e DATABASE_URL="postgres://user:pw@host:5432/db" \
    my-sales:latest
```

The image uses `node:24-alpine` for both build and runtime stages.
Build runs `npm install` + `npm run build`; runtime starts
`node --enable-source-maps dist/index.js` on port 3000.

### .NET

```bash
cd ./out
docker build -t my-sales:latest .
docker run --rm -p 8080:8080 \
    -e ConnectionStrings__Default="Host=db;Port=5432;Database=postgres;Username=postgres;Password=postgres" \
    my-sales:latest
```

Build stage uses `mcr.microsoft.com/dotnet/sdk:10.0`, runtime uses
`mcr.microsoft.com/dotnet/aspnet:10.0`.  ASP.NET Core listens on port
8080 (`ASPNETCORE_URLS=http://+:8080`).

### Customising

Both Dockerfiles are intentionally minimal — they assume a single-
service deployment.  For health checks beyond `/health`, multi-arch
builds, sidecar containers, BuildKit secrets, or alternate base
images, pin the `Dockerfile` in `.loomignore` and edit freely.

### `/health`

Every generated deployable mounts a `/health` liveness endpoint that returns
`{"status":"ok"}` (port 3000 on Hono, 8080 on .NET).  Hono, .NET, Java and
Python also mount `/ready`, which checks the database; their compose
healthchecks poll `/ready` (Phoenix polls `/health` on :4000).  Either is a
natural target for an external smoke test.

### `docker-compose.yml` (system mode)

`ddd generate system` emits a `docker-compose.yml` at the output
root that wires every deployable to a postgres service, with a
healthcheck per deployable (`/ready`, or `/health` on Phoenix):

```bash
cd ./out                # the generator's output dir
docker compose build    # builds each deployable's Dockerfile
docker compose up -d    # starts postgres + every deployable
curl http://localhost:8080/health   # → {"status":"ok"} once api is healthy
docker compose down
```

The compose file is a generated artefact — pin it via `.loomignore`
if you customise it, since regenerating would otherwise overwrite
your changes.

#### Databases per storage

Each postgres `storage` is one database on the shared `db` service, and every
deployable bound to it connects there — so two deployables on one storage
share their rows.  `ddd generate system` emits
`db-init/00-create-databases.sql` with one idempotent `CREATE DATABASE` per
storage (and one per backend that binds no storage).  Postgres mounts the
directory as `/docker-entrypoint-initdb.d/`, and the `db-bootstrap` one-shot
re-applies it on every `up`.  The first deployable on a database applies its
migrations at boot; the others wait for it to be healthy and apply none.

To start fresh, drop the volume:

```bash
docker compose down -v && docker compose up -d
```

For production, record schema changes with `ddd migrate add` (see
*Migrations workflow* above): every backend applies its migrations at boot.

Compose is the inner-loop story.  For a cluster, `ddd generate system
--k8s` *additionally* emits a Helm chart (`helm/`) plus the raw manifests
it renders to (`k8s/`) alongside the compose file — see
[`kubernetes.md`](kubernetes.md).  Loom still does **not** generate CI
pipelines (image build/push remains a project-init concern).

---

## End-to-end test

Loom ships an opt-in vitest e2e (`test/e2e/e2e.test.ts`) that exercises
the whole pipeline against a real Docker daemon:

1. Generates the `examples/acme.ddd` system to a temp directory.
2. Runs `docker compose build` on the resulting tree.
3. Runs `docker compose up -d` (postgres + both deployables).
4. Polls `/health` on every deployable's port until each returns
   `{"status":"ok"}`.
5. `docker compose down -v` + cleans the temp directory.

Roughly 90 seconds end-to-end with cached base images.  Stays out of
the default `npm test` so the unit / generator suite remains fast:

```bash
npm test         # unit + parser + generator + CLI tests, ~6 min on 4 cores
npm run test:e2e # the full Docker smoke, ~90s
```

The e2e is gated on `LOOM_E2E=1` *and* `docker ps` succeeding, so it
silently skips on any machine without Docker access.

In sandboxed environments where the docker daemon's outbound HTTPS
goes through a TLS-rewriting proxy, set `LOOM_E2E_CA_DIR` to the
directory holding the proxy's `*.crt` files; the test will splice
them into each generated Dockerfile before building.  In a normal
environment this variable is unnecessary.

## Compiling generated backends in Docker

The opt-in per-backend build suites (`test:dotnet`, `test:java`,
`test:phoenix`, `test:python`, plus their `obs-*` / `auth-e2e-*`
siblings) emit a project from a fixture and compile it with the real
toolchain.  **Three of the four need Docker** — the sandbox host's
toolchains are older than what the emitted projects target:

| Suite | Emitted project targets | Host has | Runs in |
|---|---|---|---|
| `test:java` | Java **25** toolchain (needs Gradle 9.1+) | JDK 21 + Gradle 8.14 | **`gradle:9-jdk25` container** |
| `test:dotnet` | **`net10.0`** | no .NET SDK at all | **`mcr.microsoft.com/dotnet/sdk:10.0` container** |
| `test:phoenix` | `mix` (Elixir/Ecto) | — | **`hexpm/elixir` container** |
| `test:python` | `uv` + ruff + mypy + pytest | `uv` | host |

A managed remote/sandbox environment ships the Docker **client** but no
running daemon.  `scripts/sandbox-bootstrap.sh` starts one (`dockerd
--registry-mirror=https://mirror.gcr.io`, so Docker Hub pulls go through a
mirror that has no pull rate limit) and, in the same step, puts the
toolchains the table lists on the **host**:

```bash
scripts/sandbox-bootstrap.sh            # all targets; or: java dotnet elixir node24 flutter
source /opt/loom-tc/env.sh              # PATH, JAVA_HOME, DOTNET_ROOT, ELIXIR_ERL_OPTIONS
```

| Target | Lifted out of | Lands in `/opt/loom-tc/` | Serves |
|---|---|---|---|
| `java` | `gradle:9-jdk25` (`/opt/java/openjdk`, `/opt/gradle`) | `java/{jdk,gradle}` | `run-java.mjs`, `test:java` |
| `dotnet` | `mcr.microsoft.com/dotnet/sdk:10.0` (`/usr/share/dotnet`) | `dotnet/dotnet` | `run-dotnet.mjs`, `test:dotnet`, Feliz (`sdk:9.0` fails `NETSDK1045` against `net10.0`) |
| `elixir` | the generated Dockerfile's `hexpm/elixir` image (`/usr/local/lib/{elixir,erlang}`) | `elixir/{elixir,erlang}` | `run-elixir.mjs`, `phoenix-ui-e2e` |
| `node24` | `node:24` (`/usr/local/bin/node`, `lib/node_modules`) | `node24/` | Angular CLI (needs Node ≥ 22.22.3; the host has 22.22.0) |
| `flutter` | `ghcr.io/cirruslabs/flutter:stable` (`/sdks/flutter`) | `flutter/flutter` | the Flutter suites; also `npm install` in `test/behavioral` (else `Cannot find package 'esbuild'`) |

**Run one heavy job at a time** (`npm test`, `tsc -b`, a Docker build, a
Gradle or .NET build).  Parallel heavy jobs exhaust the sandbox's memory and
restart the container, which also kills `dockerd`.

The image tags are read from the constants the generators pin (the Java
version, the Phoenix Dockerfile `ARG`s, the .NET SDK tag), so a bump moves
the script with it.  The script is idempotent (a `.ok` marker per target;
`LOOM_TC_FORCE=1` re-extracts) and fail-soft: a target that cannot pull or
extract is reported and the rest still run, and the exit code is 1 when any
requested target failed.  Each image is removed after extraction;
`LOOM_TC_KEEP_IMAGES=1` keeps them.  The extracted toolchains take about
3 GB (Flutter is 1.8 GB) of the per-session disk allowance; on
`no space left on device`, run `docker system prune -af` and re-run.  The
`elixir:1.18` image does not work as a source: its crypto NIF needs
`OPENSSL_3.4.0` and the host has 3.0.

An agent verifying a backend change can generate a project
(`node bin/cli.js generate system <f.ddd> -o out`) and compile it directly:

```bash
# Java — the emitted Gradle toolchain is Java 25, so the host's JDK 21 +
# Gradle 8.14 CANNOT build it ("No matching toolchains found").  Same image
# family the emitted Dockerfile uses; CI pins Gradle 9.6.1 via setup-gradle.
docker run --rm --network host -v <deployable>:/src -w /src \
  -v /root/.ccr:/root/.ccr:ro -e JAVA_TOOL_OPTIONS="$JAVA_TOOL_OPTIONS" \
  gradle:9-jdk25 gradle --no-daemon testClasses bootJar

# .NET — mounting /root/.ccr is NOT enough; see the CA note below.
docker run --rm --network host -v <deployable>:/src -w /src \
  -v /root/.ccr:/root/.ccr:ro mcr.microsoft.com/dotnet/sdk:10.0 bash -c \
  'cat /root/.ccr/ca-bundle.crt >> /etc/ssl/certs/ca-certificates.crt \
   && dotnet build /warnaserror'

# Phoenix
docker run --rm -v <deployable>:/app -w /app hexpm/elixir:… bash -c \
  'mix deps.get && mix compile --warnings-as-errors'
```

**The .NET CA step is required, not optional.**  Java reads the proxy CA
from the mounted `JAVA_TOOL_OPTIONS` truststore and Elixir has its own
`LOOM_HEX_MIRROR` path (below), but NuGet trusts only the container's
**system** certificate store.  Mounting `/root/.ccr` without installing
the bundle into it fails restore before a single file compiles.  Appending the
bundle to `/etc/ssl/certs/ca-certificates.crt` (the store NuGet reads) needs no
extra tool; `update-ca-certificates` is not installed in every `dotnet/sdk`
variant.  Without the append, restore fails with:

```
error NU1301: Unable to load the service index for source https://api.nuget.org/v3/index.json.
error NU1301:   The SSL connection could not be established…
error NU1301:   The remote certificate is invalid because of errors in the certificate chain: UntrustedRoot
```

which reads like a network outage rather than a missing trust anchor.

To run the **whole** `test:dotnet` gate (vitest drives `generate` + `dotnet
build` + `dotnet test`) with no host SDK, mount the repo and the host Node
into the same image.  Mount the checkout that owns `node_modules` (a worktree
under `.claude/worktrees/` resolves it from the parent), and pass the proxy
through by name:

```bash
docker run --rm --network host -v /home/user/Loc:/home/user/Loc -w <worktree> \
  -v /opt/node22:/opt/node22:ro -v /root/.ccr:/root/.ccr:ro \
  -e HTTPS_PROXY -e HTTP_PROXY -e NO_PROXY -e NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt \
  -e LOOM_DOTNET_BUILD=1 -e PATH=/opt/node22/bin:/usr/share/dotnet:/usr/bin:/bin \
  mcr.microsoft.com/dotnet/sdk:10.0 bash -c \
  'cat /root/.ccr/ca-bundle.crt >> /etc/ssl/certs/ca-certificates.crt \
   && npx vitest run test/e2e/generated-dotnet-build.test.ts'
```

The emitted xUnit project is its own csproj (`Tests/<Ns>.Tests/`), which the
root `dotnet build` never compiles (`<Compile Remove="Tests/**" />`), and a
`dotnet test` at the project root runs zero tests and exits 0.  Build and run
it by path: `dotnet test Tests/<Ns>.Tests/<Ns>.Tests.csproj`.  The gate does
exactly that and fails on zero tests run.

### Running `mix` on the HOST — for the suites that can't use a container

The table above is about *compiling* an emitted project, where a
throwaway container is fine.  Some suites can't work that way: the
behavioural runner `test/behavioral/run-elixir.mjs` shells out to `mix`
from **Node**, boots the Phoenix app as a long-lived child process, and
HTTP-dispatches at it.  Wrapping that in `docker run` means mounting the
repo, the host Node and a postgres route into the container just to reach
the same `mix`.

The simpler route is to lift the toolchain out of the image and run it
natively: `scripts/sandbox-bootstrap.sh elixir` does it (the `hexpm/elixir`
binaries are built for Debian bookworm and run unmodified on the Ubuntu 24.04
host), then:

```bash
source /opt/loom-tc/env.sh
elixir --version                     # Elixir 1.18.4 (compiled with Erlang/OTP 27)
```

`mix local.hex --force` and `mix deps.get` reach hex.pm directly from the
**host's** Erlang, so `LOOM_HEX_MIRROR` is not needed on this path — the
fingerprint problem below is specific to the container.  With a postgres
sidecar (`docker run -d -e POSTGRES_PASSWORD=postgres -p 5432:5432
postgres:16`, plus the `app`/`d`/`wc`/`pv`/`orx` databases the fixtures
use), `node run-elixir.mjs [case…]` then runs locally at roughly a minute
per case.

This matters more than a convenience: the M-T9.11 wire-differential was
run against four backends locally and elixir "by reasoning" for weeks, and
the first real elixir boot found **four** divergences, two of them on
rules already recorded as five-way conforming.

**Java has the same shape of problem, and the container recipe does NOT
solve it.** `run-java.mjs` shells out to **host** `gradle`/`java` — it has
no container path at all, so "build it in `gradle:9-jdk25`" applies to
hand-compiling a deployable and *not* to the behavioural runner.  A host
with Gradle 8.x + JDK 21 fails it outright:

```
Cannot find a Java installation … {languageVersion=25}
```

`scripts/sandbox-bootstrap.sh java` installs both (JDK 25 + Gradle 9) on the
host; after `source /opt/loom-tc/env.sh`, `node run-java.mjs [case…]` works.

**Port collision when running adapter legs side by side.** `run-java.mjs`,
`run-dapper.mjs` and `run-mikroorm.mjs` all default to **8125**
(`LOOM_BH_DAPPER_PORT` / `LOOM_BH_MIKRO_PORT`).  Harmless in CI, where each
is its own workflow, but two of them on one host produce spurious 404/401
failures that look like wire divergences.  Override the port when running
them concurrently.  `run-mikroorm.mjs` itself takes four ports, 100 apart from its
first one (`LOOM_BH_MIKRO_LANES`).

**A pool of one.** `LOOM_BH_MIKRO_POOL=1 node run-mikroorm.mjs` gives each booted app one
connection: a request that waits for a second while it holds the first fails its case. The
default node tier has that already, since PGlite is one connection.

**The DATABASE collides too, and it fails differently.** `run-java.mjs` and
`run-dotnet.mjs` both default to the **`app`** database, and each resets it
(drop every schema, recreate `public`) at the START of its own case — so
whichever leg boots second wipes the schema the first one is using, and
whichever boots while the other has already migrated finds a `public` that
is not its own.  On the Java leg that surfaces as a Flyway refusal that
names neither the other backend nor the database:

```
FlywayException: Found non-empty schema(s) "public" but no schema history
table.  Use baseline() or set baselineOnMigrate to true …
```

The giveaway is `\dt public.*` showing the OTHER backend's bookkeeping
table — `__EFMigrationsHistory` (EF Core) under a Flyway error, or
`flyway_schema_history` under an EF one.  Neither is a product bug and
neither is a wire divergence: it is two legs sharing one database.  Run the
legs SEQUENTIALLY, or give each its own database the way the port note
above says to give each its own port — there is no dedicated knob, so
override the whole connection setting:

```bash
SPRING_DATASOURCE_URL=jdbc:postgresql://127.0.0.1:5432/app_java \
  node run-java.mjs [case…]
ConnectionStrings__Default='Host=127.0.0.1;Port=5432;Database=app_dotnet;Username=postgres;Password=postgres' \
  node run-dotnet.mjs [case…]
```

CI never sees this: every leg is its own workflow with its own sidecar.

### `LOOM_HEX_MIRROR` — Elixir builds behind a fingerprinting proxy

Some egress proxies allowlist by the **client's TLS fingerprint**: the
system OpenSSL fingerprint (curl, .NET, Gradle, Python's stdlib `ssl`)
is accepted, but **Erlang/OTP's `:ssl` is rejected with a bare HTTP 503**
even though the CA is trusted and SNI is correct.  That makes
`mix local.hex` / `mix deps.get` fail inside the Elixir container, which
otherwise blocks every Dockerised Phoenix build — the daemon, the image
pull, and `ddd generate system` all succeed; only Hex's network calls
fail.

Set `LOOM_HEX_MIRROR=1` to work around it.  `test/e2e/support/hex-mirror.ts`
starts a loopback TLS-terminating mirror (`scripts/hex-mirror.py`, stdlib
Python only) that re-originates hex.pm traffic with the accepted
fingerprint, and runs the build container with
`--network host --add-host {builds,repo,hex}.hex.pm:127.0.0.1`, the mirror
CA mounted, and `HEX_CACERTS_PATH` pointed at it (Hex uses its own CA
bundle, not the OS store).  Bytes pass through verbatim, so Hex's registry
signature and tarball checksums still verify.

```bash
# Phoenix build behind a TLS-fingerprinting proxy (needs python3 + openssl
# on the host and the privilege to bind :443):
LOOM_PHOENIX_VANILLA_BUILD=1 LOOM_HEX_MIRROR=1 \
  LOOM_PHOENIX_VANILLA_BUILD_CASE=key-lookup.ddd \
  npx vitest run test/e2e/generated-elixir-vanilla-build.test.ts
```

In the sandbox the suite's container receives no proxy CA, so without the flag
`mix local.hex` fails with `unknown_ca`.

Unset (the default, and every CI runner with direct hex.pm access) the
flag is a no-op and the suite runs `docker run` exactly as before.

**Run the Elixir suites case by case, not as a full sweep.** The mirror is a
single loopback process serving one `docker run` at a time, and it stops
answering partway through the FIRST case of a long run: every case after that
dies in `mix local.hex` with `** (Mix) request timed out after 60000ms`, a
uniform ~63s per case, *before* any generated Elixir is compiled.  A whole-file
`LOOM_PHOENIX_VANILLA_BUILD=1 npm run test:phoenix` therefore reports something
like `67 failed | 1 passed` that says nothing about the emitted code — the one
pass is case 1, and the rest never got their dependencies.  Use `LOOM_PHOENIX_VANILLA_BUILD_CASE=<fixture>.ddd[,…]`
to run the cases a change actually touches (each gets a fresh mirror), and
leave the full sweep to CI, which shards `elixir-vanilla-build.yml` and has
direct hex.pm access.

### Java images behind a fingerprinting proxy — build the jar on the host

The generated Java deployable's Dockerfile is a two-stage build whose first
stage runs Gradle *inside* the `gradle` image.  Behind the same
fingerprint-allowlisting proxy, that stage fails the way Erlang does: the
in-container JVM's TLS fingerprint is rejected (bare 503 / connection reset
resolving the Spring Boot plugin), while the **host** Gradle — same
repositories, same proxy — resolves everything (pass the proxy to the JVM via
`JAVA_TOOL_OPTIONS="-Dhttps.proxyHost=… -Dhttps.proxyPort=…"` if it isn't
picked up from the environment).

The recipe that works everywhere: **build the bootJar outside the image,
containerise only the jar.**

```bash
cd out/<java-deployable>
# The emitted toolchain is Java 25, so this needs a JDK 25 + Gradle 9.1+ —
# NOT the sandbox host's JDK 21 / Gradle 8.14.  Either a host with those
# versions, or the `gradle:9-jdk25` container from the table above.
gradle bootJar
cp build/libs/*.jar app.jar                     # .dockerignore excludes build/,
                                                # so copy the jar INTO the context
cat > Dockerfile.local <<'EOF'
FROM eclipse-temurin:25-jre
WORKDIR /app
COPY app.jar app.jar
ENTRYPOINT ["java", "-jar", "app.jar"]
EOF
docker build -f Dockerfile.local -t <service> .
```

Point the service at the local image (edit the compose service's `image:` /
drop its `build:`) and the rest of the stack boots normally.  This is a
sandbox-only workaround, not a generator concern — CI runners and normal dev
machines run the in-container Gradle stage as-is.

### Behind the sandbox proxy: Docker Hub, Maven Central, apt, Hex

Four failure shapes recur when compiling generated backends in the cloud
sandbox.  Each recipe below was run there.

**Docker Hub `429 Too Many Requests` on `docker pull`** (seen on `postgres`,
`hexpm/elixir`).  Pull the same image through `mirror.gcr.io` and tag it back:

```bash
docker pull mirror.gcr.io/library/postgres:16-alpine
docker tag  mirror.gcr.io/library/postgres:16-alpine postgres:16-alpine
docker pull mirror.gcr.io/hexpm/elixir:1.18.4-erlang-27.3.4-debian-bookworm-20260610-slim   # non-library images work too
```

`scripts/sandbox-bootstrap.sh` retries a failed pull, then falls back to
`mirror.gcr.io` for Docker Hub images.

A daemon that is already running without the mirror pulls straight from Docker
Hub.  `docker info | grep -A1 'Registry Mirrors'` shows whether it has one.
If it does not, configure the mirror for every pull, `docker compose build`
included, and restart the daemon:

```bash
echo '{"registry-mirrors":["https://mirror.gcr.io"]}' > /etc/docker/daemon.json
pkill dockerd; dockerd >/tmp/dockerd.log 2>&1 &
until docker info >/dev/null 2>&1; do sleep 1; done
```

Two more sandbox limits affect a generated stack built with `docker compose`.
The generated Java Dockerfile cannot resolve Gradle plugins through the egress
proxy, so build with `docker run --network host gradle:9-jdk25` and run the jar
on the host.  The Phoenix release cannot bind its IPv6 listener on this kernel,
so run the release directly on the host instead of in its container.

CI pulls the same way: every workflow `services:` image is a `mirror.gcr.io`
reference, and `test/system/workflow-service-images.test.ts` refuses a direct
Docker Hub one.

**Maven Central `429` inside `gradle:9-jdk25`** (`Could not GET
'https://repo.maven.apache.org/maven2/…'. Received status code 429`).  The
429 is intermittent.  Resolve through Google's Maven Central mirror with the
init script `scripts/gradle-central-mirror.init.gradle.kts`, which adds
`maven-central.storage-download.googleapis.com` as the first plugin, buildscript
and project repository, ahead of the build's own (Central and the plugin portal
stay behind it as fallback):

```bash
docker run --rm --network host -v <deployable>:/src -w /src \
  -v "$PWD/scripts":/init:ro -v /root/.ccr:/root/.ccr:ro \
  -e JAVA_TOOL_OPTIONS="$JAVA_TOOL_OPTIONS" \
  gradle:9-jdk25 gradle --no-daemon -I /init/gradle-central-mirror.init.gradle.kts testClasses bootJar
# host Gradle (after scripts/sandbox-bootstrap.sh java):
gradle -I scripts/gradle-central-mirror.init.gradle.kts bootJar
```

The mirror also comes first among the plugin repositories, because `plugins.gradle.org` redirects back to the throttled host; `LOOM_GRADLE_MIRROR_URL` overrides it.  A generated Java deployable's `bootJar` builds with it on a cold Gradle cache.  `gradle --info` then prints `Downloading https://maven-central.storage-download.googleapis.com/maven2/…`.
The container prints `Trust store file /etc/ssl/certs/java/cacerts does not
exist` (the host path in `JAVA_TOOL_OPTIONS`); the proxy CA is still trusted
and the build proceeds.

**apt in an image build.**  A plain `apt-get update && apt-get install` in a
`debian:bookworm-slim` build succeeds in the sandbox, with or without
`--network host`.  When a build's apt traffic is refused by the proxy
(`405 Method Not Allowed`, the signature of plain-`http` requests), switch apt
to `https` and give it the proxy CA through the build context:

```dockerfile
FROM debian:bookworm-slim
COPY ca-bundle.crt /usr/local/share/ca-certificates/proxy.crt   # cp /root/.ccr/ca-bundle.crt next to the Dockerfile
RUN sed -i 's|http://|https://|g' /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::https::CaInfo=/usr/local/share/ca-certificates/proxy.crt update \
 && apt-get -o Acquire::https::CaInfo=/usr/local/share/ca-certificates/proxy.crt \
      install -y --no-install-recommends ca-certificates curl
```

**Hex in the `hexpm/elixir` container.**  `mix local.hex` and `mix deps.get`
work through the proxy by passing the proxy and its CA, without
`LOOM_HEX_MIRROR`:

```bash
docker run --rm --network host -e HTTPS_PROXY \
  -e HEX_CACERTS_PATH=/root/.ccr/ca-bundle.crt -e SSL_CERT_FILE=/root/.ccr/ca-bundle.crt \
  -v /root/.ccr:/root/.ccr:ro -v <deployable>:/w -w /w \
  hexpm/elixir:1.18.4-erlang-27.3.4-debian-bookworm-20260610-slim \
  bash -c 'mix local.hex --force && mix local.rebar --force && mix deps.get'
```

Use `LOOM_HEX_MIRROR=1` (above) only when Hex is refused with a bare `503`
despite this.

### Generated DSL-level e2e suite

When the source declares `test e2e` blocks (see
[`language.md`](language.md)), `ddd generate system` emits a
ready-to-run vitest project at `<outdir>/e2e/`.  The Loom e2e itself
runs that suite against the live compose stack as a follow-on step,
proving the DSL → fetch lowering reaches the live API:

```bash
# After `docker compose up -d` from the system root:
cd ./out/e2e
npm install && npm test
```

Endpoints default to `http://localhost:<port>` for each deployable.
Override per environment via `E2E_<DEPLOYABLE>_BASE` (e.g.
`E2E_API_BASE=https://staging.example.com`).

#### The e2e reset seam

The suite drives a REAL database through a running backend, so without
a reset it would not be idempotent: a block asserting an exact count
(`expect(listed.total).toBe(2)`) would be green on a fresh database and
red on the second run of the same one.  Since `docker compose up` keeps
a named `pgdata` volume, that second `npm test` is the common case, not
the exotic one.

(Blocks within ONE run still see each other's rows by default, which is
often deliberate — see `per-test` below for the stronger contract.)

So the emitted suite can call a **dev-only reset endpoint**
(`POST /__test/reset`) — by default **once per target, before the
first test**.  It truncates every application table **of every tenant**
and re-applies any declared `seed` data, restoring the
just-migrated-and-seeded state, not an empty database, so fixtures that
assume seeded rows still find them.  The migration ledger, the timer
marks are preserved.  Cost is one loopback
round trip (median 6 ms against a local Postgres).

**It is opt-in on both ends, with a shared secret** — it is an "erase the
database" button, so nothing turns it on implicitly (finding H-30: it used
to be on by default in dev and forced on by the generated compose file,
and running the generated suite against a dev stack holding real data
erased it).  Use it only against a throwaway stack:

```bash
export TEST_RESET_TOKEN=$(openssl rand -hex 16)
TEST_RESET=1 <start each backend>     # backend: switch + token
cd e2e && npm test                         # suite: same token
```

Under the generated compose stack, which passes neither variable to a backend,
add them in a `docker-compose.override.yml` beside it (one entry per backend
service), with `TEST_RESET_TOKEN` exported in the same shell:

```yaml
services:
  api:
    environment:
      TEST_RESET: "1"
      TEST_RESET_TOKEN: ${TEST_RESET_TOKEN:-}
```

`E2E_RESET` chooses when it fires:

| Value | Behaviour |
| --- | --- |
| `per-file` *(default)* | Once per target, before the first test that uses it. The suite starts from the same state every run, so a second `npm test` behaves exactly like the first. |
| `per-test` | Before **every** test, so a block sees only the rows it creates and a count assertion no longer depends on block order. One extra round trip per block. |
| `off` | Never. |

**Why per-file is the default.**  A `test e2e` block may deliberately
build on rows an earlier block created — several of this repo's own
fixtures do, one of them named *"the second … beside the first"* — so
resetting between blocks changes what those models mean.  Per-file
fixes the idempotence problem without changing any block's meaning.
Choose `per-test` when the suite is written for it: every block
creating its own fixtures and asserting only its own counts.

A per-test *transaction* would be cheaper still, but it is structurally
unavailable: the suite talks HTTP to a separate process, so it has no
transaction to share with the request handler.

**It cannot fire unless both ends opted in, nor against a non-local
target.**  Three independent gates:

| | Gate |
|---|---|
| In the suite | The reset is only **sent** when the suite holds `TEST_RESET_TOKEN` **and** the resolved base URL is a loopback address (`localhost`, `*.localhost`, `127.0.0.0/8`, `[::1]`). Without the token it warns once and runs against shared state. Pointing the suite at a deployed environment — `E2E_API_BASE=https://staging.example.com` — disables it by construction; there is deliberately no remote override. |
| In the backend: switch | Served only with an explicit `TEST_RESET=1` **and** a non-empty `TEST_RESET_TOKEN`. Nothing is inferred from a profile (`NODE_ENV`, `ASPNETCORE_ENVIRONMENT`, `MIX_ENV`), and the generated `docker-compose.yml` sets neither variable. Switch on without a token → not served (node/.NET/python log why at boot). |
| In the backend: secret | Every request must carry the token in the `x-test-reset-token` header, compared in constant time (`timingSafeEqual` / `FixedTimeEquals` / `hmac.compare_digest` / `MessageDigest.isEqual` / `Plug.Crypto.secure_compare`). Otherwise **403**, having touched nothing. The path sits outside the auth middleware (so an auth-bearing suite need not mint a principal), which is why the token is mandatory. |

Node, python and .NET do not REGISTER the route unless switched on with a
token, so the path does not exist at all. Phoenix and Spring build their
routes at compile time / context refresh, so there the route is always
defined and the handler answers 404 instead — the same nothing touched.

When the suite holds a token but a backend was not switched on, that
backend answers 404 and the suite **warns once and carries on with
shared state**:

```
[e2e] No state reset at http://localhost:4000 (404) — these tests SHARE a database.
      They are green on a fresh one and can fail on a re-run.
      Enable it by starting the backend with TEST_RESET=1 and the same
      TEST_RESET_TOKEN. …
```

A **403** (token mismatch) fails the suite, as does any other failure —
a 500 from the truncate, a proxy in the way — because that is a fault
rather than a choice.

Set `E2E_RESET=off` in the suite's environment to skip the reset
entirely.

**When the reset is unavailable** — a target that is not loopback, or a
backend that does not register the route — the suite assumes a **fresh
database per run**.  Start one with `docker compose down -v && docker
compose up -d`, or write assertions that tolerate shared state
(`toBeGreaterThanOrEqual`, namespaced fixture data).

### React frontend deployable

A `platform: web` deployable produces a Vite-built SPA with React,
React Query, Zod, and Mantine.  It points at another deployable
(`targets: <name>`); the API base URL is baked from the target's
port at generation time.  Modules are inherited from the target so
the frontend's pages match the backend's surface exactly.

Per aggregate the generator emits three pages:

| Route                  | What it does                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `/<plural>`            | Mantine `<Table>` of every record from `useAll<Agg>()`; row links to detail; create button.   |
| `/<plural>/:id`        | Card with primitive / VO fields, sub-tables for contained parts, one button per public op.    |
| `/<plural>/new`        | Mantine `useForm` over `Create<Agg>Request`, validated by Zod; submit calls `useCreate<Agg>`. |

Public operations on the detail page open a Mantine modal with a
form for the operation's params; on submit, the matching mutation
hook fires and React Query invalidates the affected queries so the
page reflects the new state.

Forms use `@mantine/form` + `mantine-form-zod-resolver`; success and
error from mutations surface via `@mantine/notifications`.

The generated app is a regular Vite project — `npm install && npm
run build && npm run preview` builds and serves a production bundle.

### Playwright UI tests (page objects per aggregate)

Every `web` deployable ships a Playwright suite under `<deployable>/e2e/`:

```
<deployable>/
├── src/                            # the app
└── e2e/
    ├── package.json                # @playwright/test (kept out of the runtime image)
    ├── playwright.config.ts        # baseURL = http://localhost:<port>, override via E2E_BASE_URL
    ├── smoke.spec.ts               # auto-generated: every list page loads
    ├── <System>.ui.spec.ts         # auto-generated from `test e2e "..." against <web-deployable>` blocks (when present)
    └── pages/
        ├── order.ts                # OrderListPage / OrderNewPage / OrderDetailPage
        └── product.ts
```

The DSL `test e2e "..." against <web-deployable> { … }` form lowers
to a Playwright spec (`<System>.ui.spec.ts`) routing every
`ui.<aggregate>.<verb>(...)` call through the page objects above —
see [Testing § Against a frontend](language-reference/18-testing.md#against-a-frontend--playwright-over-page-objects).

Page-object classes are derived directly from the IR.  Per aggregate:

- `<Agg>ListPage` — `goto()`, `create()`, `row(id)`, `open(id)`
- `<Agg>NewPage` — `goto()`, `fill(input: Partial<Create<Agg>Request>)`, `submit() → <Agg>DetailPage`
- `<Agg>DetailPage` — `goto()`, `field(name)`, `<part>Count()`, plus one method per public DSL operation typed against `<Op>Request`

A user-written test reads top-down:

```ts
import { OrderListPage } from "./pages/order.js";
import { ProductListPage } from "./pages/product.js";

test("create order, add line, confirm", async ({ page }) => {
  const prod = await new ProductListPage(page).goto()
    .then((p) => p.create())
    .then((p) => p.fill({ sku: "W-1", price: { amount: 5, currency: "USD" } }))
    .then((p) => p.submit());

  const ord = await new OrderListPage(page).goto()
    .then((p) => p.create())
    .then((p) => p.fill({ customerId: "cust", status: "Draft", placedAt: "2024-01-01T00:00" }))
    .then((p) => p.submit());

  await ord.addLine({ productId: prod.id, qty: 3 });
  await ord.confirm();
  await ord.goto();
  expect(await ord.field("status")).toBe("Confirmed");
});
```

The selectors come from stable `data-testid` attributes the React generator
sprinkles on every interactive element:

| Element                      | testid pattern                                  |
| ---------------------------- | ----------------------------------------------- |
| List page root               | `<plural>-list`                                 |
| List "Create" button         | `<plural>-list-create`                          |
| List row                     | `<plural>-row-<id>`                             |
| List row link to detail      | `<plural>-row-<id>-link`                        |
| List cell                    | `<plural>-row-<id>-<field>`                     |
| New page root                | `<plural>-new`                                  |
| New form input               | `<plural>-new-input-<field>` (nested for VOs)   |
| New "Create" submit          | `<plural>-new-submit`                           |
| Detail page root             | `<plural>-detail`                               |
| Detail field display         | `<plural>-detail-<field>`                       |
| Operation button             | `<plural>-op-<opName>`                          |
| Operation modal form         | `<plural>-op-<opName>-form`                     |
| Operation modal input        | `<plural>-op-<opName>-input-<field>`            |
| Operation modal submit       | `<plural>-op-<opName>-submit`                   |
| Contained-part subtable      | `<plural>-detail-<containment>`                 |
| Contained-part row           | `<plural>-detail-<containment>-row-<id>`        |

To run against the live compose stack:

```bash
docker compose up -d
cd <deployable>/e2e
npm install
npx playwright install --with-deps chromium
npx playwright test
```

### Security response headers

Every generated backend puts the same baseline headers on every response —
API answers, problem documents, health probes, the OpenAPI document, Swagger
UI, LiveView pages and an embedded SPA alike:

| Header | Value |
| ------ | ----- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |
| `Strict-Transport-Security` | `max-age=31536000` — only while `SECURE_TRANSPORT` is on |

Each backend sets them through its own idiom: hono's `secureHeaders`
middleware, an ASP.NET `Response.OnStarting` middleware, a Spring servlet
filter, a pure-ASGI Starlette middleware, and a Phoenix endpoint plug (whose
`before_send` values also win over the `:browser` pipeline's
`put_secure_browser_headers` defaults). No `Content-Security-Policy` is sent:
Swagger UI, LiveView and the embedded SPAs load inline scripts and styles a
strict policy would block.

`SECURE_TRANSPORT` is the deploy flag that says the service is reached
over TLS (directly or behind a TLS-terminating proxy). It is on unless set to
`false`, `0`, `off` or `no`; it also gates the `Secure` attribute on the OIDC
cookies ([`auth.md`](auth.md)). The generated `docker-compose.yml` serves
plain http on localhost and sets it `false`; the k8s chart and a bare
`docker run` keep the default. HSTS received over plain http is ignored by
browsers (RFC 6797 §8.1), so the default is harmless on an http listener.

Every backend image also runs its process as a non-root user (by numeric uid,
so a k8s `runAsNonRoot` check can verify it); `data/` under the app directory —
where local object-store resources write by default — is owned by that user.

The standalone React web image with the `shadcn` pack does the same: `vite
preview` runs as uid 1000 and sends the four headers, plus HSTS under
`SECURE_TRANSPORT`.  The other frontend images do not.

A `platform: node` backend that gets no database connection (the database is
stopped, restarting, or has no free connection within
`DATABASE_POOL_TIMEOUT_MS`) answers **503** (`problem.unavailable`) with
`Retry-After: 2`, and logs `database_unavailable`. A 503 means that nothing of
the request happened and it can be sent again. A request that may have changed
something answers 500 instead: one that already sent a changing statement, and
any request other than a read in an app that calls other systems (a port, an
api, mail, a queue, files, a channel broker) or runs `extern` code.

On `platform: node` a connection that is lost fails the work on it, and only
that; the pool opens another. The app logs `db_disconnected` with the reason. A
database host that vanishes without closing its connections, as in a failover,
is noticed too: when a statement has had no answer for 30 s, the app opens one
more connection and asks the server whether it still works on it. After two
looks that say no, 15 s apart, the connection is ended and the reason reads
`the server never answered`, so timers and event deliveries go on after about a
minute. A statement that is slow or waits for a lock is left alone.

What an operator should know:

- Leave room for that one extra connection per pool under `max_connections`.
- Behind a connection pooler (PgBouncer) the server's answer says nothing about
  the app's own connection, so the app does not ask; TCP keep-alive is what
  notices a dead one there.
- An answer that is still on its way more than 15 s after the server has
  finished is cut off, and the work on it fails like that of any lost connection.

A request whose transaction Postgres refuses because another one was changing the
same rows (a serialization failure, `40001`, or a deadlock, `40P01`) answers **409**
(`problem.concurrent-write`) without `Retry-After`, and logs `conflict`. Nothing of
it is stored and the app does not retry it; the client may send it again. Where the
route may already have done something outside the database (sent a mail, changed a
stored file, queued a job, called another service, run `extern` code), the answer
names it.

A `platform: node` backend refuses a request body that is too large with **413**
(`problem.content-too-large`), before it holds the body in memory and before
sign-in. A body that states its length is refused by that; one sent in chunks is
counted, and no more than the limit is kept.

| Variable | Default | Applies to |
| -------- | ------- | ---------- |
| `MAX_BODY_BYTES` | `1048576` (1 MB) | every request body except an upload |
| `MAX_UPLOAD_BYTES` | `26214400` (25 MB) | file uploads; the app does not start with a value over `2147483647` |

Declared [`bytes(max: N)`](language-reference/04-type-system.md#byte-strings--bytesmax-n)
fields come on top of `MAX_BODY_BYTES`, at their base64 size, so a model that
allows a 5 MB attachment needs no setting. A proxy in front with a smaller limit
still refuses first.

A React app refuses a file over 25 MB before it sends it, and says so on the
field. If you change `MAX_UPLOAD_BYTES`, build the web image with the same number
in `VITE_MAX_UPLOAD_BYTES`.

`OUTSIDE_FETCH_ALLOW` names the internal hosts an adapter may call for a user
([Calling an address a user typed in](extern.md#calling-an-address-a-user-typed-in-node)).

### Proxy CAs (sandboxed builds)

Each generated deployable contains an empty `certs/` directory (with a
`.gitkeep` placeholder).  Drop your proxy's `*.crt` files into
`<deployable>/certs/` before `docker compose build` and the build
trusts them — the Dockerfile already declares the necessary `COPY` and
`update-ca-certificates`/`NODE_EXTRA_CA_CERTS` lines.  An empty
`certs/` is a no-op, so this costs nothing in environments that don't
need it.

On the node backend and the vite-hosted frontends, a build that is missing the
CA fails at once: a step before `npm install` checks the registry's certificate
and names `certs/` in its error, because npm itself retries a certificate error
silently for many minutes.

**Every build stage, not just the main one.**  A fullstack image has
more than one: the Phoenix LiveView `assets-build` stage and the
embedded-SPA `spa-build` stages on the .NET / Java / Python / Phoenix
images each run their own `npm install`, so each opens with its own
`COPY certs/` *before* that install.  The Phoenix `assets-build` stage
used to install first and copy the CAs afterwards, which made elixir
the one platform in the matrix that could not build behind a
TLS-terminating proxy (M-FT.13, finding G10).  The ordering is pinned
by `test/system/generation-defaults.test.ts`, which walks each emitted
Dockerfile stage by stage.

The opt-in `LOOM_E2E_CA_DIR` environment variable (used by
`test/e2e/e2e.test.ts`) just copies the host's CAs into each deployable's
`certs/` for you; no Dockerfile rewriting.

### Cross-platform OpenAPI parity check

When the same subdomain is hosted on more than one deployable across
different platforms (Hono, .NET, Phoenix, Python, Java — all five are
diffed), the e2e additionally diffs their OpenAPI specs across every
backend pair to catch generator drift. Each backend self-describes via
its framework-native OpenAPI emitter, from generator configuration and
source metadata only (D-OPENAPI-FRAMEWORK-NATIVE):

Every backend serves the spec at the **aligned** path `/openapi.json` (root):

| Platform | Library              | Endpoint        |
| -------- | -------------------- | --------------- |
| .NET     | Swashbuckle.AspNetCore | `/openapi.json` |
| Hono     | `@hono/zod-openapi`    | `/openapi.json` |
| Phoenix  | OpenApiSpex           | `/openapi.json` |
| Python   | FastAPI               | `/openapi.json` |
| Java     | springdoc            | `/openapi.json` |

Interactive UIs (FastAPI's `/docs` + `/redoc`, springdoc's `/swagger-ui.html`)
are gated by `OPENAPI_UI` (default on; the k8s chart sets it `false` to
keep an unauthenticated API explorer off production). The `/openapi.json` spec
stays available regardless.

The check fetches each diffed backend's spec, runs
`diffSpecs(ref, other) → ParityDiff` (pure helper in
`test/_helpers/openapi-normalize.ts`) for each diffed backend against
its deployable's reference contract (`contracts/<deployable>.openapi.json`,
rendered by the compiler from the model's plan facts) — and reports any divergence across the dimensions:
ops sets, response cardinality, schemas sets, per-schema
field/required-set drift, per-property type/format, path-param types,
query params, request- and response-body schema refs, operationIds,
enum value-sets, and error responses.

The CI workflow (`.github/workflows/conformance-parity.yml`) runs in
**strict mode** (`LOOM_E2E_STRICT_PARITY=1`): each divergence is a hard
`expect(...).toBe(...)` assertion. Local `npm run test:e2e` defaults to
report-only — the divergence list logs as `console.warn` but the test
passes either way.

Why framework-native rather than emitting OpenAPI from the IR:

- Drift you *want* to catch (typo in a controller, wrong status
  code, schema mismatch) only shows up if the spec is derived from
  what the framework actually serves.  An IR-based spec would agree
  with itself even when the running code disagrees.
- Both libraries are well-supported in their ecosystems, so the
  generator's output looks like normal hand-written code rather than
  carrying a bespoke OpenAPI emitter.

For the full dimension reference, how to read a divergence report,
and the checklist for adding a tenth dimension, see
[`conformance.md`](conformance.md).

## Compiling generated FRONTENDS locally

The generated-frontend build gates (`generated-{react,vue,svelte,angular}-build`,
`generated-feliz-build`, `generated-flutter-build`) run in CI, but all six can
be reproduced by hand — generate a system, then run that frontend's real build
in the emitted project:

```bash
node bin/cli.js generate system <f.ddd> -o out
cd out/web && npm install && npx tsc --noEmit        # React (+ any static-bundle host)
cd out/web && npm install && npx vue-tsc --noEmit    # Vue
cd out/web && npm install && npx svelte-check        # Svelte
cd out/web && npm install && npx ng build            # Angular  ← see the Node floor below
```

**The Angular CLI has a Node floor the sandbox image sits just under.** It
requires **Node ≥ 22.22.3** (or 24.15 / 26.0); the container ships 22.22.2, so
`ng build` refuses to start with a version message and it looks as though
Angular simply can't be verified here. It can — fetch a newer Node into the
scratchpad and put it first on `PATH` for that build only:

```bash
curl -fsSL -o node.tar.xz https://nodejs.org/dist/v24.15.0/node-v24.15.0-linux-x64.tar.xz
tar xf node.tar.xz && export PATH="$PWD/node-v24.15.0-linux-x64/bin:$PATH"
npx ng build          # in the emitted out/web
```

**Feliz builds here too — it does not "stay CI's to answer".**  Fable is a
dotnet tool and the image ships no .NET SDK; `scripts/sandbox-bootstrap.sh
dotnet` puts SDK 10 on the host, and `dotnet fable` + `vite build` then run on
a generated Feliz app:

```bash
scripts/sandbox-bootstrap.sh dotnet
source /opt/loom-tc/env.sh
cd out/web && npm install && npm run build        # = dotnet tool restore && dotnet fable + vite build
```

The full behavioural UI leg runs the same way: with that environment sourced,
`cd test/behavioral && node run-ui.mjs sales-system-feliz` (real Hono backend on
PGlite, real headless Chromium) reports **11 passed, 0 failed**.  So the Feliz
cell of `frontend-fullstack-e2e` is reproducible locally like every other
frontend; do that before pushing rather than reading CI.

Everything else, including all three Angular
design packs, builds locally in a couple of minutes and is far cheaper than a CI
round-trip.

### Flutter: analyzing a generated app locally

**Try the plain path first — it now works** (re-verified 2026-08-10 against a
freshly generated app): in `ghcr.io/cirruslabs/flutter:stable`, an ordinary
`flutter pub get` resolves and `flutter analyze` reports `No issues found!` on a
FULL generated app, deps and all.

```bash
docker run --rm --network host -v <deployable>:/src -w /src \
  -v /root/.ccr:/root/.ccr:ro -e CURL_CA_BUNDLE=/root/.ccr/ca-bundle.crt \
  -e HTTPS_PROXY="$HTTPS_PROXY" -e HTTP_PROXY="$HTTP_PROXY" \
  ghcr.io/cirruslabs/flutter:stable bash -c 'flutter pub get && flutter analyze'
```

So `generated-flutter-build` is no longer the only thing that can answer for
Flutter — analyze locally before pushing, as with every other backend.

**The full runtime leg runs here too, with a one-file `flutter` shim.**
`test/behavioral/run-ui-flutter.mjs` shells out to whatever `FLUTTER` names, with
the generated deployable as its cwd — so a wrapper that forwards to the container
gives the leg an SDK without touching the harness:

```bash
cat > /tmp/flutter-docker <<'SH'
#!/bin/bash
set -euo pipefail
exec docker run --rm --network host -v "$PWD":/src -w /src \
  -v /root/.ccr:/root/.ccr:ro -v "$HOME/.pub-cache":/root/.pub-cache \
  -e CURL_CA_BUNDLE=/root/.ccr/ca-bundle.crt \
  -e HTTPS_PROXY="${HTTPS_PROXY:-}" -e HTTP_PROXY="${HTTP_PROXY:-}" \
  ghcr.io/cirruslabs/flutter:stable flutter "$@"
SH
chmod +x /tmp/flutter-docker
cd test/behavioral && FLUTTER=/tmp/flutter-docker node run-ui-flutter.mjs
```

Measured 2026-09-13 (Flutter 3.44.0 in that image): **4 passed, 0 failed**,
including the numeric round-trip probe, and **red on a re-seeded F1 money decode**.
The `-v "$HOME/.pub-cache"` mount is what keeps a re-run from re-resolving pub
deps. One wrinkle worth knowing: on this sandbox the browser's cross-origin
fetches are reset by the proxy, which used to surface as an opaque
`Failed to load resource: net::ERR_CONNECTION_RESET` console line and failed all
four probes for an environment reason; the leg now attributes a failed request to
an origin and only fails on its OWN.

#### Fallback: the pub.dev TLS wrinkle

Some proxies DO refuse Dart's own TLS stack — `flutter pub get` then fails with
`Got TLS error trying to find package … at https://pub.dev`. That is the SAME
fingerprint wrinkle documented above for Erlang/hex: system OpenSSL passes and
the language's own TLS stack does not. The proof is one command — inside the
container, `curl https://pub.dev/api/packages/vector_math` returns **200** while
Dart's fetch of the same package is refused.

If you hit it, seed the pub cache with `curl` and resolve **offline**. Flutter
pins its runtime deps to exact versions in the SDK's own pubspec, so fetch those:

```bash
# inside the container, with -v /root/.ccr:/root/.ccr:ro -e CURL_CA_BUNDLE=/root/.ccr/ca-bundle.crt
CACHE=~/.pub-cache/hosted/pub.dev
grep -oP '^  \K[a-z_0-9]+(?=:\s*[0-9])' /sdks/flutter/packages/flutter/pubspec.yaml | while read -r n; do
  v=$(grep -oP "^  $n:\s*\K[0-9][0-9.]*" /sdks/flutter/packages/flutter/pubspec.yaml)
  mkdir -p "$CACHE/$n-$v"
  curl -sL "https://pub.dev/api/archives/$n-$v.tar.gz" | tar xz -C "$CACHE/$n-$v"
done
flutter pub get --offline && flutter analyze
```

That is enough to `flutter analyze` any generated file whose imports are
SDK-only — which covers the hand-written runtime widgets (`lib/modal.dart`).
It does NOT cover a full generated app, whose pub deps (`flutter_riverpod`,
`http`, `intl` + transitives) need a constraint-satisfying version solve the
seeding trick doesn't do. On a proxy that blocks Dart's TLS, a pub.dev mirror
(the `scripts/hex-mirror.py` equivalent) is the durable fix and
`generated-flutter-build` stays the authority — but check the plain path above
first, since it resolves the full dependency set when the proxy allows it.

> `vitest --reporter=basic` no longer exists in vitest 4 — it fails at startup
> with "Failed to load custom Reporter from basic". Use the default reporter.

---

## Local enforcement hooks (`.claude/hooks/`)

Three checked-in Claude Code hooks, wired by `.claude/settings.json`, so the
gates CI runs anyway cannot be forgotten locally. `.claude/` is gitignored
except `settings.json` and `hooks/`, so the hooks ship with the repo while
worktrees and `settings.local.json` stay local.

| hook | script | what it does |
|---|---|---|
| `SessionStart` | `session-start.sh` | `npm install` (the `prepare` lifecycle) on a fresh remote container. Idempotent, remote-only (`$CLAUDE_CODE_REMOTE`). |
| `Stop` | `biome-gate.sh` | `npm run lint` (`biome ci .`, the exact `test.yml` step) when a turn ends with work in the tree. Blocks and feeds the output back, then releases with a loud warning after **one** fix cycle so it cannot loop. Never blocks when Biome isn't installed. |
| `PreToolUse(Bash)` | `pre-push-merge-check.sh` | Gates `git push` — see below. Non-push Bash calls early-exit, so it costs nothing per call; `git push` inside a quoted string or a heredoc body is text, not a push. |

### The push preflight

`pre-push-merge-check.sh` runs **three** gates on a `git push`, in order:

0. **Sync-only** — a push whose only new commits are merges of `origin/main`
   (every non-merge commit it adds is already on `main`) is denied, unless the
   old remote head conflicted with `main` or the push is marked deliberate
   with `LOOM_ALLOW_SYNC=1` (in the environment or on the command line). Such
   a push changes nothing a reviewer reads but re-runs the whole per-PR check
   set; dozens at once starve the shared runner pool. The merge queue re-tests
   every entry on current `main` anyway. Merging another PR's branch (a stack),
   a rebase, or any push with a commit of its own passes, and so does a sync
   whose old head has several merge bases with `main` (git and GitHub can
   disagree on whether that merge conflicts). Pinned by
   `test/system/pre-push-sync-gate.test.ts`. The rules behind it are in
   `.claude/skills/steward/SKILL.md`.
1. **Textual** — `git merge-tree --write-tree origin/main HEAD`. A definite
   conflict denies the push, listing the conflicting paths.
2. **Semantic** — on a clean merge, the hook materialises `origin/main + HEAD`
   in a throwaway worktree (`git commit-tree` + `git worktree add --detach`,
   borrowing the checkout's `node_modules` by symlink so nothing installs) and
   runs there:

   ```
   npx tsc -b
   node scripts/test-typecheck.mjs
   ```

   Either failing denies the push with the failing output attached.

   Then, in the same worktree, the fast whole-tree **censuses and ratchets**
   (`test/system/*census*.test.ts`, `*ratchet*.test.ts`,
   `typing-differential.test.ts`, `unsupported-register.test.ts`,
   `test/ir/api-caller-census.test.ts`) — every one except the three corpus-wide
   censuses that take 1.5–5 min each (`diagnostic-firing`,
   `openapi-component-uniqueness`, `ddd-source`), which stay CI-only.  A census
   pins a whole-tree count, so two branches that each pass it can fail it
   together; that is the commonest reason a green PR is ejected from the merge
   queue, and an ejection discards the build of every entry queued behind it.
   It denies only when vitest ran and reported failed tests.

**Why the second gate exists.** A clean merge is necessary, not sufficient.
Two branches merge textually and still fail to compile together — one renames a
symbol the other starts using, one adds a field the other's new test constructs
without. `git merge-tree` cannot see that, and neither can a green local `tsc`
on the un-merged branch. It is the same combined tree the **merge queue**
re-runs, which means today the feedback arrives hours later and after a runner
slot; the hook moves it to ~1 minute before the push.

**Which `node_modules` it borrows.** The throwaway tree gets a symlink to the
first `node_modules` that holds TypeScript and Node's type definitions: the
pushing checkout's own, then the main checkout's. An agent worktree under
`.claude/worktrees/` often has only a vite cache stub there and resolves its
dependencies from the main checkout, so it is judged with the main checkout's
tree. `LOOM_PREFLIGHT_TRACE=1` prints which one was borrowed.

**It fails open on everything else.** No `npx`, no borrowable `node_modules`,
an unparsable merged-tree OID, a worktree that will not create, a 900 s
timeout per gate, not a git repo, no `origin/main`, an offline fetch, git older
than 2.38, or pushing trunk itself — all ALLOW. It denies on exactly three
things: a sync-only push, a definite conflict, and a gate that ran to
completion on the merged tree and failed.

**Opting out deliberately:**

```bash
LOOM_SKIP_PUSH_TYPECHECK=1 git push …   # skips gate 2 (and the censuses); gate 1 still runs
LOOM_SKIP_PUSH_CENSUS=1 git push …      # skips only the censuses
```

**Docs-only branches skip the code gates.** When every file the branch changes
against its merge base with `origin/main` is prose (`docs/`, a `*.md` file,
`LICENSE*`), the typecheck and the code censuses cannot fail, so the hook runs
only the two censuses that scan every tracked text file
(`conflict-marker-census`, `nul-byte-census`). Any other path counts as code.
`LOOM_PREFLIGHT_TRACE=1` prints which gate set a push gets. Census tests run
with a 120 s per-test timeout, since a whole-tree scan can outlast vitest's
30 s default on a loaded machine.

**A deny skips the whole Bash call.** Every step chained before the push
(`edit && commit && push`) did not run either, and the deny reason says so.

**Cost, measured:** ~51 s for the typecheck gates on a warm `node_modules`,
plus ~85–100 s for the censuses on 4 cores (~130 s in all on a code branch);
~4 s on a docs-only branch; ~1 s with `LOOM_SKIP_PUSH_TYPECHECK`. The throwaway worktree is removed by a top-level
`EXIT` trap — top-level rather than function-scoped `RETURN`, because the deny
path `exit`s the script and an `exit` from inside a function never runs that
function's `RETURN` trap.
