# Skeleton form A

A skeleton is everything a team needs to build one backend deployable of a model in a stack Loom does not emit, and to check the result against the model. It holds no generated code. Form A is that bundle; the server is written by the team (or its agents) from it, and the conformance gate ([`conformance.md`](conformance.md#the-conformance-gate)) judges the server.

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
| `docs/` | Traceability evidence (`traceability.md`, the matrix, `coverage.md`, `gaps.md`, `traceability.json`) and the Mermaid and LikeC4 views. | `docs/` |
| `harness/` | The harness contract ([`harness-contract.md`](harness-contract.md)): `README.md`, `harness-contract.json`, and `harness.example.json`, a config naming the deployable. | the harness contract module |

Every model-derived file except the schema is the file `generate system` emits for the same model, byte for byte; the schema carries the chains, files and statements of node's migration files (`test/system/skeleton.test.ts`). A skeleton and a generated tree cannot disagree. A file the model does not produce (no `test e2e` blocks, no requirements) is absent from the bundle too.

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
