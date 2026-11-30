## Spike S11: wave-2 language step 4 (#6363 extern, #6367 webhook + `bytes`, #6368 ports)

**Answer.** Step 4 is not fully specified. There are three owner questions (below). Main already parses the binding block and the infix `extern`, and the #6364 wrapper runs. Smallest path: 8 PRs, 4 of them grammar. Checked on `main` @ `f51343a1`.

### 1. Spellings: does main parse them, and does something existing cover them?

| Rule | Example | Main today | Existing cover? |
|---|---|---|---|
| gates-only `extern` body (263) | `commandHandler H(cmd: PlaceOrder) extern: Order id { requires true }` | parses; refused by `loom.extern-handler-has-body` (RAN) | yes: the grammar already has it, so only the validator needs lifting |
| `extern` after the whole signature (262) | `commandHandler H(cmd: PlaceOrder): Order id extern { requires true }` | `Unexpected 'extern'` (RAN) | infix form above (**Q1**) |
| header `requires` on a handler | `commandHandler H(cmd: PlaceOrder) extern: Order id requires true;` | parses; refused, `callable-sites.ts` gives handlers `clauses: []` (RAN) | the body form |
| UI hatch without `from` (279) | `component RiskBadge(score: int) extern` | `from` is mandatory in `Component`/`UiFunction` (READ) | no: grammar |
| route binding (352) | `route POST "/hooks/stripe" send Billing.StripeEvent { payload: raw body, signature: header "Stripe-Signature" }` | parses; `loom.route-send-binding-unsupported`, header-only too (RAN) | yes |
| `bytes(max: N)` (483) | `command StripeEvent { payload: bytes(max: 65536) }` | parse error at `(`; plain `bytes` gives "Unknown type" (RAN). `TypeAtom` has no type arguments (READ) | no: NEW grammar |
| `as tenant o { … }` (404/460) | `commandHandler OnStripe(cmd: StripeEvent) { requires true  as tenant o { … } }` | `Expecting '}' but found 'as'` (RAN). It is #6372's grammar, not step 4 | — |
| `port` / `adapter … extern { use:, config {} }` / `adapters:` (272, 290, 461) | `port Payments { effect charge(amount: money): string }` | `Expecting '}' but found 'port'` (RAN) | no: NEW grammar; `restApi` verbs stay (276) |
| effect in a query handler is an error (371) | `queryHandler PeekH(q: Peek): string { pay.post("/charges", { code: q.code }) … }` | **suggestion only**, 0 errors (RAN) | validator only |

### 2. Behaviour on main (node, booted on local Postgres)

