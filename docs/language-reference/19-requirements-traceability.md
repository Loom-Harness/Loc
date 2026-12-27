# 19. Requirements & traceability

Three analytical artefacts sit *above* the domain model and reference it **one-directionally** — the generated code stays clean (no `implements` back-links): a `requirement` is a work item with an optional `parent` hierarchy, a `solution` is the design rationale that `entitles` the code symbols it legitimises, and a `testCase` `verifies` a requirement and `covers` the code it exercises. Executable `test`s back-link to a test case, completing the chain `Requirement → Solution → TestCase → test → Code`. Reach for this chapter to spec *why* the model looks the way it does and to gate a build on whether each requirement's tests actually passed.

> **Grammar:** `Requirement`, `RequirementProp`, `RequirementPropKey`, `Solution`, `TestCase`, `TraceId`, `Targetable`, `QualifiedName` · **Validators:** `checkRequirement` (`src/language/validators/traceability.ts` — plain errors, no `loom.*` code) · **Artefacts:** `src/system/traceability.ts`, `src/verify/` · **Docs:** [`../traceability.md`](../traceability.md), [`../verify.md`](../verify.md), [Testing](18-testing.md)

These are platform-neutral derived artefacts under `docs/` — `requirement` / `solution` / `testCase` emit no backend or frontend code, only the derived views under `<out>/docs/`. So every example below is plain output (no platform tabs). Everything was generated from one scratch system via `node bin/cli.js generate system trace.ddd -o out` and `node bin/cli.js verify trace.ddd --results results.json --out out` (re-run 2026-09-03; the excerpts are verbatim). The full source:

```ddd
requirement US-001 {
  type: UserStory
  title: "User can log in"
  status: InProgress
  priority: 1
}

requirement AC-001 parent US-001 {
  type: AcceptanceCriteria
  title: "Valid credentials grant access"
}

system Shop {
  subdomain Identity {
    context Auth has handlers {
      aggregate LoginSession is optimisticallyConcurrent {
        reference: string
        attempts: int
        operation start() { attempts := attempts + 1 }
        test "successful login" verifies TC-001 {
          let s = LoginSession.create(reference: "r-1", attempts: 0)
          s.start()
          expect(s.attempts).toBe(1)
        }
      }
    }
  }
  api AuthApi has routes(of: Identity)
  storage primarySql { type: postgres }
  resource authState { for: Auth  kind: state  use: primarySql }
  deployable apiNode {
    platform: node
    contexts: [Auth]
    dataSources: [authState]
    serves: AuthApi
  }
}

solution SOL-001 for US-001 {
  title: "Login handled by the LoginSession aggregate"
  entitles: [
    Identity.Auth.LoginSession.start,
    apiNode
  ]
}

testCase TC-001 verifies AC-001 {
  title: "Successful login"
  covers: [ Identity.Auth.LoginSession.start ]
}
```

The three declarations are **top-level** model members (siblings of `system`, not inside it) — a `requirement` inside a `system` body is a parse error.

## `requirement`

```
Requirement:        'requirement' name=TraceId ('parent' parent=[Requirement:TraceId])? '{' props+=RequirementProp* '}'
RequirementProp:    name=RequirementPropKey ':' value=Expression
RequirementPropKey: ID | 'type' | 'title' | 'description' | 'source'
```

A generalised work item. The body is a permissive key/value prop-bag — the keys are *not* grammar keywords (promoting `status` / `priority` would steal common domain identifiers; only `type`, `title`, `description` and `source`, which are already keywords elsewhere, are admitted explicitly), so the validator (`checkTraceability`) enforces the closed set instead. `type` and `title` are required; everything else is optional, so a requirement scales from one line to a full specification:

| Key | Required | Allowed values |
|---|---|---|
| `type` | yes | `UserStory` \| `UseCase` \| `AcceptanceCriteria` \| `BusinessReq` \| `Quality` \| `Constraint` |
| `title` | yes | string literal |
| `status` | no | `Draft` \| `Approved` \| `InProgress` \| `Done` |
| `priority` | no | integer |
| `description` | no | string literal — Markdown, may span lines |
| `rationale` | no | string literal |
| `source` | no | a string or a list of strings — tracker links, documents, workshops |
| `owner` | no | string literal |
| `tags` | no | a list of names or strings |

