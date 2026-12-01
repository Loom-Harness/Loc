## Spike S24: can a Loom model specify and guard a backend Loom did not generate?

Base: `main` @ `5d5fde10`. Branch `spike/s24-outside-stack-proof` (not for merge): `spike/s24/` holds the model, the form-A bundle, the plan-fact dump, the gate (`gate/run-gate.sh`, `gate/probes.mjs`), the planting scripts, the oracle differential, and this report. The two Go servers the agents wrote are not committed. They live in the session scratchpad and are summarised below. **RAN** = executed here; **READ** = from code or issue text; **GUESS** = estimate.

**Answer: yes, for the rules visible over HTTP.** From the bundle alone, a Sonnet agent wrote a Go backend in about 3 minutes and 127k tokens. It passed the model's tests and all 36 tenant, authorization and rule probes on the first gate run (RAN). Every planted defect was caught, and each failure named the model rule it broke (RAN, 10 plants over two backends). The model's own `test e2e` block caught only the invariant plants (2 of 7 kinds on Go, 1 of 3 on node). The probes caught all 10. A run without the briefs also passed the gate (RAN), but diverged from the reference on 6 of 17 contract edges the gate does not check. My hand-written brief caused 1 of run 1's 3 divergences, which shows briefs have to be rendered, not written.

### 1. The model
No corpus fixture has tenancy, a `requires` gate and an invariant together (RAN grep over 463 files; tenancy fixtures with a wire golden: 11, none with `requires`). So I took `tenancy-owned` (wire golden, used by S15) and made a minimal overlay, `spike/s24/model.ddd`:

```ddd
user { id: guid  tenantId: string  role: string }
aggregate Invoice with tenantOwned, crudish {
  number: string
  amountDue: int
  invariant amountNotNegative: amountDue >= 0
  operation writeOff() requires currentUser.role == "agent" { amountDue := 0 }
  …
```

Three `expect` lines were added to its `test e2e` block. The overlay validates (0 errors) and its e2e passes on the generated node backend (RAN). The compiler warns `loom.update-gate-suggestion`: `crudish`'s `update` can set `amountDue` and skip `writeOff`'s gate. That is a real modelling hole the validator already names, and the gate cannot see it, because the model allows it.

### 2. The form-A bundle (`spike/s24/bundle/`, 114 KB)
| File | Source | Note |
|---|---|---|
| `model.ddd` | the overlay | |
| `openapi.json` | PR #6816's renderer (`claude/6683-openapi-renderer`, unmerged), RAN | 3.1.0, 26 operations. Carries shapes and statuses only: no tenancy, no `requires`, no invariant (`amountDue` minimum is −2³¹), `403` on every operation, `bearerAuth` JWT while the test mode is `x-dev-claims`, and an unexplained `x-org-context` header on every operation |
| `migrations/…core_initial.sql` | `generate system` | |
| `messages.en.json` | `generate system` | the only place the invariant's key appears |
| `e2e/` | the lowered vitest+fetch suite | unchanged |
| `BRIEFS.md` | **hand-written** from `entrySurface` (dumped by `spike/s24/surface.test.ts`) | |
| `HARNESS.md` | hand-written | see §6 |