- **Extern handler (RAN).** Generate refuses while the implementation file is missing; `scaffold` writes it; the stub answers 501 `problem.not-implemented`. Implemented: the write commits. A throw answers 500 and the row rolls back. The wrapper keeps an empty gate slot, so no gate is rendered.
- **Raw body (RAN).** `application/octet-stream` answers 415; headers never reach the handler.
- **Tenant selection (RAN/READ).** Not modellable: no `as tenant`, no anonymous routes (#6377 open: `requires true` is a no-op), and the `ignoring` payload lookup (#6373) is in progress.
- **Signature verification (READ).** The stdlib has no HMAC or hash.
- **Idempotency (READ).** No `effectKey` (#6391).
- **Outside call (RAN).** A `restApi` call to a dead host answers 500 `problem.internal`, not 502.

### 3. Shipped models touched (RAN, grep over 610 `.ddd` files plus `.ts` inline models)

- **Handler position:** 1 model (`extern-handlers.ddd`, 3 uses), plus 70 inline uses in 34 test files. The 13 `extern` operations in 9 models are unaffected (none has a return type).
- **UI without `from`:** 2 models (showcase, extern-showcase; 3 uses), plus 130 inline uses in 63 files.
- **Binding, `bytes`, `port`:** 0 models. Two outside-call ops become ports in the rewrite window (285). The 12 `kind: api` resources in 10 models stay.
- **Effect-in-query error:** count unmeasured.

### Contradictions

1. **Row 262 vs the code.** Row 262 says "after the whole signature". The grammar and `callable-sites.ts` comments instead name the infix after the parameter list (the `Operation` spelling) as the one spelling.
2. **Row 267 and row 297 vs D-HATCH-CONTRACT.** Row 267 puts the query bus, tenant, log, ports and resources in `ctx`, and row 297 adds `ctx.idempotencyKey`. D-HATCH-CONTRACT says `ctx` has "exactly three members".
3. **Row 460 vs row 263.** Row 460 owes a hint when "the scope opens before any verification step". But nothing in Loom can verify a signature, and an `extern` body may hold only gates (263), so it cannot hold `as tenant`.
4. **Row 377 vs #6367's acceptance.** Row 377 applies the size rule to outbox rows and run payloads. Those land with #6245 and #6388 (later waves), so #6367's "every path that persists it" cannot be proved in wave 2.
5. **#6367's "Needs".** It lists only #6377. It also needs #6372 (`as tenant`) and #6373 (`ignoring`).
6. **The proofs vs #6675.** The "Proved when" lines of #6367 (signature verified) and #6368 (fake adapter) need runtime hand-written code, which corpus fixtures cannot supply (#6675).

### Owner questions

- **Q1 — where `extern` goes on a handler.** Today `commandHandler H(cmd: C) extern: R { requires true }` parses and only the validator refuses it. Options:
  - **(A)** keep the infix, which is the `Operation` spelling;
  - **(B)** move `extern` after the return type on every callable;
  - **(C)** accept both.

  **Recommend A**: no grammar change, and the #6363 language part becomes a validator PR.
- **Q2 — how a webhook verifies its signature.** The model is `commandHandler OnStripe(cmd: StripeEvent) extern;` behind the route above. Today nothing can verify a signature (no HMAC in the stdlib). Options:
  - **(A)** the `extern` handler verifies and only `ctx.emit`s a `crossTenant` event; a Loom reaction does `as tenant o { … }`, which is row 460's documented hand-off. The hint becomes "a Loom body behind an anonymous route opens `as tenant`";
  - **(B)** a stdlib `hmacSha256(key, bytes)` usable in `requires`;
  - **(C)** `ctx` gains a tenant scope.

  **Recommend A**: it adds no surface.
- **Q3 — how the fixtures supply code.** Options:
  - **(A)** fix #6675 so a fixture ships per-backend implementation files;
  - **(B)** use Loom fakes (row 273), which cover ports only.

  **Recommend A**, landed before #6367's train.

### PR order (each ≤ 1 day; one grammar PR at a time repo-wide)

1. **#6363a, validator and plan.** Gates-only body on `extern` handlers fills `handlerHatch.gates`; admit `T or E` on `extern` handlers; catalog entries and firing fixtures. Output byte-identical.
2. **#6363b, train (5 backends).** Real gates, and a declared error answers its status and rolls back.
3. **#6363c, grammar.** `extern` without `from`, a derived path, refused when missing. Then the 7-frontend train.
4. **#6367a, grammar and plan.** `bytes(max: N)`, the binding plan fact, OpenAPI `application/octet-stream`. Lift the refusal for header→`string` now.
5. **#6367b, train.** Binding, base64 wire, edge size check. Storage (phase 2) waits for #6245 and #6388.
6. **#6367c, validator.** The row-460 hint and the forged-account attack test, after #6372, #6377 and #6675.
7. **ReadPort rename.** Byte-identical.
8. **#6368a, grammar and plan.** `port`, `adapter`, `adapters:`, `portContract` / `portBinding` / `bodyPorts` / `outsideCallClass` with censuses, and the row-371 error. Runtime in wave 4.

**What each backend's wrapper needs:**
- **all five:** the gate step rendered from real IR, and the declared-error answer;
- **Java:** a read-only unit of work for queries (#6726);
- **Elixir:** a void handler answers 204 (#6731), and a raw-body reader that runs before `Plug.Parsers`;
- **.NET:** `EnableBuffering`;
- **Spring:** `byte[]` binding;
- **FastAPI:** `request.body()`;
- **Hono:** `arrayBuffer()`.

### Exposures on main (not filed)

- **E1 (RAN).** An `extern` handler cannot return `T or E` (`src/language/validators/unions.ts:57`), yet the message lists a commandHandler return as admitted. D-HATCH-CONTRACT's "a declared error keeps nothing" cannot be written in a model.
- **E2 (RAN).** An effect in a query handler is only a suggestion, against row 371.
- **E3 (RAN).** A header-only binding is refused with "needs `bytes`".
- **E4 (RAN).** Node stub naming: the text says `src/application/…`, the file is `application/…`, and a handler named `XHandler` gets the file `x-handler-handler-impl.ts`.
- **E5 (RAN).** A query handler's `ctx` carries `emit`.
- **E6 (RAN).** A failed outside call answers 500, not 502.

---
_Generated by [Claude Code](https://claude.ai/code)_
