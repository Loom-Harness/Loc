# D-FINDDECL-REMOVED — a repository declares no reads of its own; `find` declarations are gone

**Reference:** [ch 10 § Reads go through the aggregate](../language-reference/10-repositories-and-queries.md#reads-go-through-the-aggregate)

**Status:** APPLIED (#3951 item 5, hard cutover per the #3608 ruling; slice 3
of #3949).

**Question.** After D-LIST-FIND-REMOVED and D-REPO-KEY-LOOKUP every read a
`find` declaration could express had a contract spelling, but the grammar
still parsed `FindDecl`, so a repository body could still mint a bespoke
method — with its own route, client hook, param-binding convention, union
return shapes and a dozen `loom.find-*` diagnostics.

**Decision.**

- `FindDecl` is out of the grammar. A repository is the aggregate's own read contract, with
  no declaration. A `find` in a repository body is an ordinary parse
  error at the `find`.
- Every read is the repository contract (`src/util/repository-contract.ts`):
  `getById` / `findById`, `getBy` / `findBy` over a declared `unique (…)`
  tuple, `find(C)` (first match, `T?`), `findAll(C)` / `run(C | R)` over a
  `criterion` or `retrieval`, and the paged `all`. A name no verb spells is op
  `unknown-read` and is always refused.
- `find all` goes too: the list read is always the implicit `all` (paged for
  a plain relational aggregate). A filtered or widened list read is a
  `criterion` read with `findAll(C) [ignoring …]` / `run(C)`, put on the wire
  with `pagedHandler` or a routed `queryHandler`; who may read is
  `policy { read T requires … }`.
- A single-row read a client calls keeps its URL through `getHandler` /
  `getRoute` (docs/scaffold-macros.md), or a routed `queryHandler`.
- `T or <Error>` finds are dropped (2026-10-25 ruling): a miss is `T?`, and a
  must-exist miss answers the standard ProblemDetails 404.
- The compiler-synthesised `FindIR`s stay as the internal carrier of every
  repository method enrichment derives: the auto `all`, key lookups, widened
  reads, the paged `findAllBy<C>` finds behind `run` / `pagedHandler`, and
  audit `history`.

**Consequences.** The declared-find lowering, the `if let` / `let` declared-find
sources, the `handlers` find target, the list-find check and the
workflow currentUser-find check are removed, and no model in the repository
declares a `find`. The per-backend find-ROUTE emission (a
non-synthesised, non-`all` find's `GET /<aggs>/<find>`) has no producer left;
its removal is tracked separately so this cutover stays reviewable.

**Enforced by:** `test/language/parsing/find-decl-removed.test.ts`
