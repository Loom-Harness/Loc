# D-WRITE-DRAFT — a page's write belongs to a draft that fixes its record, version and key

**Reference:** [ch 16 § What a page's write is about](../language-reference/16-ui-walker-primitives.md#what-a-pages-write-is-about)

**Status:** ruled for the reference pair; a frozen frontend sends each write from
its hook.

**Question.** A page's write needs a record, the version its values were read at,
a key that names the attempt, and a screen that may act on the answer. When is
each of them decided?

**Decision.** Once, when the form opens or the button is pressed. The draft holds
them until the write has its answer.

- One hook (`useWrite`) holds the query library's mutation; every form, button and
  awaited call goes through it.
- A send while one runs is that send.
- After a lost answer the same values repeat the request under its key. Other
  values repeat the OLD request first, and are sent only if the server refuses it.
  An `error` the model declares is an answer, whatever its status (500 where no
  `httpStatus` names one): the command saved nothing, and the next submit is a new write.
- An old request that fails with a 5xx again when other values follow it is given
  up: it may fail for ever, and the form must not wait for it. The user is told that
  it may have been saved, and the next submit is a new write.
- After an earlier save went through, the new values are not sent: the user is told,
  and sends them on purpose. In a `match await` no arm runs for that, `else` neither;
  the statements after it do. The draft's version moves on by the one save it made,
  so somebody else's change in between is still refused.
- A refusal of a repeat counts as one only when it names its reason. The key
  store's two are told apart by their code, and a bare 403 or 409 leaves the first
  request open: the user is told that it may have been saved, and nothing is sent.
- A page is mounted anew per path, and its `navigate` ends with it. A component is
  mounted anew per record it is given: per `X id` or aggregate argument, not per
  text argument, which may change while the user types.
- Every loaded read is refreshed after a write, answered or not. A handler saves
  other aggregates and projections fold its events, so the page cannot tell which
  reads a write changed; and one without an answer may have changed as much.

**Why.** Deciding any of them at press time reads it off whatever the page shows
then: the first record it bound, the version a refetch just loaded, a fresh key,
the page the user has moved on to. Each is a lost or doubled write. The server
cannot say whether a key arrived, because a repeat of a request that never did runs
it; so the only safe question to ask is the old request itself, and after it
succeeds the old values are saved. Sending the edit as well would make "add 10",
corrected to 20, add 30.

**A server that keeps no keys.** No frozen backend has a key store, and there a
repeat would run the write again. The generated app knows its server
(`dedupesRequests`) and repeats nothing there: the press after a lost answer says
that the write may have been saved, and the one after it is a new write. What the
draft promises there is the record, the version, one send at a time and the screen.

**Not covered.** A component told its record by a text key keeps its `state` when
that key changes. A call of the api client by hand is an attempt of its own.

**Enforced by:** `test/kit/react-draft.test.ts`, `test/generator/react/write-census.test.ts`
