Train 19: twelve reviewed members, merged at their exact heads.

| Member | Head | What it does |
|---|---|---|
| #9531 | `d3882d83` | `denyByDefault` accepts a routed handler whose calls and reads are all protected where they are declared |
| #9534 | `92d96f50` | A named workflow start is called, typed and sent as its own operation |
| #9535 | `62ba3219` | `restore` reaches a soft-deleted row; records of imported files; `ddd unfold`; `loom.hosted-nowhere` |
| #9536 | `154ad8ba` | The editor reports what `ddd parse` does |
| #9538 | `baa57b38` | Node: a change is recorded, an error named and a public file opened at every address |
| #9539 | `b132321e` | Node: inherited fields, guarded parameters and built-in records compile |
| #9540 | `4fb9bfa8` | Stored formats and client names settled before version 1 |
| #9541 | `93232ca8` | `FilterBar`, `DateField`, `DateRangeField`: the filters of a list |
| #9542 | `efc2bd8d` | `matches(q, …fields)`: word search as a query condition, and its index |
| #9543 | `53e177da` | `has handlers(search:, filters:)`: search and filters on a scaffolded list |
| #9544 | `55ac4ecf` | React: unions in forms and pages, a visitor's store at sign-in, computed links |
| #9545 | `f6e99f52` | Inherited audit trails, ids of another deployable, and quieter commands |

Fixes #9221
Fixes #9445
Fixes #7907
Fixes #3478
Fixes #3540
Fixes #4723
Fixes #4796
Fixes #5816
Fixes #7977
Fixes #9454
Fixes #3548
Fixes #9461
Fixes #9462
Fixes #9467
Fixes #9468
Fixes #9459
Fixes #9463
Fixes #9464
Fixes #9465
Fixes #9097
Fixes #5540
Fixes #6429
Fixes #5796
Fixes #9466
Fixes #9469
Fixes #9470
Fixes #9472
Fixes #9471
Fixes #9474
Fixes #9476

Part of #9211, #6237, #9473 and #7830, which stay open.

**Where members met**
- #9531 and #9535 had the same test for a load past the soft delete alone. There is one now, in `src/ir/util/handler-action.ts`.
- The index of a word search (#9542) is part of a migration's identity (#9540), which names every key of an index.
- The name check of the filtered lists (#9543) asks for the same paged and unpaged lists as #9540.
- #9535 makes `restore` work, so the fixture `list-filters` (#9543) now finds the restored row, where it expected a 404. In its golden, that answer is a 204, one list read is new, and the later requests move up by one.
- The dependency-upgrade skill and the CI steps of `form-access-ui` and `visitor-checkout-ui` are not in this train. Both cases pass locally.

**What changes for an existing model**
- The list of a subtype with its own table answers a page on node (#9540).
- The list of an abstract base is published under its handler's name (#9540).
- An input bound to a state that may hold no value writes `null` when it is emptied (#9541).
- A visitor's filled store replaces the user's kept one at sign-in (#9544).
- Audit entries of a subtype whose base carries the capability are stored under the subtype's name. Older entries keep the base's name and do not appear in the new history read (#9545).
- `generate`, `test`, `migrate` and the other commands count suggestions in one line; `ddd parse` lists them (#9545).

None of the 1,154 models in the gated suites and fixtures is refused here and accepted on train 18.

GATES

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01EvP37JaVbUn8NgpC2FeHPQ
