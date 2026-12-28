# D-LIFECYCLE-VERB — a named action is routed under its own name

**Reference:** [ch 14 § `api`](../language-reference/14-apis-storage-resources-channels.md#api)

**Status:** PINNED. Owner ruling, 27 December 2026: there is no `urlStyle:` clause.

**Decision.** The operation, create or destroy name is the URL segment, verbatim
(`operation cancel()` → `POST /orders/{id}/cancel`). It is never pluralised, and no
api setting changes it: a different address is written as a `route` line
(D-EXPLICIT-ROUTE-WINS). An unnamed `create` / `destroy` has no segment. Loom
rejects the Restful Objects two-tree URL idiom outright (`POST
/services/Customers/actions/createNewCustomer/invoke`) in favour of
conventional REST that hand-written clients already understand.

**Enforced by:** `test/ir/lifecycle-verb.test.ts`