An unknown key (`loom.requirement-property-unknown`), a duplicate key, a bad enum value, a missing `type`/`title`, a value of the wrong shape (`loom.requirement-value-invalid`, `loom.requirement-priority-not-int`, `loom.requirement-title-not-string`), or a cyclic `parent` chain is a hard error.

`Quality` and `Constraint` name requirements on a quality of the system (latency, availability) or a rule it must never break (security, privacy, tenancy, audit). They are verified like every other requirement: a `testCase` with executable tests.

```ddd
requirement US-001 {
  type: UserStory
  title: "User can log in"
  status: InProgress
  priority: 1
}

requirement AC-001 parent US-001 {
  type: AcceptanceCriteria
  title: "Valid credentials grant access"
}
```

`parent` builds the hierarchy (here `AC-001` is a child of `US-001`); coverage and verification roll a test on a child up to its ancestors. The emitted spec renders the tree with each requirement's solution, tests, and covered code inlined:

```md
# Traceability

## Requirements

- **US-001** [UserStory] User can log in _(InProgress)_
  - solution: `SOL-001`
  - tests: `TC-001`
  - **AC-001** [AcceptanceCriteria] Valid credentials grant access
    - tests: `TC-001`
```

The long form of a story:

```ddd
requirement US-002 {
  type: UserStory
  title: "User can reset a password"
  description: "A registered user asks for a reset link by email.

  The answer never says whether the email exists."
  rationale: "Self-service replaces the support-desk reset flow"
  source: ["https://tracker.example/T-112", "workshop 2026-11-03"]
  owner: "identity-team"
  tags: [auth, mvp]
}
```

`traceability.md` renders the body under **Requirement details**, the description as Markdown; `traceability.json` and `loom_read_model` carry every key, and the editor hover on a requirement shows it:

```md
## Requirement details

### US-002 — User can reset a password

- owner: identity-team
- tags: `auth`, `mvp`
- source: https://tracker.example/T-112, workshop 2026-11-03
- rationale: Self-service replaces the support-desk reset flow

A registered user asks for a reset link by email.

The answer never says whether the email exists.
```

### Identifiers (`TraceId`)

```
TraceId returns string: TRACE_ID | ID;
```

Names are **ticket-style ids** — `US-001`, `AC-001`, `SOL-001`, `TC-001` — backed by a dedicated `TRACE_ID` terminal so hyphens and **leading zeros are preserved verbatim** (a parser-level `ID ('-' INT)*` would collapse `US-001` and `US-01`). A plain identifier (`Login`, `US001`) is also accepted for hyphen-free names.

## `solution`

```
Solution:
  'solution' name=TraceId 'for' requirement=[Requirement:TraceId] '{'
    ('title' ':' title=STRING)?
    ('entitles' ':' '[' (entitles+=[Targetable:QualifiedName] (',' …)* ','?)? ']')?
  '}';
```

The design rationale ("talkback") for one requirement. `for` links it to the requirement it justifies; `entitles: [...]` lists the concrete code symbols that requirement legitimises.

```ddd
solution SOL-001 for US-001 {
  title: "Login handled by the LoginSession aggregate"
  entitles: [
    Identity.Auth.LoginSession.start,
    apiNode
  ]
}
```

The solution catalogue in `traceability.md` records the `for` edge and resolves each entitlement to its **kind** (operation, deployable, …):

```md
## Solutions

### SOL-001 — Login handled by the LoginSession aggregate
for: `US-001`

Entitles:
- `Identity.Auth.LoginSession.start` (operation)
- `apiNode` (deployable)
```

## `testCase`

```
TestCase:
  'testCase' name=TraceId 'verifies' requirement=[Requirement:TraceId] '{'
    ('title' ':' title=STRING)?
    ('covers' ':' '[' (covers+=[Targetable:QualifiedName] (',' …)* ','?)? ']')?
  '}';
```

