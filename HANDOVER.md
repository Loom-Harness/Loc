# Handover: generated node code reads as if a person wrote it, batch 2 (#7449)

State of 28 December 2026. Claim comment: https://github.com/Loom-Harness/Loc/issues/7449#issuecomment-8148780206
(it names batches 1 to 4; batch 5 was added afterwards).

## Branches

A stack on `claude/7449-error-answers` @ b4d399b6c1 (train 12). Each contains the one before; take `claude/code2-5` for all.

| Branch | What a reader sees |
|---|---|
| `claude/code2-1` | domain classes: one `interface <Entity>State` per class, no invariant helper or `_create` where nothing calls it, template literals, no needless parentheses or quoted keys (`src/generator/typescript/ts-syntax.ts`) |
| `claude/code2-2` | routes: refusals as `...problems(404, 422)`, a helper in `platform/problem-details.ts` |
| `claude/code2-3` | gates: `Any<Agg>`, type parameter `Row`, a patch read by destructuring, no `as string` on ids in log lines |
| `claude/code2-4` | `host/app.ts`: `schemaVersion`, `lastApplied`, `isSecret` as module functions; CORS without a constant ternary |
| `claude/code2-5` | statements: an event goes through a private `_raise`; set add/remove take several lines |

All pushed, no PR. Heads: 67e76b7115, 46003b5378, fb7fa02016, bedd7b124f, e5ee97fcbf. `main` is not merged in,
because train 12 had not landed.

## Proven

- Drizzle corpus boot: 0 failed, every wire golden matches.
- MikroORM corpus boot: 2,752 passed, 0 failed, 36 listed expected failures, 395 goldens match.
- Two source changes came after the boots: a renamed local in `host/app.ts`, and the types inside `problems()`.
  For the first, the corpus was generated before and after: 437 models generate, that local is the only difference.
  The other 18 lack hand-written files and are refused by both. The second only moves type annotations.
- Strict corpus typecheck on the final head: 454 of 454. The run still exits 1, because deleting its temp folder
  passed the 300 s limit while another suite was running.
- Full unit suite, before the last fixes: 21 tests failed. 18 were fixed in the tests: 17 read old
  spellings, and one census needed a standing reason for `ts-syntax.ts`. The other three were fixed in the source.
  Then, on the fixed code, those files, all of `test/system` (with the frozen-output locks) and
  `test/generator/typescript`: 9,753 passed, 5 failed with no usable message beside the typecheck. All five pass
  when run again. The whole suite was not repeated.
- `tsc -b`, the test typecheck and lint on the final head.

## Not proven

- Browser and compose suites were not run.
- No separate seeded-defect run. `test/generator/typescript/ts-syntax.test.ts` evaluates the template literals it checks.
- `examples/showcase.ddd` does not generate without its extern file, so it was not read.

## Conflicts with `main` @ 99f6eac0a

`render-expr.ts`, `error-ladder.ts` and `test/generator/_expr/checked-int.test.ts`. A trial merge of
`claude/7449-error-answers` alone conflicted in the same three files.

## Left

- Workflow modules (`workflow/route.ts`, `workflow/instances.ts`) and `base-reader-builder.ts` still write each
  refusal out. Use `problemResponseLines` (`src/platform/hono/shared/problem-responses.ts`) once archa3 has landed.
- Gate conditions, `if (!((…) as boolean)) throw new ForbiddenError(…)`, are hard to read. A kit helper would touch many tests.
- `const result = await work.transaction(…); return result;` and the repeated version check in `dispatch.ts`:
  claude/archa3-list-dispatch is rewriting that file.
- `host/index.ts` was not touched.
- What waited in the previous handover (`claude/handover-code1`) for #8873, #8690, #7877, #8689 and #8824 still waits.

## Traps

- A test that reads a route's declared refusals goes through `writeOutRefusals` (`test/_helpers/declared-refusals.ts`).
- The booted suites strip types, so only the strict typecheck finds a type error in generated code. Run it first.
- Behavioural shards count from 0 (`LOOM_BH_SHARD=0/3`) and some cases need Docker running.
- The full unit suite took 1 h 45 min here, in twelve shards, two at a time.
