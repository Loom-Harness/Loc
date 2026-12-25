// The exceptions of the import rules that go away (`restricted-imports.ts`):
// generated modules that name a table although they are not stores, and those that
// are handed no `work`.

/** Modules that still query beside a store, each waiting for the store that
 *  takes its rows (#7878).  The list only shrinks: an entry no generated app
 *  needs fails `store-module-imports.test.ts`. */
export const UNCONVERTED: readonly { readonly file: RegExp; readonly rows: string }[] = [
  { file: /^host\/workflows\.ts$/, rows: "the outbox" },
];

/** Modules that are handed no `work` yet and open their repositories over the bridge
 *  (`platform/ambient-work.ts`), each until its entry opens one (#7878).  The list only
 *  shrinks, and its length is pinned (`store-module-imports.test.ts`); with the last
 *  entry the bridge goes. */
export const ON_THE_BRIDGE: readonly { readonly file: RegExp; readonly opens: string }[] = [
  { file: /^[^/]+\/routes\.ts$/, opens: "those of a `with` block a route runs itself" },
  { file: /^[^/]+\/dispatch\.ts$/, opens: "those of a handler with a `with` block" },
  { file: /^host\/workflows\.ts$/, opens: "those of a `with` block of a workflow body" },
  { file: /^[^/]+\/history\.store\.ts$/, opens: "the audit entry" },
  { file: /^platform\/orgs\.store\.ts$/, opens: "the tenant registry" },
  { file: /^host\/seed\.ts$/, opens: "the rows of the first boot" },
];
