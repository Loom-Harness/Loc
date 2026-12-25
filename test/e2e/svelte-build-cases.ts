// Case lists for the svelte build harness (generated-svelte-build.test.ts),
// which CI runs as one job — this file is the only place the cases are listed.

import { externUserModules, externUserPathSource } from "./support/extern-user-path.js";
import { maskedFieldsSource } from "./support/masked-fields.js";

/** Single-file examples with a svelte deployable named `web`. */
export const svelteBuildExamples = [
  "examples/svelte-shop.ddd",
  // `auth: ui` guard (D-AUTH-OIDC): builds the emitted AuthGate.svelte +
  // session client + <AuthGate> wrap against real SvelteKit types.
  "test/e2e/fixtures/svelte-build/auth-ui.ddd",
  // `store Cart { … }` shared client-side state (Stage 5): builds the emitted
  // `$state` runes module + the page/component `$derived` store bindings
  // against real SvelteKit/svelte-check.  Svelte sibling of the React
  // store-showcase matrix case.
  "web/src/examples/svelte-store-showcase.ddd",
  // File upload: builds a standalone `FileUpload(bind:)`
  // (`primitive-file-upload`) against real SvelteKit/svelte-check.
  "web/src/examples/svelte-file-upload.ddd",
] as const;

export const sveltePacks = ["shadcnSvelte@v1", "flowbite@v1"] as const;

/** Inline-source cases, built on the first pack only (what they prove does not
 *  depend on the pack).  `userModules` are hand-written files (path relative to
 *  the project) written before generating, which generating must leave
 *  byte-identical. */
export const svelteBuildInlineCases: ReadonlyArray<{
  name: string;
  source: string;
  userModules: Readonly<Record<string, string>>;
}> = [
  // The extern hatch at its documented user paths: the user's
  // `src/components/RiskBadge.svelte` and `src/lib/fmt.ts` survive generating,
  // and the `_extern/` shims build against them.
  {
    name: "extern-user-path",
    source: externUserPathSource("svelte"),
    userModules: externUserModules("svelte"),
  },
  // Masked fields read null-safely on every scaffolded page.
  { name: "masked-fields", source: maskedFieldsSource("svelte"), userModules: {} },
];
