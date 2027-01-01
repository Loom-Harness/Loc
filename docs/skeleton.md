# Skeletons

A skeleton is everything a team needs to build one backend deployable of a model, and to check the result against the model. Form A is that bundle, for any stack, with no generated code; the server is written by the team (or its agents) from it, and the conformance gate ([`conformance.md`](conformance.md#the-conformance-gate)) judges the server. Form C adds a typed node shell to the bundle ([below](#form-c-the-typed-shell-node)).

```bash
ddd generate skeleton shop.ddd -o skeleton/ [--deployable <name>] [--dry-run]
```

The `loom_skeleton` tool ([`mcp.md`](mcp.md)) answers the same bundle as files, for an agent. Both run one operation (`skeleton` in `src/api/`, over `src/system/skeleton.ts`).

## One bundle per backend deployable

A skeleton is built for one backend deployable. When the system has one, it is chosen; when it has more, `--deployable` names it and its absence is refused with the list of backends.

## Layout

| Path | What it is | Source |
| --- | --- | --- |
| `README.md` | What each part is; how to run the tests and the gate. | the bundle |
| `skeleton.json` | Manifest: `skeleton` (bundle format), `loomVersion`, `harnessContract` (version), `system`, `deployable`, `files`. | the bundle |
| `model/` | The `.ddd` sources, at their paths relative to the entry's directory. | the sources |
| `contract/openapi.json` | The reference OpenAPI document with its `x-rules`. | `contracts/<deployable>.openapi.json` |
| `contract/messages.<locale>.json` | The message catalog. | `contracts/messages.<locale>.json` |
| `contract/asyncapi.yaml` | The channels and their events. | `contracts/asyncapi.yaml` |
| `briefs/` | One brief per unit of work, with `README.md` as the index. | `docs/briefs/<deployable>/` |
| `tests/e2e/` | The model's backend `test e2e` suite: a vitest + fetch project. | `e2e/` |
| `schema/` | The deployable's migration chains as plain Postgres SQL: one folder per chain (`contexts/<Context>`, `deployables/<deployable>`), one file per migration unit, every statement `;`-terminated, no runner's markers. `schema/manifest.json` lists the chains in apply order, each with the schema its history table lives in and its files in order; a file with `"transaction": false` (a `CREATE INDEX CONCURRENTLY` unit) runs outside a transaction, one statement at a time. | the migration chain (`migrations/` beside the `.ddd`), rendered |
| `schema/row-security.sql` | Only where a context says `rowSecurity`: the policies, as a script the owner of the tables runs after the chains ([below](#row-level-security)). | the facts of node's `migrations/row-security.json` |
| `docs/` | Traceability evidence (`traceability.md`, the matrix, `coverage.md`, `gaps.md`, `traceability.json`), the list of tables (`tables.md`) and the Mermaid and LikeC4 views. | `docs/` |
| `harness/` | The harness contract ([`harness-contract.md`](harness-contract.md)): `README.md`, `harness-contract.json`, and `harness.example.json`, a config naming the deployable. | the harness contract module |

Every model-derived file except the schema is the file `generate system` emits for the same model, byte for byte; the schema carries the chains, files and statements of node's migration files (`test/system/skeleton.test.ts`) and the policies its migrator makes (`test/system/row-security-bundle.test.ts`). A skeleton and a generated tree cannot disagree. A file the model does not produce (no `test e2e` blocks, no requirements) is absent from the bundle too.

## Row-level security

With [`rowSecurity: on`](tenancy.md#row-level-security--rowsecurity-on) the bundle carries the policies node's migrator makes, and the contract of a server in any stack is one line: **open the request's transaction with the tenant set.**

```sql
BEGIN;
SELECT set_config('loom.tenant', $1, true);   -- and 'loom.claim.<name>' for each claim a share rule compares
```

The bundle's `README.md` gives the statement with the claims of the model, the login to sign in as, and the role that work for every tenant takes. Form C's shell applies the chains alone, so the script is run by hand there too. The policies are the second layer: the server still filters every query by tenant, and the gate judges that.
<!-- gate: `test/system/row-security-bundle.test.ts` -->

## Running the model's tests

The suite needs Node.js, not Loom. It reads the deployable's base URL from `E2E_<DEPLOYABLE>_BASE` and sends `E2E_BEARER_TOKEN`, when set, as `Authorization: Bearer <token>`:

```bash
cd tests/e2e && npm install
E2E_SHOP_BASE=http://127.0.0.1:4000 E2E_BEARER_TOKEN=<token> npx vitest run
```

A model with sign-in whose blocks declare `as { … }` principals needs one token per principal: `E2E_PRINCIPAL_TOKENS`, a JSON map from the clause's claims to a token. `ddd conform --suite tests/e2e` mints them from the gate's issuer and runs the suite for you (below).

## Running the gate

```bash
ddd conform model/shop.ddd --config harness.json
ddd conform model/shop.ddd --config harness.json --suite tests/e2e   # also run the model's own tests
```

`harness.json` starts from `harness/harness.example.json`; the config is described in [`harness-contract.md`](harness-contract.md#the-harness-config).

## Form C: the typed shell (node)

```bash
ddd generate skeleton shop.ddd -o skeleton/ --form c
```

Form C is the form A bundle plus a node project at the bundle's root, for a deployable whose platform builds one (`platform: node`; any other platform is refused). Loom writes the plumbing; the agent writes every rule and every body; `ddd conform --suite` judges them.

| Loom writes | The agent writes |
| --- | --- |
| A project that starts and answers `GET /ready` (`npm start`). | Database access, through the `pg` pool in `src/db.ts`. |
| The tables, created at start-up by running `schema/` in manifest order, each file once. | Tenant filters. |
| Sign-in: the bearer token verified against `OIDC_ISSUER` (H2), `currentUser` built from its claims (H3). | `requires` checks. |
| One zod type per record of the contract, and every request validated against them (422 `problem.field-invalid` with `errors[]`). | Invariants and masks. |
| Every route of the contract mounted, its inputs parsed, each body answering 501 with its brief above it. | Every body, in `src/routes.ts`. |

The model's unit `test` blocks do not ship in form C: they call domain classes the shell does not have. The model's `test e2e` suite and the gate take their place.

### The shell

| File | What it is | Owner |
| --- | --- | --- |
| `package.json`, `tsconfig.json` | `hono`, `@hono/node-server`, `zod`, `jose`, `pg`, at the node backend's pins. | Loom |
| `src/server.ts`, `src/config.ts` | Start-up; the settings `PORT`, `DATABASE_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_AUDIENCE`. | Loom |
| `src/auth.ts` | `verifyToken` and the `CurrentUser` type, one field per `user { … }` claim. | Loom |
| `src/db.ts` | The pool, and `applySchema`, which records each applied file in `skeleton_schema_history` in its chain's schema. | Loom |
| `src/contract.ts` | The contract's types and `operations`: each operation's method, path, path and query parameters, headers, body and success answers. | Loom |
| `src/known-input.ts` | The keys of a request the contract does not declare; `mount` answers them with a 422. | Loom |
| `src/http.ts` | `mount`, `reply`, `problem`, `declaredError` and `REFUSALS` (the contract's status, `code` and `title` of each refusal). | Loom |
| `src/routes.ts` | One `mount(app, operations.<id>, …)` per operation, its brief's outline above it. | the agent |

The shell reads the contract, not the model's routes: what it mounts is exactly what `contract/openapi.json` declares. `skeleton.json` lists the agent's files under `agentFiles`; regenerating the skeleton into the same directory rewrites every other file and keeps an existing `src/routes.ts`.

### A body

```ts
// brief: briefs/Invoice.writeOff.md
// Runs the operation `writeOff` on one `Invoice` row (context `Desk`), loaded by the path's id, and saves the row.
// 1. Authentication — 401.
// 2. requires `currentUser.role == agent` — 403.
// 3. Load the row by id through the read scope — 404 `problem.not-found` when it is missing or outside the caller's scope.
mount(app, operations.writeOffInvoice, async ({ c, user, params }) => {
  if (user.role !== "agent") return problem(c, "forbidden", "forbidden");
  const row = await load(params.id);
  if (!row) return problem(c, "not-found", `Invoice ${params.id} not found`);
  await pool.query(`UPDATE desk.invoices SET amount_due = 0, row_version = row_version + 1 WHERE id = $1`, [params.id]);
  return reply(204);
});
```

A success is `reply(status, body, headers?)`: the status must be one the operation declares, and the body is shaped by its type (a field the type does not declare is dropped; one that does not match is a 500 naming the mismatch). A refusal is `problem(c, "<refusal>", detail, extra?)`, in the contract's problem shape. An error the model declares is `declaredError(c, <status>, { type, title, code, detail, … })`, at the status the contract gives it.

A body receives what the contract names: `params`, `query`, `headers` (in lower case) and `body`. A JSON body and a form (URL-encoded or multipart, a file part as a `File`) arrive as their declared type; a body the contract gives as bytes arrives as a `Uint8Array`. The contract does not state a maximum for bytes, so checking it is the body's work: `problem(c, "content-too-large", …)`.

A body answers in no other way. A `Response` of its own (`c.json(row)`) would carry whatever is in the row past the contract's types, so it does not typecheck, and it is a 500 at run time. The exception is an operation that answers a redirect or a body that is not JSON: its stub says so, and it takes a `Response`.

So a field the contract does not declare (`internal`, `secret`) cannot leave through a body. A `secret` member of a value object is one the caller sends and no answer carries (`writeOnly` in the contract): the request type takes it (`Contact`), and the answer type leaves it out (`ContactAnswer`). A masked field can: the contract declares it, and who may see it is a rule of the model. Blanking it is the body's work, and `ddd conform` judges it.

### Running it

```bash
npm install && npm run typecheck
(cd tests/e2e && npm install)
ddd conform model/shop.ddd --config harness/harness.example.json --suite tests/e2e
```

The example config starts the shell with `npm start` against the database `DATABASE_URL` names. Until a body is written its probes and tests fail with 501; the authentication probes pass from the start.
