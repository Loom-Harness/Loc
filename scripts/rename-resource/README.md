# The `dataSource` to `resource` rename (#8903)

Not to be merged: run it on a fresh branch from `main`, then drop this folder.

1. In `src/language/ddd.langium`, replace `dataSourceRefs` with `resourceRefs` and `DataSourceKind` with `ResourceKind`, and the comments that say `dataSource`. Run `npx langium generate`.
2. `node scripts/rename-resource/1-identifiers.mjs` renames identifiers and the string literals that name them. It prints files where the old and the new name stand side by side, then the lines it left.
3. `node scripts/rename-resource/2-files-and-comments.mjs` moves the files, fixes the paths that name them, and rewrites comments.
4. By hand:
   - `test/system/diagnostic-suggestion-parses.test.ts` names the old keyword on purpose: restore it.
   - `test/_helpers/backend-system.ts`, `test/_helpers/generate.ts`, `test/ir/databases.test.ts`: two variables end up with one name.
   - `test/ir/name-collisions.test.ts` writes `dataSources:` in a model, which does not parse: write `resources:`.
   - `test/language/validation/validation.test.ts` filters messages by `/dataSource/`, which matches nothing: write `resource`.
   - `src/diagnostics/messages/page.ts` says `dataSource` in one message. `src/language/ddd-validator.ts` has `guard("datasource", …)`.
   - Test titles.
5. `node scripts/frozen-emitters.mjs --declare byte-identical "<why>"`.
6. Prove it with `scripts/capture-corpus-snapshot.mjs` and `scripts/capture-frontend-snapshot.mjs`, before and after. Text of a thrown error holds the checkout's path, so 8 corpus cells differ in that alone.
