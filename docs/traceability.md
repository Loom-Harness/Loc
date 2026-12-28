# Traceability — requirements, solutions, test cases

Loom can describe *why* the domain model looks the way it does and *what
verifies it*, alongside the model itself. Three analytical artifacts sit
above the domain and reference it **one-directionally** — the generated
code stays clean (no `implements` back-links):

- **`requirement`** — a generalised work item (`UserStory`, `UseCase`,
  `AcceptanceCriteria`, `BusinessReq`, `Quality`, `Constraint`) with an
  optional `parent` for hierarchy and an optional long-form body
  (`description`, `rationale`, `source`, `owner`, `tags`).
- **`solution`** — the design rationale ("talkback") for a requirement;
  it `entitles` the concrete code symbols it legitimises.
- **`testCase`** — `verifies` a requirement and `covers` the code symbols
  it exercises.

Executable tests (`test` / `test e2e`) back-link to a test case via
`verifies`, completing the chain
`Requirement → Solution → TestCase → test → Code`.

## Surface

```loom
requirement US-001 {
  type: UserStory
  title: "User can log in"
  status: InProgress        // Draft | Approved | InProgress | Done
  priority: 1
}

requirement AC-001 parent US-001 {
  type: AcceptanceCriteria
  title: "Valid credentials grant access"
}

system Shop {
  subdomain Identity {
    context Auth has handlers {
      aggregate LoginSession {
        attempts: int
        operation start() { attempts := attempts + 1 }
        test "successful login" verifies TC-001 {
          let s = LoginSession.create(attempts: 0)
          s.start()
          expect(s.attempts).toBe(1)
        }
      }
    }
  }
  storage primary { type: postgres }
  resource authState { for: Auth, kind: state, use: primary }
  deployable AuthApi {
    platform: node
    contexts: [Auth]
    dataSources: [authState]
    port: 3000
  serves: none
  }
}

solution SOL-001 for US-001 {
  title: "Login handled by the LoginSession aggregate"
  entitles: [
    Identity.Auth.LoginSession.start,
    AuthApi
  ]
}

testCase TC-001 verifies AC-001 {
  title: "Successful login"
  covers: [ Identity.Auth.LoginSession.start ]
}
```

### Identifiers

Requirement / solution / test-case names are **ticket-style ids** —
`US-001`, `AC-001`, `SOL-001`, `TC-001` — hyphen-and-digits permitted and
preserved verbatim (leading zeros included). Plain identifiers
(`Login`, `US001`) are also accepted.

### Code references

`entitles` and `covers` take **qualified cross-references** to any named
declaration of the model — a subdomain, a context, an aggregate, a field,
a named invariant or precondition, a policy, a handler, a projection, a
workflow, a deployable, a page (the full list is the `Targetable`
union in the [language reference](language-reference/19-requirements-traceability.md#code-references-entitles--covers)).
They resolve through Loom's qualified-name index, so they get full IDE
support: go-to-definition, find-references, rename (which rewrites the
one segment that spells the renamed declaration), and edit-time
validation. They are not magic strings.

The qualified name omits the enclosing `system` (so a reference reads the
same regardless of which system ships the symbol); what sits directly in
`system` — deployables, apis, uis — resolves by its bare name, a page by
its ui (`Admin.Home`). A node without its own name (an unnamed invariant,
a mask, a `requires` gate, a row rule) is not a target: name its owner.

### Long-form body

`type` and `title` are required; `description` (Markdown, may span
lines), `rationale`, `source` (a string or a list), `owner` and `tags`
are optional. `traceability.md` renders them under *Requirement
details*; `traceability.json`, `loom_read_model` and the editor hover
carry them.

### Relations summary

| Relation | Direction | Keyword |
|---|---|---|
| Hierarchy | Requirement → Requirement | `parent` |
| Justification | Solution → Requirement | `for` |
| Verification | TestCase → Requirement | `verifies` |
| Entitlement | Solution → code symbol | `entitles: [...]` |
| Coverage | TestCase → code symbol | `covers: [...]` |
| Execution | `test` / `test e2e` → TestCase | `verifies` |

## Generated documentation

`ddd generate system <file> -o <out>` emits a set of derived views under
`<out>/docs/` (same status as `domain.mmd` — derived,
not contracts; regenerated every build):

| Artifact | Content |
|---|---|
| `traceability.md` | The spec: requirement tree with each requirement's solution, tests, and covered code; each requirement's long-form body; the solution and test-case catalogues. |
| `coverage.md` | Code coverage, requirement coverage (rolled up through child requirements), and solution coverage, each with an overall percentage. |
| `gaps.md` | User stories without a solution, requirements without tests, entitled code no test case of its requirement covers (per requirement), test cases without an executable test. |
| `traceability-matrix.md` | Requirements × test cases and code × test cases grids. |
| `traceability.mmd` | A Mermaid graph of the full chain (`Requirement → Solution → Code`, `TestCase → Code`). |
| `traceability.json` | Machine-readable index + coverage summary, for CI gates and external tooling. |

These are emitted only when the source declares at least one
requirement / solution / test case, and once per build at the output
root (the artifacts are model-global — a solution or test case may
reference code across systems).

## Coverage semantics

- **Code coverage** — a referenced code symbol is *covered* when at least
  one `testCase` `covers` it. The denominator is the union of all
  symbols any solution `entitles` or any test case `covers`.
- **Requirement coverage** — a requirement is *covered* when a test case
  verifies it directly **or** verifies one of its (transitive) child
  requirements. So a test on an `AcceptanceCriteria` counts toward its
  parent `UserStory`.
- **Solution coverage** — the fraction of a solution's `entitles`
  symbols covered by a test case that verifies the solution's requirement
  (or one of its children). A test of an unrelated requirement covering
  the same code does not count; `gaps.md` lists each such symbol per
  requirement.

## Verification — Definition of Done

Coverage says a requirement *has* a test; **verification** says that test
*passed*. Given the results of actually running the executable tests,
`computeVerification` (`src/verify/verification.ts`) rolls each test case up to
a status and each requirement up to a verdict:

| Verdict | Meaning |
|---|---|
| `VERIFIED` | every test case for the requirement (and its children) ran and passed |
| `FAILING` | a backing test failed |
| `UNVERIFIED` | the requirement has test cases, but their tests didn't all run |
| `UNTESTED` | no test cases verify the requirement or any child |

The join is by `(suite, name)`: each executable test's name is the DSL string
emitted verbatim as `it("…")` / `[Fact(DisplayName="…")]` / `test("…")`, and
its `suite` is the aggregate name (unit tests) or `"<System> e2e"` (e2e tests)
— so unit-test names that repeat across aggregates still attribute correctly.
The function is pure and shared by both front-ends below.

### In the playground

The **Tests** panel shows a live **Requirements** rollup: as you run unit /
API / UI tests, each requirement's verdict badge updates in place. It reads
`docs/traceability.json` (which carries an `execTests` provenance list) and
joins it against the panel's results — no extra step.

### In CI — `ddd verify`

```bash
ddd verify <file.ddd> --from-vitest <report.json> [--from-playwright <report.json>] [--out <dir>]
```

`verify` joins your runners' reports onto the requirements graph and writes
`verification/verification.{md,json,mmd}`. It runs no suite. The exit code gates CI:
`1` for a `FAILING` requirement **or a declared test with no result** (unless
`--allow-missing`), `2` for bad input. The full flag list, the results
contract, and the exit-code rules are in [`verify.md`](verify.md).

