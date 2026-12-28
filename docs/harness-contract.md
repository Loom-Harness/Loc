# Harness contract — what the conformance gate needs from your server

**Version 6.** A config names version 5 or 6. Version 5 asks every server to check a token's audience, so a server built against an earlier version is not judged against it; version 6 adds where that audience is for a model that names another claim (`audienceClaim:`). The machine-readable form is [`harness-contract.json`](harness-contract.json); a harness config names the version it implements in `harnessContract`.

The conformance gate ([`conformance.md`](conformance.md#the-conformance-gate)) judges a server against a Loom model. What the server must answer is already in the model's contract: the reference OpenAPI document `contracts/<deployable>.openapi.json`, whose `x-rules` state the rules each operation checks. This page lists the little more the gate needs to drive the server. It names nothing of Loom's runtime: no environment variable, no header of Loom's own, no database, no migration runner. A server in any stack meets it with an ordinary OIDC verifier.

## Requirements

| Id | Level | The server must | Why the gate cannot do without it |
|---|---|---|---|
| `H1-base-url` | required | Answer every operation of the reference document at `<baseUrl><path>`, with the document's paths, methods, bodies and statuses. | The gate speaks only HTTP and reads the operations it calls from the document. |
| `H2-issuer-trust` | required | Accept a bearer token signed (RS256) by the issuer its issuer setting names — discovery at `<issuer>/.well-known/openid-configuration`, keys from its `jwks_uri` — checking the signature, `iss`, `exp`, and that `aud`, or the claim the model's `audienceClaim:` names, carries `issuer.audience` (default: `issuer.clientId`); refuse any other token, and a request with none, with 401. It must reach the issuer URL, and must not reuse keys from an earlier run (start it after the gate's issuer, or let the gate start it). | The probes present callers of several tenants and roles, and callers with a forged, expired, foreign or other-audience token. Signed tokens from the gate's own issuer are the only way to do that without a bypass the server would ship. |
| `H3-claims` | required | Take `currentUser` from the verified token alone: `id` from `sub`; every other `user` field from the claim `auth { claims: … }` maps it to, else the claim named like the field. An absent claim is the field's null; a token missing a required claim is refused with 401. A tenant is named only by its claim value: no tenant, user or role has to exist before a token names it. | The model's gates and tenancy read `currentUser`. The gate mints every tenant, role and user by choosing claim values, fresh for each run. |
| `H4-ids` | required | Generate every aggregate id itself, as a UUID string, and never store an id a request chose. A well-formed UUID it never issued names no row. | The gate names a missing row with a fresh UUID: that is how it shows a row outside the caller's scope answers exactly like a missing one, and that a gate runs before the load. |
| `H5-reset` | optional | Serve `POST <baseUrl>/__test/reset` with `x-test-reset-token: <token>`, returning to the just-deployed state (2xx; 403 on a wrong token), only when the operator enables it. | Not needed by the probes, which write under tenant claims nobody else uses. A reset keeps rows of earlier runs from piling up in aggregates every tenant shares (shared data, the tenant registry). With `reset.token` in the config the gate calls it once before the run. |
| `H6-clock` | optional | Serve `POST <baseUrl>/__test/clock` with `x-test-reset-token: <token>`: `{ "ms": n }` moves the server's clock forward and answers once what came due has run (each timer whose boundary fell inside fires once); `{ "reset": true }` puts it back on the wall clock. Token expiry stays on the wall clock. Only when the operator enables it. | Needed only by a model whose `test e2e` suite writes `advance`; the probes never move time. |
| `H7-delivery` | optional | With `x-test-reset-token: <token>`: `POST <baseUrl>/__test/settle` answers `{ "settled", "parked": [{ "type", "destination", "error" }] }` once no listener is still owed a delivery, listing what parked since the last answer (`{ "forget": true }` forgets it); `POST <baseUrl>/__test/fail-send` makes the workflow sends named in `{ "records" }` fail until `{ "clear": true }`. Only when the operator enables it. | Needed only by a model whose `test e2e` suite writes `settle`, `toPark` or `fail send`; the probes use neither. |
| `H8-member` | optional | Serve `POST <baseUrl>/__test/member` with `x-test-reset-token: <token>`: the body `{ "user", "tenant", "role", "email" }` (`email` may be null) gives that person one active membership in that tenant with that role, replacing the role of the one they hold. Only when the operator enables it. | Needed only by a model that binds a membership and whose `test e2e` suite names a role (`as { role: … }`); the probes seat their members through the model's own invite. |

## What the gate does not need

| Not required | Why |
|---|---|
| A database URL, a migration runner, a schema in a given place | The gate reaches the server only over HTTP. |
| A test-auth header or a built-in principal | Callers are signed tokens from the gate's issuer (`H2`). |
| Seed data, or a seed entry | The gate creates every row it reads through the model's own create operations, as the principal that owns it. An aggregate no operation creates is reported as not probed, never failed. |
| Port, process or environment-variable names | The config names the base URL; a server the gate starts gets the issuer settings under the variable names the config gives. |
| Loom's runtime, Node.js, generated code | The gate is a client that runs next to the server. |

## The tokens

Every token the gate presents is an RS256 JWT from its issuer:

| Claim | Value |
|---|---|
| `iss` | the issuer URL |
| `sub` | the caller's `user.id`: a fresh UUID per principal |
| `azp` | `issuer.clientId` (default `loom-conformance`) |
| `aud`, or the claim the model's `audienceClaim:` names | `issuer.audience` (default: `issuer.clientId`) |
| `token_use` | `access`, for a model whose provider sets it (`provider: cognito`); refuse any other value |
| one per other `user` field | under the name `auth { claims: … }` maps it to, else the field's name |

Tenants and roles are claim values the gate chooses: two tenant values per run that no one else uses, and for each `requires` gate one role value that grants it and one that does not.

### Tokens for the model's own tests

`ddd conform <file> --config harness.json --suite <dir>` also runs the model's backend `test e2e` suite (a skeleton bundle's `tests/e2e`) against the server. A block's `as { role: "clerk" }` clause is a literal claim set, so the gate knows every distinct principal before the run. It mints one token per principal from the same issuer, in the form above: the claims the clause names, over the identity a block with no clause runs as (every other `user` field at its test value: the `permissions` claim holds every permission the model declares, a string claim carries its own name). The suite finds its block's token by the clause's claims as JSON, keys in code-unit order, in `E2E_PRINCIPAL_TOKENS` (a JSON map from that string to a token); a block with no clause sends `E2E_BEARER_TOKEN`. A block whose principal has no token fails with a message naming the claims. The report lists every principal minted and the claims its token carries, and the suite's failures fail the gate. A server needs nothing more for this: the tokens are the ones it already verifies.

