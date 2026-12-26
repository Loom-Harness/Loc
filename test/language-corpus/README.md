# The frozen language corpus

The corpus that decides whether a language change is breaking. The gate is
`test/system/language-version.test.ts`; the helpers are
`test/_helpers/language-corpus.ts`.

- **Members.** Every model root (a `.ddd` no other member imports) under
  `examples/`, `journey/`, `web/src/examples/` and `surface/`, minus the
  models that use a construct outside `version 1` (workflow steps, the
  gateway).
- **`surface/`** holds the models written to reach the grammar rules,
  keywords and stdlib names no shipped model reaches. `census-gaps.json` is
  the register of what is still unreached; it ratchets, and it is empty at a
  cut.
- **Booted fixtures.** A word with run-time behaviour is held by the fixture
  whose `test e2e` runs it (`BOOTED_FIXTURES` in the helper): the behavioural
  suites prove what it does, and the snapshot freezes the model with
  `platform: node`. A new word gets a booted fixture first, and a `surface/`
  model only when it has nothing to run.
- **`v<N>/`** is the snapshot of version `N`, taken at its cut: `models/` (each
  root and its imports, at their repository paths), `references/<root>.json`
  (each system's reference OpenAPI documents and chain-head schemas),
  `seams/<root>.json` (for a root with hand-written files, the signatures they
  are compiled against on node) and
  `manifest.json` (the roots, and the digest of every file). A snapshot never
  changes; the gate pins each manifest's digest.

- **`never-built.json`** lists the frozen models a release of the same version
  refuses. After `version 1`, a 1.x release may refuse a model an earlier 1.x
  accepted only if that model's generated app never built; everything else that
  validates keeps validating. An entry is keyed by root path and holds the
  refusing `code`, the `build` error the generated app gave, and the `issue`
  that shows it. An entry that excuses nothing fails the gate. A new version
  starts with an empty file.

## Taking a cut

Each step reads the one before it, so the order matters.

1. Empty `census-gaps.json` by adding surface fixtures.
2. Move the major of the package version and of `TOOLCHAIN_VERSION`
   (`src/util/toolchain-version.ts`); the language version follows it.
3. `npx tsc -b && node scripts/sweep-version-line.mjs` writes the new number into
   every `.ddd` root and every whole program in the docs. It can run again at
   any time; `--check` lists what still needs it.
4. Re-record what a model's line numbers reach:
   `npx vitest run test/cli/json-report.test.ts -u` (the flag last: before the file
   it takes the name as its value and runs the whole suite).
5. `npm run test:language-cut` writes `v<LANGUAGE_VERSION>/` and prints the
   manifest digest.
6. Pin the digest in `FROZEN_MANIFESTS` in the gate.

The prose that states the current number is in
`docs/language-reference/01-lexical-structure.md` and `docs/observability.md`
(the `/info` example).

## A breaking change after a cut

Bump the toolchain's major (the language version follows it), rewrite every
shipped model, run the sweep, and write `docs/versions/<N+1>.md` naming
each frozen root the change reaches. Then take the `v<N+1>` cut.