**Plan facts the briefs needed:**
- Present in `entrySurface`: the route, the principal, the tenancy stance (`tenantOwned` / `crossTenant` / `registry` / `callerTenant`), the rows read and written, the ladder (`authn → requires → load → version`), and the `requires` predicate.
- Missing (taken from the model text or the node backend's behaviour):
  1. **Invariants**: they are on no rung. When they run (at save, on every write) and their error shape (`problem.field-invalid`, `errors[].code = Billing.Invoice.rule.amountNotNegative`).
  2. **Reference admission**: a `Payment.invoice` must be visible to the caller, else 422 `problem.dangling-reference`. `ref-scope.ts` decides this, but `entrySurface` does not carry it.
  3. **The registry self-scope rule** (`id::text == tenantId`): only the stance name is a fact.
  4. **What the `version` rung means**: `If-Match` is optional, 409 `problem.version-conflict`, 400 on a malformed header, `ETag` on read.
  5. **Merge-patch `update`** (RS-47): absent fields are kept. **I got this wrong in the brief** ("both required"), and the agent that read the brief inherited the error (§4).
  6. **`x-org-context`**: the operating-scope switch `organizationContext` reads. It is in the OpenAPI document and nowhere else.
  7. **The problem `code` catalogue**: `ProblemDetails.code` is a free string in the OpenAPI document.

### 3. The agent builds (Sonnet, Go, `net/http` + pgx; RAN)
Go was chosen because Loom emits nothing near it (#6051), its toolchain was in the container, and an agent cannot borrow Hono idioms there.

| | run 1: full bundle | run 2: no `BRIEFS.md` |
|---|---|---|
| Tokens / tool calls / wall time | 126,934 / 9 / 3.2 min | 136,344 / 10 / 3.7 min |
| Own e2e runs to green | 2 (one type bug) | 4 (2 lost to a pgx version that needed Go 1.25, plus interference from run 1 in a shared `/tmp` log) |
| Gate feedback rounds needed | **0**: 36/36 on the first gate run | **0**: 36/36 |
| Size | `main.go` about 700 lines | one `main.go` |
| Divergences from the node oracle (`gate/oracle-diff.mjs`, 17 contract edges) | 3 | 6 |

The oracle diff (RAN). An entry such as `405 —` means the same status with no problem `code`:

| Case | node | run 1 | run 2 |
|---|---|---|---|
| `update` with `amountDue` absent | 204 (merge) | **422** (my brief's error) | = |
| `update` with a stale `If-Match` | 409 `version-conflict` | = | **204** |
| `update` with a malformed `If-Match` | 400 | = | **204** |
| `GET` by id sends `ETag` | yes | = | **no** |
| delete of a referenced invoice | 409 `referenced-in-use` | = | 409 `problem.conflict` |
| `PATCH` on a collection / unknown route | 405 / 404 with `code` | 405 / 404 with no `code` | same as run 1 |

The other 11 cases agree: validation 422s, 415, paging and the int32 bound.

Both agents listed what the bundle left open. Both asked about `x-org-context` and ignored it. Both had to guess where body validation sits on the ladder, whether a malformed path id answers 404 or 422, what sort order a list has, and whether a non-string claim is allowed. Run 2 (no briefs) inferred the tenant floor, reference admission, the registry self-scope and the ladder order from the model plus the e2e alone. It missed only the optimistic-concurrency convention, which the model never states.

### 4. The planted-defect table (RAN)
Gate = the model's e2e (tier a) + `probes.mjs` (tier b, 36 probes hand-derived from `entrySurface`, each tagged with the rule it judges, each group on a fresh reset + seed).

| Backend | Plant | e2e (tier a) | Probes (tier b) | Names the rule? |
|---|---|---|---|---|
| Go run 1 | tenant floor dropped in the shared read path | pass (missed) | **caught**, 16 fail | yes: `tenancy: Invoice tenantOwned …`, `tenancy: Payment tenantOwned`, `P-9` |
| Go run 1 | floor dropped on the declared criterion read only (`by_number`) | missed | **caught**, 1 fail | yes |
| Go run 1 | floor dropped on reference admission only | missed | **caught**, 3 fail (create, relink, workflow) | yes: `Payment.invoice references only the caller's Invoice rows` |
| Go run 1 | `requires` check removed | missed | **caught**, 3 fail | yes: `requires: Invoice.writeOff requires currentUser.role == "agent"` |
| Go run 1 | `requires` moved after the load (leaks existence) | missed | **caught**, 1 fail (ladder-order probe) | yes |
| Go run 1 | invariant skipped everywhere | **caught**: `promise resolved "undefined" instead of rejecting` | **caught**, 4 fail | e2e: no. Probes: yes, `invariant: Invoice.amountNotNegative` |
| Go run 1 | invariant skipped on `update` only | **caught** (same message) | **caught**, 2 fail | e2e: no. Probes: yes |
| node (control) | Invoice floor dropped in `read-scopes.ts` | missed | **caught**, 15 fail (incl. reference admission and the workflow) | yes |
| node | `requires` removed | missed | **caught**, 3 fail | yes |
| node | invariant removed (wire refine + domain) | **caught** (`promise resolved "undefined"`) | **caught**, 4 fail | e2e no, probes yes |
| node, clean | — | pass | 36/36 | — |

What the plants show:
- **The model's `test e2e` blocks are single-principal.** They cannot see a tenant or authorization defect: 0 of 5 such plants on Go. Every tenant and `requires` catch came from probes derived from the plan facts. That confirms S15's design for #6380.
- **The probes are only as complete as the facts.** Reference admission and the ladder order were caught only because I added probes for them by hand. `entrySurface` does not say "this create admits a reference", so S15's generator would not have produced the reference-admission cases.
- **The probes say nothing about a convention the model does not state.** Run 2 has no optimistic concurrency and passes 36/36.

### 5. The control
The generated node backend passes the e2e and 36/36 probes (RAN). The same plants are caught the same way. In the Hono backend a dropped floor also leaks through reference admission, because there the admission reuses the read scope. In the Go backend it did not, because the two paths are separate. The same rule breaks along different seams in different stacks, so a probe per entry kind, not per suspected seam, is the right unit.

### 6. The harness contract
Everything the gate assumed beyond HTTP:

| # | Assumption | Measured / guessed | Weight for a foreign team |
|---|---|---|---|
| 1 | Base URL / `PORT`; `GET /ready` → 200 when up | RAN | trivial |
| 2 | The server applies the migration SQL at boot, idempotently, on a `DATABASE_URL` the gate supplies | RAN (both agents did it: advisory lock + ledger table) | light. Real teams already own their migrations; the gate should accept "schema in place" instead |
| 3 | `POST /__test/reset` + `x-test-reset-token`, gated by `TEST_RESET=1` + `TEST_RESET_TOKEN`; 403 on a wrong token; truncates every table back to migrated (+ seeded) | RAN. 12 resets per probe run | light (about 30 lines in Go). Its semantics need stating once seeds exist |
| 4 | Test auth: `DEV_AUTH=1` + `x-dev-claims` = base64 JSON of the `user` fields; header absent → a built-in **admin** principal; a `null` tenancy/role claim → 401; undecodable → 400 | RAN | light to write, but it is an **auth bypass** a team must ship behind a flag. The OpenAPI document declares JWT instead. Heaviest item politically (§8 Q1) |
| 5 | Four principals: tenant A with the granting role, tenant A with a non-granting role, tenant B with the granting role, a null-tenant one. The role values come from the `requires` literal (`"agent"`) plus a value nothing grants (`"visitor"`) | RAN, hand-derived | none for the team. For the generator: a role value must be derivable from each gate expression (one that grants, one that does not) |
| 6 | Seeding only through the API, as principal A. Every probed aggregate needs a public create | RAN | none here. A model whose rows only a workflow or an event creates needs a seed hook (not run) |
| 7 | Ids are server-generated UUIDs; probes use an absent but well-formed UUID; registry rows compare `id::text` to the claim | RAN | trivial |
| 8 | Refusals are `application/problem+json`; the gate reads `code` (`problem.not-found` for P-9 equality) | RAN | light. Which codes are binding is §8 Q3 |
| 9 | `x-org-context` operating-scope header (node honours it; 403 outside scope) | RAN, probed only for escape | unknown to both agents. Must be in the contract or out of the OpenAPI document |
| 10 | Node 22+ and `npm install` (vitest) to run tier a | RAN | a foreign CI needs Node. A standalone runner should embed it |
| 11 | Loopback base for reset (the emitted suite refuses reset on a non-loopback host) | READ | blocks running the gate against a remote preview environment. Needs an explicit override for the gate |

**Verdict on weight (measured for an agent, guessed for a human team).** For an agent the contract is light: both agents implemented items 1–8 from `HARNESS.md` without a single gate round. GUESS: for a human team, half a day. The real cost is item 4. A test-auth bypass in production code is something a security review will refuse. So the gate should mint tokens from an issuer it controls (`OIDC_ISSUER`, as the OIDC runners already do), with `x-dev-claims` as the zero-setup fallback.

### 7. What must exist before M2 is cut into packets
1. **A corpus fixture with tenancy + `requires` + an invariant + a wire golden.** None exists. This overlay is a candidate.
2. **The missing plan facts**, so briefs and probes are rendered rather than written:
   - invariants and save preconditions on the ladder (a `save` rung);
   - reference admission per entry (from `ref-scope.ts`);
   - merge-patch vs replace per `update`;
   - the meaning of the `version` rung;
   - the registry self-scope predicate;
   - the `x-org-context` switch.

   The §4 brief error is the evidence that a hand-written brief drifts on its first use.
3. **The probe generator (#6380a) over those facts**, labelling every case with its rule. Two probe kinds it must produce that S15's prototype does not: ladder order (`requires` before load, on an absent id) and reference admission across tenants.
4. **`HARNESS.md` as a published, versioned contract** (#6686), with the issuer-based credential path.
5. **e2e failures naming the construct** (from #6680): an invariant regression still reads `promise resolved "undefined"`.
6. **An oracle tier with a binding list**: what of node's behaviour beyond the model is contract (§8 Q3). Without it, run 2 conforms and is still incompatible with a client written against node.
7. **A standalone runner** that takes the bundle, a base URL, a reset token and an issuer, with no generated backend and no `npm install` in the customer's repo.

### 8. Owner questions
**Q1: credentials for the gate.**
```ddd
user { id: guid  tenantId: string  role: string }
tenancy by user.tenantId of Organization
deployable d { platform: node  contexts: [Billing, Accounts]  serves: BillingApi  auth: required }
```
Today: with no `auth { oidc … }`, test principals are forged with `x-dev-claims` (base64 JSON). With no header, the caller is a built-in admin. The OpenAPI document declares `bearerAuth` JWT. A foreign server must implement the forgery hook to be testable.
Options: (a) the gate runs a mock OIDC issuer and the server trusts `OIDC_ISSUER`; (b) `x-dev-claims` only; (c) both, issuer first. **Recommend (c):** the issuer is what a security review accepts, and `x-dev-claims` keeps the zero-setup path for a first run.

**Q2: should the contract carry the model's rules?**
```ddd
aggregate Invoice with tenantOwned, crudish {
  amountDue: int
  invariant amountNotNegative: amountDue >= 0
}
```
Today the OpenAPI document says `amountDue` is any int32. The rule exists only as a key in `messages.en.json` and in the 422 body. Tenancy and `requires` appear nowhere in the contract, and `403` is listed on all 26 operations.
**Recommend:** an `x-loom` extension per operation (rule keys with pointers, the tenancy stance, the `requires` gates, `403` only where a gate exists), rendered from the same plan facts as the briefs. Do not translate rules into JSON-Schema keywords: only some are expressible, and a half-translated rule misleads.

**Q3: which behaviour beyond the model is binding?**
```ddd
aggregate Invoice with tenantOwned, crudish { number: string  amountDue: int }
```
Today node answers every write with `If-Match` checking (409/400) and every read with an `ETag`. `update` is merge-patch, and every refusal carries a problem `code`. None of this is in the model or the e2e. Run 2 omitted concurrency entirely and passed the gate.
Options: (a) binding, checked in an oracle tier (#6686's tier b); (b) non-binding conventions, reported only. **Recommend (a) for concurrency and merge-patch** (clients depend on them), **(b) for problem `code` on framework faults** (405 / 404 no-route).

**Q4: `x-org-context` in a foreign server.**
```ddd
tenancy by user.tenantId of Organization
```
Today every system with tenancy serves an `x-org-context` operating-scope switch (node: 403 outside the caller's scope). The OpenAPI document declares it on every operation, and neither the model nor any brief explains it. Both agents ignored it, which is safe but is a different answer (200 where node gives 403).
**Recommend:** make it part of the tenancy brief and the probe set (an escape probe ships in `probes.mjs`). Declare it in the OpenAPI document only for systems whose model reads `organizationContext`.

**Q5: the M2 exit model.**
```ddd
operation writeOff() requires currentUser.role == "agent" { amountDue := 0 }
```
Today no corpus fixture carries tenancy, a `requires` gate and an invariant together.
**Recommend:** land `spike/s24/model.ddd` (plus a workflow and sign-in) as the corpus fixture M2's exit names, with its wire golden, before the probe generator packet.

### Not covered
- OIDC credentials. The agents implemented only dev-claims.
- Masked fields (`mask unless`).
- Workflows beyond one stateless start.
- Events and the outbox; seeds.
- A model change after the first build.
- A human team.
- One stack only (Go), one model, one sample per arm (n = 1).

### Filed
None. Nothing I hit was a defect on `main`: the OpenAPI gaps are on an unmerged PR and are design questions (Q2, Q4); the dev-stub admin default is S15's open Q1.


**Harness note (RAN, my own tooling):** `pkill -f` on a server command line killed my own harness shells whose command text contained the same words, and two agents sharing `/tmp` saw each other's logs. A gate runner must own its processes by pid or port, and give each run its own temp space.
