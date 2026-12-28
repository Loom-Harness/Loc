# D-FRONTEND-CONTRACT — a frontend target emits from the Frontend Contract, an allowlisted projection of the UI and the exposed wire surface

**Reference:** none — tooling artefact for frontend emitters (ddd emit-frontend-contract)

**Status:** owner rulings, 2026-11-13 (the wire source and the four borderline
derivations); the contract's shape follows from them.

**Decision.** `src/ir/contract/` builds the Frontend Contract
(`buildFrontendContract`), and `ddd emit-frontend-contract <file.ddd>` writes it
as JSON on stdout. It has two halves:

- **UI:** the system's `ui`s, root components and layouts, with every page
  body, action, store and derived expression resolved (`refKind`,
  `receiverType` / `memberType`, `callKind`). Types are nominal, so a type edge
  names a wire record instead of embedding a domain node.
- **Wire:** the exposed API — the operations of every context an `api`
  exposes, one response record per exposed aggregate and part, the declared
  `command` / `query` / `error` / `payload` records with the paged and union
  carriers, the events an exposed context declares or a UI notification
  names, the workflows a client starts or observes (start body, the created
  record's route segment when the start answers its id, the instance row) and
  the projections it reads (one row or a list, the row fields), and the value
  objects (fields, derived members, wire-validated invariants) and enums the
  contract names or an exposed context declares.

**Built by allowlist.** Every reachable IR type has a spec in
`src/ir/contract/` naming each of its fields as kept, projected, dropped or
denied. The spec types are mapped over the IR types, so a field added to one
fails to compile until it is classified; a field present at runtime that no
spec names stops the build. Denied fields and kinds are the ones whose presence
means a domain fact would ship: a repository read, an `exists` read, a
capability filter, a domain-service, workflow-helper, private-operation or
service-to-service call, a mask-write gate, provenance capture, a domain
`emit`. Source origins are dropped. The result is JSON-exact: it equals its own
`JSON.parse(JSON.stringify(…))`.

**The wire half reads through `declaredResponseFor`.** Response records come
from `contractResponsesFor` (`src/ir/util/declared-response.ts`), which returns
the declared `<Entity>Response` records of an aggregate and its parts as
`declaredResponseFor` gives them, each field carrying its aggregate's mask. The
derived wire shape is never read: no contract module names a `wireFieldsFor*`
helper, `test/ir/contract/frontend-contract-census.test.ts` enforces it, and a
declared record states the `id` every backend serializes first. An aggregate
whose context declares no response record is not exposed over a declared
contract and is absent. Request shapes are the declared `command` / `query`
records; no derived create-input or operation-input shape ships, and the
synthesized `<Agg>Wire` record (a restatement of the derived shape) is left out.

**The host rides beside the contract, not in it.** What a target needs about
the deployable it emits for (port, design pack, theme, source locale, the
target's port, the apis it reads through, the `auth: ui` guard, whether the
target serves the realtime wire, the stream credential and the event types the
deployable's contexts broadcast there) is a `FrontendHost`
(`src/ir/contract/host.ts`). The auth guard and the realtime wire are decided
there once, so every frontend target renders them and never re-derives them
(`test/system/frontend-host-census.test.ts`). Realtime is a
host fact, not a contract one: the broadcast set is the deployable's own
contexts', and a system may serve several frontends over different backends.

**Operations and finds carry their decisions.** A contract operation carries
the facts a client needs about the domain operation behind it — its name,
whether the backend guards the write on the row version (`ifMatch`), and which
body params a merge-patch form may omit (`optionalParams`) — and a find carries
the `{api, path}` routes that serve it. A client keeps the first route on an api
its host reads through (`clientFinds`, `src/generator/_frontend/contract.ts`),
which is the route the target backend mounts.

**Workflows and projections are decided once.** Which workflows a client
starts or observes and which projections it reads, with their shapes, are
contract facts; every frontend's workflows and projections api module renders
them (`clientWorkflows` / `clientProjections`) and none re-derives them from the
domain IR (`test/system/frontend-workflow-projection-census.test.ts`).

**A request is its declared command record.** A `create` names the declared
command record its body is (`request`, found by `declaredCreateCommandFor` in
`src/ir/util/declared-request.ts`): `Create<Agg>`, or for an
event-sourced aggregate its first `create` action's `<Verb><Agg>`, whose
fields are that action's params and never the folded state. A record field
keeps its default, which a create form seeds or fetches from the server. A
`create` or `operation` carries the invariants a client validates its body
against: the aggregate's invariants (and an operation's preconditions) that read
only the request's fields (`classifyForWire`).

**Masks ship as a flag.** A masked response field carries `maskable: true`. The
`mask unless` predicate and the mask-members analysis stay server-side. An
operation names the masked fields it always writes (`maskedWrites`), without
saying who may read them: a client hides its trigger where the record it loaded
answers one of them `null`.

**Which derivations are shared.** `invariant-classify`, `wire-policy` and
`wire-projection` are shared read helpers; `wire-projection` (the access
filters and the create/update input derivations) is internal-only and never
part of a published contract package's API. `mask-members` is
server-only.

**No build pass in a frontend's reach.** A contract-built frontend's entry
reaches none of the passes that build the enriched model (`src/ir/lower/`,
`src/ir/enrich/`, `src/ir/validate/`) through its value imports, by any route:
the check walks the entry's whole value closure, so a relay through
`src/ir/util/` or `src/ir/plan/` is a finding that names its import chain.

**Why an allowlist, not a pruned clone.** Types erase on serialization, so the
only protection the contract has is what its bytes contain. A pruned clone
ships every field nobody remembered to prune, including back-links into the
pruned subtrees; an allowlist ships only what someone added on purpose.

**React, Vue, Svelte, Angular, Feliz and Flutter generate from the contract alone.** Each has one entry,
`generate<Framework>FromContract(contract, host, options)`
(`src/generator/<framework>/from-contract.ts`), that everything it emits goes
through: the api modules, the pages and components,
the page objects, the app shell, the locale catalogs and the usage-gated
runtimes. It reads the contract and the `FrontendHost`; the enriched-side
`generate<Framework>ForContexts` only builds the host and, under `--sourcemap`, the
construct-id → source-origin sidecar the contract does not carry (origins name
local files). The shared layers the frontends render through answer from
contract-built models — `walkerModelOfContract`, `frontendAggregatesOfContract`,
the contract-built workflows-module scope, page names, workflow page objects,
value-object index and usage flags. Each is held equal over every tracked model,
multi-file graphs included, to an enriched builder that is a test oracle
(`test/_helpers/`), not a production path. The contract's ui half is JSON-exact,
so each reads it through `contractUiOf`, which restores a positional argument's
`undefined` name slot.

**LiveView is a server-side target and walks the enriched model.** Its pages
render inside the backend that owns the domain, so they read the bounded
contexts directly through `walkerModelOf` (`_walker/walker-model-enriched.ts`),
the one enriched walker model in `src/`; no contract-built frontend imports it.

**Enforced by:** `test/ir/contract/frontend-contract-census.test.ts`, `test/system/frontend-host-census.test.ts`, `test/system/frontend-contract-layering.test.ts`, `test/ir/contract/frontend-contract-gate.test.ts`, `test/ir/contract/frontend-contract-corpus.test.ts`, `test/generator/_walker/walker-model-equivalence.test.ts`, `test/generator/_frontend/aggregate-model-equivalence.test.ts`, `test/generator/_frontend/frontend-scope-equivalence.test.ts`, `test/system/walker-model-census.test.ts`, `test/system/frontend-aggregate-census.test.ts`
