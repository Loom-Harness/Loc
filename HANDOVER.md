# Handover ARCH1 (27 December, 22:25Z)

This branch only carries this file. Do not merge it.

## State: nothing of mine is unpushed

| Branch | Head | Where it is |
|---|---|---|
| `claude/write-draft` | 9182ac3062 | with FIX2, the core of bug train 11 (no PR of its own) |
| `claude/platform-paths` | 0db0467b24 | in train R, #8959 (FIX1) |
| `claude/8905-page-per-record` | e14661003d | in train R, and also inside `claude/write-draft` |

`claude/write-draft` holds BUGX's group11, rows2 and group12, UI1's
`claude/5750-await-writes`, WEB1's two-reads, the write rule
(`docs/decisions/D-WRITE-DRAFT.md`) and main up to #8952. FIX2 has the PR text with
18 `Fixes` lines. UI1's `claude/8937-state-now` goes on top of it in the same train.

Checks of `claude/write-draft`:
- On 9182ac3062: browser suite 50 of 50, `prequeue --quick` all steps.
- Full unit suite on 9ac1f97c42, before the last fixes: 59,749 passed, 5 failed. The
  five are fixed and pass; the full suite was not repeated.
- Not run: the docker legs.

## Still owed

- No review is owed by me. Questions about trains 11 and R may still come from FIX2
  and FIX1; the code to know is listed under "Write rule" below.
- FIX1 got two wording suggestions for #8959 (the `/{area}/{name}` example, the
  "Upgrading" heading). The rule `loom.route-path-reserved` stays as it is on node too.
- #8565 (the caller cast written out 15 times): never started, optional, ask ARCH2.

## #8270: folders and compose services with dashes

Assigned by ARCHLEAD; not started. The terms, as given:
- `web_app/` becomes `web-app/`, for the folder and the compose service.
- The database name does not change.
- A frozen target's folder is left alone where it is a package name.
- One function decides a folder's name.
- It runs alone, after the #8825 re-mint and #8923 are on main (about 12 January).
- First step: send ARCHLEAD the before/after tree of one generated system. No code before.
- The issue asks to state what an existing project must move. ARCHLEAD later passed on
  from the owner that nothing landing before v1 needs upgrade lines. Ask which holds.

What I saw on main 385be40738 (a search, not a design):
- `serviceSlug` in `src/util/service-slug.ts` answers every use, at about 51 calls.
  `src/system/index.ts` has the most.
- Two more functions of that name: `src/system/e2e-render.ts:1030` and
  `src/system/kubernetes.ts:632`. Check whether they differ before replacing them.
- Uses that must be told apart from the folder:
  - database names: `src/ir/util/databases.ts:59` and `:86` (keep the underscore);
  - an identifier in generated code: `ENDPOINTS.${serviceSlug(…)}` in
    `src/system/e2e-render.ts:338`. A dash there does not compile;
  - environment variable names: `e2eBaseEnvVar(serviceSlug(…))` in
    `src/cli/conform/suite.ts:95`;
  - test titles ` against <slug>`, written in `e2e-render.ts:231` and read back in
    `src/verify/verification.ts`, `src/cli/commands/verify.ts`, `src/cli/conform/suite.ts`;
  - the Keycloak realm (`src/system/index.ts:1142`) and contract file names
    (`src/system/openapi.ts:1517`, read in `src/conformance/model.ts:28`);
  - host names in urls (`src/system/gateway.ts`, the redis url in `src/system/index.ts:1622`).
- `src/cli/hand-written.ts:25` finds a project's own files by that folder.
- The folder is quoted mostly in `test/generator`, `test/playground`, `test/system`,
  the docs and `test/fixtures`. Workflow files need the owner's approval to change.
- Frozen targets' output is locked (`test/system/frozen-output-lock-*.test.ts`): a new
  folder name moves many inputs. Read "Frozen targets" in `docs/agent-runbook.md`.

## Write rule: where to look when a train test fails

- Runtime: `kit/react/src/platform/draft.ts`, `src/generator/react/write-runtime.ts`.
- Emitted calls: `_frontend/api-module.ts`, `workflows-module.ts`, `routes-module.ts`;
  `_walker/walker-core.ts` (`emitVariantMatch`), `_walker/js-target-helpers.ts`.
- Tests: `test/kit/react-draft.test.ts`, `test/generator/react/write-census.test.ts`,
  `test/behavioral/write-draft-ui.*`.

## Traps

- After any change of React output: `node scripts/capture-baseline-fixture.mjs`, and look
  at `test/system/typing-differential.allowance/`. Two branches that each raise one count
  add up: `react-compile-ui/main.ddd` is 12 now.
- `src/generator/` may not contain the text `from "…/platform/…"`, not even inside
  emitted code (`backend-packages-layering`). Put the module path in a constant.
- The record's counter is `rowVersion` everywhere, never `version` (`row-version-census`).
- Kit file comments may not name compiler paths or decision ids.
- One heavy test run at a time on this machine size; tests time out otherwise.
