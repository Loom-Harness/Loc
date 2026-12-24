// The exceptions of the import rules that go away (`restricted-imports.ts`):
// generated modules that name a table although they are not stores, and those that
// say themselves which user they run for.

/** Modules that still query beside a store, each waiting for the store that
 *  takes its rows (#7878).  The list only shrinks: an entry no generated app
 *  needs fails `store-module-imports.test.ts`. */
export const UNCONVERTED: readonly { readonly file: RegExp; readonly rows: string }[] = [
  { file: /^host\/query-projections\.ts$/, rows: "a query-time projection's sources" },
  { file: /^host\/workflows\.ts$/, rows: "workflow instances and the outbox" },
  { file: /^host\/boot\.ts$/, rows: "the tenant registry" },
  { file: /^host\/app\.ts$/, rows: "memberships" },
  { file: /(^|\/)([\w-]+\.)?routes\.ts$/, rows: "audit and provenance history" },
];

/** Modules that make the user's caller themselves, each until its entry hands it a
 *  `work` (#7878).  Shrinks the same way.  A module here may not name a
 *  table for it: one that waits for both is on both lists. */
export const MAKES_ITS_CALLER: readonly { readonly file: RegExp; readonly caller: string }[] = [
  { file: /^host\/projections\.ts$/, caller: "the reader of a folded projection" },
  { file: /^host\/workflows\.ts$/, caller: "the instances a workflow body or a reader works on" },
];