### Members of a tenant

Where the tenancy binds a membership (`membership using …`), `currentUser.role` is not a claim: it is the role of the caller's membership row in the tenant, and a caller with none is refused. The gate seats its callers through the model's own routes, so the server needs nothing beyond them:

1. A caller the registry's create admits founds the tenant, naming a mock e-mail as `owner`.
2. The founder signs in with that e-mail, verified, and invites each caller by e-mail with a role.
3. The invitee's first request carries the same e-mail, verified, which binds the invite; the gate then checks that it bound (the caller's own-memberships feed).

The tokens of steps 2 and 3 carry `email` and `emailVerified` under their claim names (`H3`). The gate sends an invite again for a few seconds while it answers 403, for a server that writes the founder's invite after answering the create.

A model that gives no way in (a membership without `founderRole:`, a registry whose create takes no `owner`, no membership create) has its member checks reported as not probed, with the reason. A deployable that names the tenant per request (`tenant: header` or `tenant: path`) reports them as not probed too.

## Hand-written fakes

A model's port is served by a hand-written adapter, and under test that adapter talks to a fake provider. The gate and a `test e2e` block have no control channel to the fake and no switch that swaps adapters: the fake is reached through the environment (the base URL of the storage the port's adapter uses points at it, and the adapter's settings are environment variables), and a test drives it only through the application's own operations.

So a fake answers deterministically: it numbers its results in call order (`ch_1`, `ch_2`), and an effect retried with the same idempotency key answers the first number again. A test asserts those numbers on the values the application stored.

## The harness config

```json
{
  "harnessContract": 6,
  "baseUrl": "http://127.0.0.1:4000",
  "issuer": { "port": 9400, "clientId": "loom-conformance" },
  "reset": { "token": "a-secret" },
  "server": {
    "command": "./bin/server",
    "env": { "PORT": "4000", "OIDC_ISSUER": "{issuer}", "OIDC_CLIENT_ID": "{clientId}", "OIDC_AUDIENCE": "{audience}" },
    "readyPath": "/ready"
  }
}
```

- `baseUrl` (required) — where the server listens.
- `deployable` — the backend deployable the server implements; optional when the model has one.
- `issuer` — `host` and `port` the gate's issuer binds (a server started beforehand needs a fixed `port` to name it), `clientId`, `audience`.
- `reset` — `token` (and `path`, default `/__test/reset`) for `H5`.
- `server` — let the gate start the server after its issuer is up and stop it after the run. `{issuer}`, `{clientId}`, `{audience}` and `{port}` (the issuer's) in `command` and `env` values are replaced with the run's values; `readyPath` (default `/ready`) must answer 2xx once the server is up.

The JSON Schema of the config is `configSchema` in [`harness-contract.json`](harness-contract.json).

## Versioning

A change to a requirement, to the list of things not required or to the config schema is a new version. The digest of each version's text is pinned in `test/conformance/harness-contract.test.ts`, which fails on an edit made without a version bump.
