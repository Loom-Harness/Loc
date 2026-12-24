// The `testing` family of the diagnostic-message catalog: tests, e2e assertions, matchers and requirements.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family (a new first segment is added to `segments`).

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = [
  "test",
  "requirement",
  "language",
  "expect",
  "matcher",
  "tothrow",
  "locator",
  "unit",
  "not",
  "context",
  "cached",
] as const;

export const messages = {
  "loom.matcher-type-mismatch": (p: Record<"actual" | "type" | "matcher", unknown>) =>
    `'expect(${p.actual}).${p.matcher}(…)' cannot hold: '${p.actual}' is '${p.type}', which the matcher's argument or ordering does not fit (an enum case is written by name).`,
  "loom.matcher-type-mismatch#argument": (p: Record<string, unknown>) =>
    `'expect${p.actual}.${p.matcher}(…)' compares '${p.type}' with '${p.argType}', which can never be equal or ordered.`,
  "loom.locator-matcher-receiver": (p: { matcher: unknown; actual: unknown }) =>
    `'${p.matcher}' asserts against a DOM element, so 'expect(...)' must be given a field ` +
    "read on a row the test has on screen — bind one with `let <row> = " +
    "ui.<aggregate>.getById(...)` or `ui.<aggregate>.create(...)`, then assert " +
    `\`expect(<row>.<field>).${p.matcher}(...)\`. Got \`${p.actual}\`, which resolves to no ` +
    "locator (a plain value, an `id`, or a nested path the page object does not expose); " +
    "compare a plain value with `toBe` instead.",
  "loom.unit-absent-invalid": () =>
    "'toBeAbsent()' asserts that a key is MISSING FROM THE PAYLOAD, which only means " +
    "something once a value has been serialized \u2014 so it is valid in a `test e2e` block " +
    "only. A unit `test` asserts against an in-memory aggregate, where a declared field " +
    "always exists (C# `int?`, Java `Integer` and an Elixir struct's `nil` default have no " +
    "absent form at all). Use `toBeNull()` here \u2014 Loom has ONE absence value, and in-process " +
    "that is the whole of it. To pin the WIRE spelling, move the assertion to a `test e2e` " +
    "block, where `toBeAbsent()` and `toBeNull()` are two different claims.",
  // ----------------------------------------------------------------------
  // src/language/validators/stmt-placement.ts
  "loom.not-found-placement": (p: { owner: unknown }) =>
    `'notFound' answers the request with the not-found ProblemDetails, so only a body that handles a request may say it: a workflow body ('create' / 'on') or a top-level 'commandHandler' / 'queryHandler'. This one is in ${p.owner}. An operation or domain function refuses with 'precondition' / 'requires' or a declared 'error' variant instead; do the lookup and the 404 in the handler that calls it.`,
  "loom.not-found-unreachable": () =>
    "This statement follows a 'notFound', which ends the body — it can never run. Move it before the 'notFound', or into the branch that finds the row.",

  // --- the M-T9.56 drain of `match.ts` ------------------------------------
  "loom.matcher-arity": (p: { matcher: unknown; arity: unknown; got: unknown }) =>
    `matcher '${p.matcher}' takes ${p.arity} argument(s), got ${p.got}.`,
  "loom.expect-requires-matcher":
    "'expect' requires a matcher — write 'expect(<actual>).toBe(<expected>)' (or .toThrow(), .toHaveText(…), …), not a bare expression.",
  "loom.matcher-e2e-only#same-instant":
    "'toBeSameInstant' compares wire timestamps and is only valid in a 'test e2e' block; compare in-memory values with 'toBe' in an in-process test.",
  "loom.matcher-e2e-only#cached":
    "'toBeCached' reads a by-id read's cache status, an HTTP response header, and is only valid in a 'test e2e' block against a backend.",
  "loom.cached-subject-invalid#shape": (p: { actual: unknown }) =>
    `'toBeCached()' asks whether a by-id read was answered from the cache, so 'expect(...)' must be given one: \`expect(api.<aggregates>.getById(<id>)).toBeCached()\`.  Got ${p.actual}.`,
  "loom.cached-subject-invalid#ui": (p: { deployable: unknown }) =>
    `'toBeCached()' reads a backend route's cache status, and this test runs against '${p.deployable}', which renders a ui.  Point the test at the backend deployable.`,
  "loom.cached-subject-invalid#uncached": (p: { aggregate: unknown; deployable: unknown }) =>
    `'toBeCached()' on a read of '${p.aggregate}', which deployable '${p.deployable}' does not cache: no \`kind: cache\` resource it wires covers the aggregate (or \`loom.cache-read-uncached\` says why it is read from the database), so the assertion can never hold.`,
  "loom.matcher-e2e-only#throw-status":
    "'toThrow(<status>)' pins an HTTP status and is only valid in a 'test e2e' block; use a bare 'toThrow()' in an in-process test.",
  "loom.tothrow-arity": (p: { got: unknown }) =>
    `'toThrow' takes at most one argument (an HTTP status), got ${p.got}.`,
  "loom.not-throw-invalid":
    "'.not.toThrow()' is not supported — 'toThrow' has no negated form. Call the operation directly; an unexpected throw already fails the test.",
  "loom.tothrow-status-not-int":
    "'toThrow(<status>)' requires an integer HTTP status literal, e.g. toThrow(404).",

  // ----------------------------------------------------------------------
  // src/language/validators/test-placement.ts
  "loom.test-redundant-for#a-nested-test-already-belongs": (p: { $refText: unknown }) =>
    `A nested 'test' already belongs to its enclosing subject — drop the ` +
    `'for ${p.$refText}' head (name a subject with 'for' only when ` +
    `the test is hoisted out of it).`,
  "loom.test-redundant-for#a-test-nested-in-context": (p: { name: unknown; $refText: unknown }) =>
    `A 'test' nested in context '${p.name}' already targets it — drop the ` +
    `'for ${p.$refText}' head.`,
  "loom.test-needs-target": (p: { name: unknown }) =>
    `A 'test' declared outside its subject must name it: ` +
    `\`test ${p.name} for <Subject> { … }\`.`,
  "loom.test-principal-placement": (p: { name: unknown }) =>
    `Test ${p.name} declares an 'as { … }' principal where none runs: a context integration ` +
    `'test' and a 'test e2e' block take the clause in the head and as a body line, an ` +
    `aggregate unit test takes it in the head (its operation calls, gates included, run as ` +
    `that actor), and a value-object or domain-service unit test never reaches the auth ` +
    `layer.  Move the clause to the test's head, or the test to its context.`,
  "loom.test-principal-value": (p: { name: unknown }) =>
    `Principal claim '${p.name}' must be a string literal (\`${p.name}: "acme"\`), a bool literal (\`${p.name}: true\`, in a 'test e2e' only) or a list of string literals (\`${p.name}: ["agent"]\`) — a test principal is fixed data, not an expression.`,
  "loom.test-principal-duplicate-claim": (p: { name: unknown }) =>
    `Principal claim '${p.name}' is set twice in one 'as { … }' clause — keep one.`,
  "loom.context-test-unsupported": (p: { name: unknown }) =>
    `Context integration tests emit on every backend (test-placement.md), but context ` +
    `'${p.name}' is not hosted by any backend deployable, so this 'test' produces no ` +
    `runnable test yet.`,

  // ----------------------------------------------------------------------
  // src/language/validators/traceability.ts  (M-T9.56 drain)
  // The `requirement { … }` property block: an unknown key, a repeated key,
  // the four per-value shape rules, the two required keys and the parent-chain
  // cycle.  The menus are DERIVED from the same sets the checks test against.
  "loom.requirement-property-unknown": (p: { name: unknown; known: unknown }) =>
    `Unknown requirement property '${p.name}'; expected one of ${p.known}.`,
  // The `language { term … }` dictionary (src/language/validators/traceability.ts).
  "loom.language-term-property-unknown": (p: { name: unknown; known: unknown }) =>
    `Unknown term property '${p.name}'; expected one of ${p.known}.`,
  "loom.language-term-duplicate": (p: { name: unknown }) =>
    `Term '${p.name}' is declared more than once in the language dictionary.`,
  "loom.language-term-value-invalid": (p: { name: unknown }) =>
    `Term property '${p.name}' must be ${p.name === "plural" ? "a bare name such as People" : "a string"}.`,
  "loom.requirement-property-duplicate": (p: { name: unknown }) =>
    `Duplicate requirement property '${p.name}'.`,
  "loom.requirement-type-invalid": (p: { known: unknown }) =>
    `requirement type must be one of ${p.known}.`,
  "loom.requirement-status-invalid": (p: { known: unknown }) =>
    `requirement status must be one of ${p.known}.`,
  "loom.requirement-title-not-string": "requirement title must be a string literal.",
  "loom.requirement-priority-not-int": "requirement priority must be an integer.",
  // One code, two slugs — `type` and `title` are the two required properties,
  // and "you left out a required property" is one rule.
  "loom.requirement-property-missing#type": (p: { name: unknown }) =>
    `requirement '${p.name}' is missing the required 'type' property.`,
  "loom.requirement-property-missing#title": (p: { name: unknown }) =>
    `requirement '${p.name}' is missing the required 'title' property.`,
  "loom.requirement-parent-cycle": (p: { name: unknown }) =>
    `requirement '${p.name}' has a cyclic parent chain.`,
  "loom.requirement-value-invalid#text": (p: { name: unknown }) =>
    `requirement ${p.name} must be a string literal.`,
  "loom.requirement-value-invalid#source":
    'requirement source must be a string or a list of strings, e.g. source: ["https://tracker.example/T-112", "workshop 2026-11-03"].',
  "loom.requirement-value-invalid#tags":
    "requirement tags must be a list of names or strings, e.g. tags: [auth, mvp].",
  "loom.requirement-target-ambiguous": (p: { name: unknown; count: unknown }) =>
    `'${p.name}' names ${p.count} declarations; rename one so the reference names exactly one.`,
  "loom.test-verifies-without-expect": (p: { name: unknown; testCase: unknown }) =>
    `test ${p.name} verifies ${p.testCase} but asserts nothing; add an \`expect(…)\` that checks what ${p.testCase} promises.`,

  // src/ir/validate/checks/ui-framework-checks.ts — the two LiveView
  // component-HOISTING collisions (§18 emitter sentinels).  Both used to be a
  // bare `throw new Error` in `liveview-emit.ts`, raised mid-generate on a
  // `.ddd` that had just validated `0 error(s), 0 warning(s)`.
  // ----------------------------------------------------------------------
  "loom.context-filter-no-principal": (p: {
    name: unknown;
    platform: unknown;
    ctxName: unknown;
    aggName: unknown;
  }) =>
    `Deployable '${p.name}' (platform ${p.platform}) hosts aggregate ` +
    `'${p.ctxName}.${p.aggName}' with a 'filter' capability predicate that references ` +
    `currentUser (e.g. a tenancy filter), but the deployable has no auth — there is no ` +
    `request-scoped principal to scope reads by. Add 'auth: required' (and a system ` +
    `'user {}' block), or remove the principal-referencing filter.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/test-principal-checks.ts
  // ----------------------------------------------------------------------
  "loom.test-principal-no-user": (p: { test: unknown }) =>
    `Test '${p.test}' declares an 'as { … }' principal, but its system declares no ` +
    `'user { … }' block, so there is no claim shape to bind — declare one, or drop the clause.`,
  "loom.test-principal-unknown-claim": (p: { name: unknown; fields: unknown }) =>
    `Principal claim '${p.name}' is not a field of the system's 'user { … }' block ` +
    `(declared: ${p.fields}).`,
  "loom.test-throw-not-a-call": (p: { test: unknown }) =>
    `test '${p.test}': 'toThrow' asserts that a call is refused, and its subject here is a ` +
    "value, which is read, never called, so the assertion could only fail.  Pass the call " +
    "that should be refused: `expect(o.close()).toThrow()`, `expect(Order.create(…)).toThrow()`.",
  "loom.test-throw-returned-error": (p: { test: unknown; operation: unknown; errors: unknown }) =>
    `test '${p.test}': '${p.operation}' answers ${p.errors} with 'fail', and nothing on its ` +
    "path throws, so this 'toThrow' could only fail: 'toThrow' asserts a thrown rejection (an " +
    "invariant, a precondition, a 'when' gate, a 'requires').  Assert the answered arm with " +
    "`expect(<call>).toBe(<ErrorArm>)`, which checks which arm came back; over the wire, a " +
    "'test e2e' block asserts it at its mapped status: `expect(api.<aggregates>.<op>(…)).toThrow(<status>)`.",
  "loom.test-throw-unsupported": (p: {
    test: unknown;
    aggregate: unknown;
    operation: unknown;
    platform: unknown;
  }) =>
    `test '${p.test}': this toThrow expects an invariant of '${p.aggregate}' to reject ` +
    `'${p.operation}', and a '${p.platform}' unit test runs on a pure domain core that checks ` +
    "invariants through the changeset, which a document-shaped aggregate's operation does not " +
    "reach. Assert the rejection in a context-integration test with a bare 'toThrow()', or name the rung the operation " +
    "itself guards with (a precondition or a `when` gate).",
  "loom.test-principal-claim-type": (p: { name: unknown; shape: unknown }) =>
    p.shape === "string"
      ? `Principal claim '${p.name}' is a 'string' field — give it one string literal, not a list.`
      : p.shape === "uuid"
        ? `Principal claim '${p.name}' is a 'guid' / id field — give it one UUID string literal ` +
          `("00000000-0000-0000-0000-000000000001").`
        : p.shape === "stringList"
          ? `Principal claim '${p.name}' is a 'string[]' field — give it a list of string ` +
            `literals (\`${p.name}: ["agent"]\`).`
          : `Principal claim '${p.name}' has a type a test principal cannot set — only ` +
            `'string', 'guid', '<Aggregate> id' and 'string[]' claims are settable.`,
  "loom.test-duration-verb": (p: { verb: unknown }) =>
    `'${p.verb} <duration>' is no test statement; to move the clock write 'advance <duration>'.`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/test-checks.ts
  // ----------------------------------------------------------------------
  "loom.test-statement-invalid": (p: {
    owner: unknown;
    testName: unknown;
    reason: unknown;
    tier: unknown;
    allowed: unknown;
  }) =>
    `${p.owner} test '${p.testName}': ${p.reason} ` +
    `A ${p.tier} test body may only contain ${p.allowed} statements — it has no operation to guard and no aggregate to mutate. ` +
    `Exercise the behaviour through an operation call and assert on the result with 'expect(…).toBe(…)' / 'expect(…).toThrow()'.`,
} satisfies Record<string, MessageEntry>;
