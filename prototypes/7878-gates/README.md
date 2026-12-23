# Prototype: two spellings of the operation gate (#7878, step 9)

Not wired into `generate system`. No shared builder is changed: the emitter is
`src/platform/hono/shared/gate-prototype.ts`. It renders the gates module from
the IR and rewrites the generated call sites in a post-pass.

| File | What it is |
|---|---|
| `gated-orders.ddd` | the model: one aggregate, reached by routes, handlers, a workflow and a hand-written handler |
| `hand/{today,proof,function}.ts` | that hand-written handler, against each app |
| `build.mjs <out>` | writes the three apps and prints their code lines |
| `boot.mjs <out> <postgres url>` | boots them on databases `gates_{today,proof,function}` and compares 51 answers |
| `measure.mjs [i/n]` | gates-module size and uncovered shapes over the corpus |

What does and does not compile: `npx vitest run test/generator/typescript/gate-prototype.test.ts`.
Run `npx tsc -b` first; the scripts read `out/`. Each app needs its own `npm install`.
