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

## Taking a cut

1. Empty `census-gaps.json` by adding surface fixtures.
2. `LOOM_LANGUAGE_CORPUS_CUT=1 npx vitest run test/system/language-version.test.ts`
   writes `v<LANGUAGE_VERSION>/` and prints the manifest digest.
3. Pin the digest in `FROZEN_MANIFESTS` in the gate.

## A breaking change after a cut

Bump the toolchain's major (the language version follows it), rewrite every
shipped model to the new `version`, and write `docs/versions/<N+1>.md` naming
each frozen root the change reaches. Then take the `v<N+1>` cut.
