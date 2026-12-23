// The one exception of the import rules that goes away (`restricted-imports.ts`):
// generated modules that name a table although they are not stores.

/** Modules that still query beside a store, each waiting for the store that
 *  takes its rows (#7878).  The list only shrinks: an entry no generated app
 *  needs fails `store-module-imports.test.ts`. */
export const UNCONVERTED: readonly { readonly file: RegExp; readonly rows: string }[] = [
  { file: /^host\/projections\.ts$/, rows: "folded projection rows" },
  { file: /^host\/query-projections\.ts$/, rows: "a query-time projection's sources" },
  { file: /^host\/workflows\.ts$/, rows: "workflow instances and the outbox" },
  { file: /^host\/boot\.ts$/, rows: "the tenant registry" },
  { file: /^host\/app\.ts$/, rows: "memberships" },
  { file: /(^|\/)([\w-]+\.)?routes\.ts$/, rows: "audit and provenance history" },
  { file: /\/dispatch\.ts$/, rows: "audit and provenance history" },
];
