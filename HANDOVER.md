# Handover: field rules follow values through calls

## Head

`claude/3380-operation-for` @ `5aade7568`, on top of `c9d303213`, so it also holds #5179.
No PR is open. It waits for one more review, then a train.

## What changed

- `src/ir/enrich/mask-flow.ts`: each called body has one summary while it is read (what its
  arguments carry, what it answers, what decided that it runs, what it writes). It is read
  again until the summary stops growing, so a body that calls itself is followed too.
- A `derived` member of the root, a part, a base or a value object is entered like a function.
- What decided that something runs is followed through a ternary, `match`, `&&`, `||`, `??`,
  lambdas, loops and early returns, for calls as statements and inside expressions.
- `src/ir/plan/mask-refusals.ts`: what a rule reads, and which fields an operation always
  overwrites, come from the same flow instead of a walk of their own.
- Taking a part out of a list counts the references to that part.
- The operation behind `n.patch(cmd)` in a handler carries the gates of the fields it writes.
- `docs/auth.md`: one bullet of "What a mask does not promise" is gone; the compiler already
  refused its examples.
- A new `ref` kind does not compile until the flow handles it (tried with a dummy kind). The
  switches over expressions and statements were exhaustive already. Collection operators are
  read from their catalogue row.

## The property test

`test/support/rule-flow/` writes seeded random operation bodies, boots them on PGlite and
compares what a caller without the rule sees and changes. It does not ask the analysis.
Both rows of a pair run in one booted app, not in two boots.

- Small fixed set, in the normal suite: `test/system/rule-flow.test.ts` (about 55 s). It installs
  the generated app's npm packages once into `~/.cache/loom`.
- Long run: `npm run test:rule-flow -- --seed 40 --count 3000 --jobs 4` (about 12 minutes).
- `test/ir/mask-calls.test.ts` pins refused or gated for 22 hand-written shapes, and open for
  5 honest ones.

| Run | Bodies | Run | Refused by a rule | Not valid | Broken |
|---|---|---|---|---|---|
| seed 40, final head | 3000 | 1623 | 1351 | 26 | 0 |
| seed 20, before the `patch` commit | 3600 | 1937 | 1631 | 32 | 0 |
| seed 1, the build before this work | 240 | 155 | 84 | 1 | 35 |

With each of the fixes A to H taken out in turn, the test finds a broken body. The hand-written
shapes find all eight; the random chains alone found D, E, F and H in 120 bodies, not B, C or G
(A ran with 20 random bodies).

## Honest models

977 `.ddd` files compared with `c9d303213`: none newly refused, none newly gated. The list to
state reasons for is empty. (28 files have errors before and after, the same ones.)

## Results

| Check | Head | Result |
|---|---|---|
| Full unit suite, two shards | `a187eaa8f` | 2867 files, 61,179 passed, 4 failed, 3253 skipped |
| Those 4 tests, fixed | later commits | pass; the full suite was NOT run again |
| Mask, secret and parameter tests | `5aade7568` | 567 passed |
| 4 part and patch fixtures, both adapters; `field-mask`, Drizzle only | `2c4f34f16` | passed |
| Leak sweep, Drizzle | `2c4f34f16` | no new finding; exits 1 for two stale lists (#8988) |
| Leak sweep, MikroORM | `2c4f34f16` | passed, 131 apps |
| `test:compile-sweep` | see below | 24 passed |

The four failures were in this work's own test or census rules about it. The commits after
`2c4f34f16` change the test harness and make one parameter of the flow required. The compile sweep
was under way when the last one was made.

## Not covered

- The property test runs on Drizzle/PGlite only, and calls operations only: no handler, workflow,
  event or domain service body.
- `test:pairwise-corpus` and `test:pairwise-corpus-tsc` beyond the compile sweep; frozen targets.
- Whether deleting a whole row may depend on hidden references to it: a decision, not built.

## Traps

- The full suite took about 100 minutes here with other work beside it.
- A file named `--help` (5.8 MB of JSON) is tracked at the root of main too. It looks like an accident.
