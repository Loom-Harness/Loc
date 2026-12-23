# Dynamic workflow engine: what to build

Users draw flows at run time; the engine runs them. A server with an HTTP API, backed by Postgres.

## Drawing
- A **flow** has a name, an integer version and a status: Draft, Published, Retired. (name, version) is unique.
- A **step** belongs to a flow and has a key unique in it, and a kind: Start, Action, Approval, Delay, Join, End. An Action, and only an Action, names an `action`. An Approval, and only an Approval, names an `approver` role. `limit` is in minutes: how long a Delay waits (required there), or the time limit of an Action or Approval (optional).
- A **link** goes from one step key to another in the same flow, at most one per pair, with zero or more conditions that must all hold. A condition compares a variable (Eq, Ne, Gt, Lt) with a text or a number.
- Designers may add steps and links only while the flow is a draft.
- **Publish** checks: fewer than 500 steps and links; exactly one Start; at least one End; every link's keys name steps of the flow; Start and nothing else has no way in; End and nothing else has no way out. A failed check answers 422.
- **Copy** creates a new draft (same name, given version) with all steps and links, atomically, and answers its id. A published flow never changes.

## Running
- Starting a run needs a published flow and optional input variables (name plus text and/or number).
- Entering a step creates a **task**. Start, Join and End pass by themselves. An Action is handed to an outside worker, which later calls finish with output variables. An Approval waits for someone with the approver role. A Delay passes when its time is up; an Action or Approval past its limit times out.
- When a task is done, every outgoing link whose conditions hold is followed. The newest value of a variable wins; inputs are the oldest. A condition on a variable with no value does not hold.
- A Join opens once every step with a link into it has arrived; one branch arriving twice (a loop) counts once. After it opens, its arrivals are cleared.
- A run ends when no task is open: Completed if an End was reached and no join is left half met, otherwise Failed with reason "no step could follow". A rejection or timeout fails the run at once ("rejected" / "timed out"). Anyone signed in may cancel a running run. When a run ends, its waiting tasks become Dropped and no more links are followed.
- A task that is no longer waiting refuses finish/approve/reject with 409. A task dropped before its work was started must not be started.

## Who may do what
Permissions: `automation.flowsDesign` (all drawing), `automation.runsStart`, `automation.tasksWork` (finish). The roles designer, worker, manager and member carry permissions: designer = flowsDesign + runsStart, worker = tasksWork, manager and member = runsStart. Reads need only a signed-in user. Refusals answer 403.
Development login: the header `x-dev-claims` is base64 JSON `{id, role, permissions?}`; permissions follow from the role when absent.

## Operational guarantees (these are requirements, not suggestions)
1. Several server replicas share one database. Branches of one run may finish at the same instant on different replicas: a join must open exactly once and no update may be lost.
2. A replica may be killed at any moment. Work that was accepted (a 2xx answer) must still be carried through by the others, or after a restart.
3. The outside worker is told to start through an adapter interface: `start(taskId, action, { idempotencyKey })`. It is called outside the request, within 10 seconds, retried with backoff on failure, at least once, with a stable key. After 5 failed attempts the delivery is parked, not lost, and can be listed, retried and discarded over the API by an operator.
4. Delays and time limits fire once across replicas, within about a minute.
5. The schema is created by versioned migrations at boot. Two replicas may boot together.
6. Requests are validated; errors are RFC 9457 problem JSON; `openapi.json` describes the API.
7. Structured JSON logs with a request id; `/health`, `/ready` and Prometheus `/metrics`; security headers; graceful shutdown.
8. A simple in-memory fake adapter that counts starts; `GET /api/actions-started` returns the count.

## Contract
`openapi.json` holds the routes and wire shapes the tests rely on. The operator API of guarantee 3 is not in it: `GET /api/dead_letters`, `POST /api/dead_letters/{id}/retry`, `POST /api/dead_letters/{id}/discard`. The auth, history and other extras in it that this text does not mention are not needed. `FlowEngine.e2e.test.ts` and `load.mjs` are the acceptance checks.

Test hooks, enabled only by `TEST_RESET=1` plus `TEST_RESET_TOKEN`, checked against the `x-test-reset-token` header:
`POST /__test/reset` empties the data; `POST /__test/clock` `{ms}` moves the server's clock forward and fires what became due, `{reset:true}` puts it back; `POST /__test/settle` waits until no delivery is pending and answers `{settled:true, parked:[{type,destination,error}]}`, `{forget:true}` drops the parked list.
