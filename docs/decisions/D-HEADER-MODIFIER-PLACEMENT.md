# D-HEADER-MODIFIER-PLACEMENT — a header setting is `key: value`; the prefix says what a declaration is

**Reference:** [ch 03 § `aggregate`](../language-reference/03-domain-modeling.md#aggregate)

**Status:** PINNED. Owner ruling, 27 December 2026: every header setting is `key: value`.

**Decision.**
- Prefix: what the declaration IS (`abstract`, `published`, `private`).
- Header region after the name: how it is REALIZED. A word there that takes a value
  the author chooses is a setting and is written `key: value`: `persistedAs: eventLog`
  (aggregate, workflow), `transactional: serializable` (workflow),
  `isolationLevel: serializable` (command handler), `key: order` (projection),
  `persist: local` (store). Settings of one header stand in any order, each once.
- Not settings, and spelled as a word: conditions (`requires`, `when`,
  `rateLimited(…)`), the reactor's `by <expression>`, flags without a value
  (`extern`), links to another declaration (`extends`, `for`, `of`), and the
  `is` / `has` items (D-DECL-HEADER).

**Why.** One spelling for one kind of thing: a reader who knows `persistedAs: eventLog`
can read every other header, and a setting has the same name in a header as inside the
braces (`isolationLevel:` on a resource, `key:` on a channel). `transactional: default`
rather than a bare word, so the setting has one form.

**Inside the braces.** The same holds: a setting has its colon (`covers: [Order.ship]`
on a `testCase`, `entitles: [Order]` on a `solution`, `port: 3000` on a
`deployable`). These have none because they are not settings:
- a block: `oidc { … }`, `apps { … }`, `state { … }`, `tenancy using X { … }`;
- a condition: `requires …` on a page, `where …` in a `retrieval`, a projection's
  query clauses;
- an entry, one of many: `route … send …`, `httpStatus X -> 404`, `use x = …`;
- a list behind the entry's own name: `admin grants [ … ]`,
  `orders.write implies [ … ]`.

**Consequence.** A new header modifier is placed by this rule, not by its
value type.

**Enforced by:** `test/language/parsing/header-settings.test.ts`
