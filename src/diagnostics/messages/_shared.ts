// Helpers shared by the diagnostic-message catalog's family files
// (`./<family>.ts`).  Import-free, like the catalog itself: it is consumed by
// the browser playground and every pipeline layer.

/** A catalog entry: a fixed string, or a builder over the values the message
 *  interpolates. */
export type MessageEntry = string | ((params: never) => string);

/** The three `*-deployable-missing-ui` codes (`web`/`feliz`/`flutter`) say
 *  the same thing about a different platform — but they stay three codes so
 *  the fix-hint registry can dispatch per platform (`src/language/fix-hints.ts`).
 *  One shared builder, three catalog entries: a key must resolve to exactly the
 *  code its call site attaches (`codeOfMessageKey`, gated by
 *  `test/system/diagnostic-catalog.test.ts`), so a single shared key would be a
 *  hole in that invariant — and a key is never computed at a call site. */
export const spaDeployableMissingUi =
  (label: string) =>
  (p: { name: unknown; callsApis?: boolean }): string =>
    `${label} deployable '${p.name}' must declare a 'ui:' binding — every page now flows through the page metamodel. Add 'ui: <UiName>' (use 'ui <UiName> has ${
      p.callsApis ? "pages(of: [...]), home" : "scaffold(subdomains: [...], api: [...])"
    } { }' for the bulk-CRUD case).`;

/** The " Did you mean 'x'?" tail an unknown-name diagnostic appends when the
 *  call site found a near miss (`nearestName`, `src/util/edit-distance.ts`).
 *  Empty when there is none, so a message reads the same as before it learned
 *  to suggest.  One builder so every site words the suggestion identically. */
export const didYouMean = (suggestion: unknown): string =>
  suggestion ? ` Did you mean '${suggestion}'?` : "";

/** What a type diagnostic is also given when it can be about one branch. */
export type Branched = { branch?: unknown };

/** The tail a type diagnostic appends when the value that does not fit is one
 *  branch of a `match`, `?:` or `??`: the branch, as written.  Empty for a
 *  value that is not a branch.  One builder so every site words it alike. */
export const misfitBranch = (branch: unknown): string =>
  branch ? `  The branch that does not fit is '${branch}'.` : "";