A verification artefact: `verifies` links it to the requirement it tests, `covers: [...]` lists the code it exercises. The executable-test back-link (see [`verifies` from tests](#verifies-from-tests)) is what marks a test case actually *run*.

```ddd
testCase TC-001 verifies AC-001 {
  title: "Successful login"
  covers: [ Identity.Auth.LoginSession.start ]
}
```

```md
## Test cases

### TC-001 — Successful login
verifies: `AC-001`
executable tests: "successful login"

Covers:
- `Identity.Auth.LoginSession.start` (operation)
```

### Code references (`entitles` / `covers`)

```
QualifiedName returns string: LooseName ('.' LooseName)*;
type Targetable = Subdomain | BoundedContext | Aggregate | EntityPart | ValueObject | EnumDecl | EnumValue
                | EventDecl | PayloadDecl | Repository | Retrieval | Create | Destroy | Operation
                | Property | Containment | DerivedProp | Invariant | PreconditionStmt | FunctionDecl
                | PolicyDecl | PermissionDecl | CommandHandler | QueryHandler | Projection | Criterion
                | DomainService | DomainServiceOperation | Channel | ChannelSource | Storage | Resource
                | Store | StateField | TimerSource | Workflow | WorkflowCreateDecl | StepStmt
                | Deployable | Api | Ui | Area | Page | Component | ActionDecl | UiFunction
                | Capability | UserField;
```

Both `entitles` and `covers` take **qualified cross-references** to any named declaration of the model — a subdomain, a context, an aggregate, a field, a named invariant or precondition, a policy, a handler, a projection, a workflow, a deployable, a page. They resolve through Loom's qualified-name index, so they are real symbols (go-to-definition, find-references, rename, edit-time validation) — not magic strings. A rename rewrites the one segment of each qualified reference that spells the renamed declaration. The qualified name is the path of named ancestors and **omits the enclosing `system`** (a reference reads the same regardless of which system ships the symbol); what sits directly in `system` — deployables, apis, uis, storage — resolves by its bare name (`apiNode`), a page by its ui and area (`Admin.Home`). `LooseName` segments mean a symbol whose name is a reserved word — e.g. a `deployable api { … }` — is still addressable.

```
testCase TC-007 verifies AC-007 {
  covers: [ Identity.Auth.LoginSession.attempts, Identity.Auth.LoginSession.attemptsBounded,
           Identity.Auth.SessionsRead, Portal.SignIn ]
}
```

A node without its own name — an unnamed `invariant`, a field `mask`, a `requires` gate, a row rule — is not a target: point at the field, operation or aggregate that owns it. Bindings (`let`, parameters), call and macro arguments, property-bag keys, and declarations named by a string (`test "…"`, `migration "…"`) are not targets either. A name two declarations export (say a precondition and an operation of the same aggregate, both `ship`) is refused (`loom.requirement-target-ambiguous`) rather than resolved to one of them.

The kind each reference reports (`field`, `invariant`, `page`, `command`, …) is the one `traceability.md`, `coverage.md` and `traceability.json` print beside it.

### Relations summary

| Relation | Direction | Keyword |
|---|---|---|
| Hierarchy | Requirement → Requirement | `parent` |
| Justification | Solution → Requirement | `for` |
| Verification | TestCase → Requirement | `verifies` |
| Entitlement | Solution → code symbol | `entitles: [...]` |
| Coverage | TestCase → code symbol | `covers: [...]` |
| Execution | `test` / `test e2e` → TestCase | `verifies` |

## `verifies` from tests

```
TestBlock: 'test' name=STRING ('for' target=[TestSubject:ID])? ('verifies' verifies=[TestCase:TraceId])? '{' … '}'
TestE2E:   'test' 'e2e' name=STRING 'against' deployable=[Deployable:LooseName] ('verifies' verifies=[TestCase:TraceId])? '{' … '}'
```

An executable `test` (inside an aggregate / value object / domain service / context, or hoisted with `for`) — or a top-level `test e2e` — back-links to a test case with `verifies`. This is the edge that turns *coverage* ("a test case exists") into *verification* ("its test ran and passed").

```ddd
aggregate LoginSession is optimisticallyConcurrent {
  attempts: int
  operation start() { attempts := attempts + 1 }
  test "successful login" verifies TC-001 {
    let s = LoginSession.create(attempts: 0)
    s.start()
    expect(s.attempts).toBe(1)
  }
}
```

A test that `verifies` a test case is its evidence, so it must assert something: one with no `expect` is refused (`loom.test-verifies-without-expect`) — an empty body would pass by doing nothing and turn its requirement VERIFIED.

`ddd scaffold <file.ddd> -o <out>` (and the `loom_scaffold_tests` agent tool, the same operation over `loom_apply_patch` inserts at `testCase <id>`) writes a stub after each test case that has no executable test, from its title and its requirement, against the model's only backend deployable (`--against <deployable>` names another). It never edits an existing test:

```
testCase TC-002 verifies AC-001 { title: "known user logs in" }

test e2e "TC-002: known user logs in" against apiNode verifies TC-002 {
  // AC-001: Valid credentials grant access
  // TC-002: known user logs in
  // Write the expect(…) that shows this holds.
}
```

The stub asserts nothing, so the model refuses it until its `expect` is written: an unfilled stub can never turn its requirement VERIFIED.

The link is recorded under `index.execTests` in `traceability.json`, keyed by the test's `(name, suite)` — the `suite` is the aggregate name for unit tests, `"<System> e2e"` for e2e tests:

```json
"execTests": [
  { "name": "successful login", "suite": "LoginSession", "kind": "unit", "testCaseId": "TC-001" }
]
```

## Generated artefacts

`generate system` emits the traceability documents under `docs/` whenever the source declares **at least one** requirement / solution / test case — once per build at the output root (the artefacts are model-global, so a solution may reference code across systems). They are derived views, regenerated every build — not contracts.

| Artefact | Content |
|---|---|
| `traceability.md` | Requirement tree with each requirement's solution, tests, covered code; solution + test-case catalogues. |
| `coverage.md` | Code / requirement / solution coverage with roll-up percentages. |
| `gaps.md` | User stories without a solution, requirements without tests, entitled-but-untested code, test cases without an executable test. |
| `traceability-matrix.md` | Requirements × test cases and code × test cases grids. |
| `traceability.mmd` | Mermaid graph of the full chain. |
| `traceability.json` | Machine-readable index (`requirements`, `solutions`, `testCases`, `index` incl. `execTests` and `untestedEntitlements`) + `summary` for CI gates. |

### Coverage semantics

`coverage.md` rolls three numbers. **Code coverage** — a referenced symbol is covered when some `testCase` `covers` it; the denominator is the union of everything any solution `entitles` or any test case `covers`. **Requirement coverage** — covered when a test case verifies it *or one of its transitive children*. **Solution coverage** — the fraction of a solution's entitlements covered by a test case that verifies the solution's requirement or one of its children; a test of an unrelated requirement that happens to cover the same code does not count.

In the example `apiNode` is entitled but covered by no test case, so code coverage is 50% and the solution is 50% — but requirement coverage is 100% because the test on the child `AC-001` rolls up to `US-001`:

```md
## Code coverage

Overall: **50%** (1/2 referenced code elements covered by a test case).

| Code element | Kind | Tests | Covered |
| --- | --- | --: | :-: |
| `Identity.Auth.LoginSession.start` | operation | 1 | ✅ |
| `apiNode` | deployable | 0 | ❌ |

## Requirement coverage

Overall: **100%** (2/2 requirements have a verifying test, counting tests on child requirements).

| Requirement | Type | Tests | Covered |
| --- | --- | --: | :-: |
| `US-001` | UserStory | 1 | ✅ |
| `AC-001` | AcceptanceCriteria | 1 | ✅ |

## Solution coverage

| Solution | For | Covered entitlements | % |
| --- | --- | --: | --: |
| `SOL-001` | `US-001` | 1/2 | 50% |
```

The uncovered entitlement also surfaces in `gaps.md`, per requirement:

```md
## Entitled code without a verifying test

A solution entitles the code; no test case verifying its requirement (or a child requirement) covers it.

| Requirement | Solution | Target |
| --- | --- | --- |
| `US-001` | `SOL-001` | `apiNode` (deployable) |
```

The Mermaid graph (`traceability.mmd`) shapes nodes by kind — requirements are boxes, solutions hexagons, operations rounded, deployables parallelograms — and draws `for` / `entitles` / `verifies` / `covers` edges:

```mermaid
flowchart LR
  r0["US-001: User can log in"]
  r1["AC-001: Valid credentials grant access"]
  r0 --> r1
  s2{{"SOL-001"}}
  r0 -->|for| s2
  c3(["Identity.Auth.LoginSession.start"])
  s2 -->|entitles| c3
  c4[/"apiNode"/]
  s2 -->|entitles| c4
  t5["TC-001"]
  t5 -->|verifies| r1
  t5 -.->|covers| c3
```

## `ddd verify` — Definition of Done

Coverage says a requirement *has* a test; **verification** says that test *passed*. `ddd verify` joins an existing test-results JSON onto the requirement graph (it does **not** run the suites) and gates the exit code. The pure rollup is `computeVerification` in [`src/verify/verification.ts`](../../src/verify/verification.ts); [`src/verify/render.ts`](../../src/verify/render.ts) writes the three artefacts.

```bash
ddd verify <file.ddd> --results <results.json> [--out <dir>] [--require-all] [--min <pct>] [--json]
```

`--from-conform <gate.json>` adds a `ddd conform --json` report: a failing probe marks `FAILING` the requirements it covers, and a passing probe never makes a requirement `VERIFIED` — only its tests do ([`../verify.md`](../verify.md#promises)).

`results.json` is your runner's report normalised to `{ "version": 1, "results": [{ "name", "status": "pass"|"fail"|"skip", "suite" }] }` (vitest `--reporter=json`, `dotnet test` trx, Playwright JSON). The join is by `(suite, name)`: each executable test's name is the DSL string emitted verbatim as `it("…")` / `[Fact(DisplayName="…")]` / `test("…")`, and its `suite` is the aggregate name (unit) or `"<System> e2e"` (e2e). A `suite`-less result is attributed only when its bare `name` is unambiguous; of several runs of one test the most pessimistic wins (`fail > skip > pass`). Each test case rolls up to a status and each requirement to a verdict:

| Verdict | Meaning |
|---|---|
| `VERIFIED` | every test case for the requirement (and its children) ran and passed |
| `FAILING` | a backing test failed |
| `UNVERIFIED` | the requirement has test cases, but their tests didn't all run (skipped or missing) |
| `UNTESTED` | no test case verifies the requirement or any child |

A passing `results.json`:

```json
{ "version": 1, "results": [
  { "name": "successful login", "status": "pass", "suite": "LoginSession" }
] }
```

writes `verification/verification.{md,json,mmd}` (the `.mmd` is a verdict-coloured requirements graph) and exits `0`:

```
Verified 2/2 requirements (0 failing, 0 unverified, 0 untested).
```

```md
# Verification

Verified **100%** of requirements — 2 verified, 0 failing, 0 unverified, 0 untested (of 2).

## Requirements

- ✅ **US-001** (VERIFIED) User can log in
  - ✅ **AC-001** (VERIFIED) Valid credentials grant access

## Test cases

| Test case | Status | Backing tests |
| --- | --- | --- |
| `TC-001` | VERIFIED | successful login (pass) |

## Diagnostics

_No unknown results._
```

```json
// verification/verification.json (excerpt)
{
  "version": 1,
  "testCases": { "TC-001": { "status": "VERIFIED", "backing": [{ "name": "successful login", "status": "pass" }] } },
  "requirements": {
    "US-001": { "verdict": "VERIFIED", "testCaseIds": ["TC-001"], "failingTestCaseIds": [] },
    "AC-001": { "verdict": "VERIFIED", "testCaseIds": ["TC-001"], "failingTestCaseIds": [] }
  },
  "summary": { "verified": 2, "failing": 0, "untested": 0, "unverified": 0, "total": 2 },
  "diagnostics": { "unknownTests": [], "unmappedTestCases": [] }
}
```

Flip that one result to `"fail"` and the gate fails — the chain inverts (the failing test case fails `AC-001`, which rolls up to `US-001`):

```
Verified 0/2 requirements (2 failing, 0 unverified, 0 untested).
Verification gate failed: 2 requirement(s) failing.   # exit 1
```

The exit code is the CI contract: `0` — gate passes; `1` — a requirement is `FAILING` (default), below `--min`, or not all `VERIFIED` under `--require-all`; `2` — bad input (parse/validation error, no `requirement` declarations, missing or malformed results). In the playground the **Tests** panel performs the same join live, reading `docs/traceability.json`'s `execTests` provenance against the panel's results so each requirement's verdict badge updates in place as you run tests.
