# Hand-over: bug batch 11

## Draft PRs, both stacked on #9290 (`claude/bug-train-30` at 5ffa747e)

| PR | Branch and head | Issues |
|---|---|---|
| #9313 | `claude/bug-batch-31`, ad1fde14 | #9284, #9294, #9257, #9283, #9291, #9297 |
| #9308 | `claude/8266-settle-fixtures`, 54899d96 | #8266 |

Each PR body lists what was checked and what was not.

## Open

- **#9244: not built, claim released.** The decision, the design and the models that need a value are in a comment on the issue. Its own PR, with a review. Count the models again first: 17 files, `frame.ddd`, and directories not counted, against a limit of about 20.
- **#9313:** its related suite was stopped before the end, with two failures not read. Run it again. `page-emitter-equivalence` needs its baseline captured again once #9290 is settled.
- **#9308:** the MikroORM leg, the frozen legs and `api-caller-census` (after the rebase) were not run. `handler-resource-ops` hung in the sandbox, on the unchanged harness too.
- **Where the two PRs meet:** both change `test/behavioral/wire-golden/optional-default.json`. #9308 takes the `/__test/settle` entries out of every golden; #9313 adds requests to this one, `settle` entries included. Whichever lands second: run `LOOM_WIRE_UPDATE=1 node run.mjs optional-default` in `test/behavioral` on the merged tree and read the diff.
- **#9300 and #9301:** unfinished work of another session on `claude/9300-rename-links`. It changes `collectNameSites`, as #9284 does.
- **#9284 and #9287:** `except: [Rename]` of the page macro `actions(…)` should follow a rename once both are in.
- **#9312:** filed, not fixed. A React browser test that reads a field straight off `getById` reads it off a promise.

## Learned

- **Finding a missing `settle` by timing is luck.** What worked was a copy of the built toolchain whose relay delivers only during a `settle`: a missing one then fails every time. A log of the reads made while a delivery was pending gave the places. It also shows checks that pass for the wrong reason ("nothing was written").
- **A `settle` fails when a listener parked.** Where a delivery is refused on purpose, write `expect(settle).toPark()`.
- **`ddd test` cannot run a model** with several databases or a mail service. Give it `-o <dir>` for hand-written files.
- **Type-check a generated app against its own `npm install`.** With the behavioural harness's `node_modules` (another `hono`) it shows errors that are not there.
- **An `extern` handler can have gates, and they are generated code.** Anything that changes the request for the body has to leave what the gates read as it was.
- **Four vitest and behavioural runs side by side** on this 4-core machine are slower than one after another, and run into their time limits.
