# D-REQUEST-TX — a request is one transaction, and a body joins it

**Reference:** [ch 13 § `transactional` & isolation](../language-reference/13-workflows.md#transactional--isolation)

**Status:** decided with the owner's approval of the tenant plan (27 December 2026).

**Question.** Where does a generated node app open its database transactions: in each
repository, handler and fold, or once around the request?

**Decision.** Once.  `platform/request-transaction.ts` opens it with the first store call and
commits it before the answer goes out.
- **A read is a snapshot.**  A `GET` runs at `REPEATABLE READ, READ ONLY`.  At this level a
  read-only transaction is never refused for a conflict, so nothing has to be repeated.
- **A body joins.**  `work.join` adds no savepoint.  A body that fails inside it ends the
  whole transaction, also when somebody catches the error: nothing has undone what it stored
  until then, so the commit is refused and the answer is a 500.  Code that catches a failure
  and goes on opens the body with `work.transaction`, a savepoint.
- **A joined body is still a body of its own**: it has its own copies of the rows it loads.
- **No connection waits for another service.**  A query, or a workflow start that holds no
  transaction, that calls one opens a short transaction per store call and gives up the
  snapshot.  So do the file routes, which wait for the object store, and a hand-written
  (`extern`) query, which may wait for anything.  A command handler and a `transactional`
  workflow keep theirs: they promise that what they did before the call is undone with it.
- **A 5xx keeps nothing**, whether the route threw it or returned it.
- **A failed statement ends the transaction**, also when somebody catches its error: the
  database answers the commit with a rollback and no error.  A route that then says it is
  done answers 500 instead; one that answers a 4xx keeps its answer.
- **A record of a read** (`observe onRead`) is stored after a reading request's transaction
  has ended and before the answer goes out.  A read that fails records nothing.
- **A cached by-id answer** is stored only when the cache was asked before the transaction
  opened: the snapshot may be older than the mark the cache gives.
- **A root is written by id and tenant**, the tenant its row was loaded in.  A write that
  matches no row answers 409.  Without a version it is `problem.concurrent-write`, the
  answer to a transaction the database refused because a row was changed under it: the
  request can be sent again, and then finds what is there.
- **A row whose save failed or was undone is spent.**  Hand-written code that catches the
  failure of a `save` or a `saveAll` loads each of its rows again: an act on the old object, or
  a save of it, throws.  Its fields, version and events belong to a write that is not there.
- **What a store keeps** (`keep` in `platform/work.ts`) lives as long as the transaction and
  goes with a savepoint that is rolled back.
- **A load always reads the root.**  One transaction can hold several callers, so the database
  says each time who sees the row.  Its parts and lists come from memory while the root has
  the version they were read with, or this transaction has saved it since, and until this
  transaction changes one of them.
- **A save compares a row's parts and lists with what the row held when it was loaded**
  (`platform/kept-rows.ts`), and writes the difference.  It asks for the version (`xmin`) the
  root was loaded with.  Where somebody saved the row since:
  - A write that changes a part or a list, or was decided by one, is refused with 409
    `problem.concurrent-write`: written beside a change it has not seen, it would take that
    back.  `src/ir/plan/list-judged.ts` says which are decided so: an operation or a `destroy`
    that reads a part, a list or a stored total of them, an operation that assigns such a
    total or a field an invariant ties to any of these, and what a handler or a workflow does
    to a row whose parts its body read, or which it found by a query over a list.
  - Any other save writes the plain fields it has changed and no more, so the last write wins
    for each of them, and a total the other request stored beside its part stays.  Fields an
    invariant ties together are written together.

  A list is a list of value objects, of scalars or of `X id`, and the rule is the same for
  every saving shape.
- **Two copies of a row in one transaction are held to the same**, which only hand-written
  code can have: of two that each change a part, the second save is refused.
- **A statement run by hand on a part's table alone is not seen**: a later load in the
  transaction may answer the row as it was, and the save leaves it as it is.

**Rationale.** A page and its total read in two transactions can disagree, and a request that
fails halfway through several bodies must keep nothing.  A savepoint per repository call
costs two round trips and protects nobody when no one catches the error.

**Rejected.** *A savepoint around every body*: twice the round trips.  *Retrying a refused
transaction*: `D-FAILURE-MODEL` leaves that to the caller.  *One transaction over two
databases*: PostgreSQL has none without a coordinator.

**Enforced by:** `test/kit/node-work.test.ts`, `test/kit/node-request-transaction.test.ts`, `test/kit/node-kept-rows.test.ts`, `test/system/node-transaction-census.test.ts`, `test/ir/plan/outside-calls.test.ts`, `test/system/node-outside-call-census.test.ts`, `test/generator/typescript/by-id-cache-store.test.ts`
