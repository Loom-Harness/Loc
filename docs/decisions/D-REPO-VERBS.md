# D-REPO-VERBS — the repository verbs are `get` / `find` / `getBy` / `findBy` / `all` / `remove`

**Reference:** [ch 10 § The repository verbs](../language-reference/10-repositories-and-queries.md#the-repository-verbs)

**Status:** APPLIED (#3953, hard cutover per the #3608 ruling; slice 5 of
#3949).

**Question.** After D-FINDDECL-REMOVED every read was a contract verb, but the
contract kept the spellings it grew up with: two by-id reads (`getById` /
`findById`) beside two natural-key reads (`getBy` / `findBy`), three list reads
(`findAll(C)`, `run(C | R)`, `all()` / `findAll()`), an anonymous
`retrieval { where … sort: … }` literal only `run` accepted, and two delete
spellings (`delete` / `remove`).

**Decision.**

- The verbs are `get(id)` (the row; a miss is the standard 404), `find(id)` /
  `find(<Criterion>)` (the row or nothing), `getBy(…)` / `findBy(…)` over a
  declared `unique (…)` key (unchanged), `all(<Criterion | Retrieval>, sort:
  […], page: {…})` / `all()` (a list), and `remove(x)` (the write).
- `find` is overloaded on its argument. A reference to a declared criterion
  (`Name` / `Name(args)`, `language/repo-query-arg.ts`) is the criterion read;
  anything else is an id. The validator, typing and lowering classify through
  that one function. `find(<Retrieval>)` is refused (`loom.repo-find-retrieval`)
  and `get(<Criterion>)` is refused with a pointer to `find`
  (`loom.repo-get-criterion`).
- `sort:` is a slot of the member call (`SortItem`s over the candidate,
  columnar only), accepted on `all(<Criterion>)` alone
  (`loom.repo-sort-placement`). There is no anonymous `retrieval { … }`
  literal.
- No other verb is a repository read: a name the contract does not spell is
  an unknown repository read (`loom.repo-unknown-read`;
  `loom.workflow-unknown-repository-method` in a workflow body).
- The IR keeps naming the repository METHOD a read is emitted as (`getById`,
  `findById`, `findAll`, the synthesised `findAllBy<C>` / `run<R>`). The
  contract table maps each verb to it, so no emitter changed and the generated
  output of the migrated corpus is byte-identical to the pre-rename output.

**Not changed.** `all` in a workflow body without `page:` stays the
`loom.findall-no-page` warning it was for `findAll(C)` / `run(C)`, raised where
the workflow answers the list: a body that sums the rows or changes each needs
every one, and a limit there would be a wrong result. The issue
asks for `page:` to be required there, but migrating the corpus would mean
inventing a limit for every existing unbounded read. That truncates results
and changes the generated code. It is left for the owner to rule on.

**Enforced by:** `test/system/diagnostic-firing-census.test.ts`
