// The exceptions of the import rules that go away (`restricted-imports.ts`):
// generated modules that name a table although they are not stores, and those that
// say themselves which user they run for.

/** Modules that still query beside a store, each waiting for the store that
 *  takes its rows (#7878).  The list only shrinks: an entry no generated app
 *  needs fails `store-module-imports.test.ts`. */
export const UNCONVERTED: readonly { readonly file: RegExp; readonly rows: string }[] = [
  { file: /^host\/query-projections\.ts$/, rows: "a query-time projection's sources" },
  { file: /^host\/workflows\.ts$/, rows: "workflow instances and the outbox" },
];

/** Modules that make the user's caller themselves, each until its entry hands it a
 *  `work` (#7878).  Shrinks the same way.  A module here may not name a
 *  table for it: one that waits for both is on both lists. */
export const MAKES_ITS_CALLER: readonly { readonly file: RegExp; readonly caller: string }[] = [
  { file: /^host\/projections\.ts$/, caller: "the reader of a folded projection" },
  { file: /^host\/workflows\.ts$/, caller: "the instances a workflow body or a reader works on" },
];

/** Modules that are handed no `work` yet and open their repositories over the bridge
 *  (`platform/ambient-work.ts`), each until its entry opens one (#7878).  The list only
 *  shrinks, and its length is pinned (`store-module-imports.test.ts`); with the last
 *  entry the bridge goes. */
export const ON_THE_BRIDGE: readonly { readonly file: RegExp; readonly opens: string }[] = [
  { file: /^host\/app\.ts$/, opens: "the repositories it mounts routers with" },
  { file: /^[^/]+\/routes\.ts$/, opens: "the repositories of the routes of a context" },
  { file: /^[^/]+\/dispatch\.ts$/, opens: "those of a command or a query handler" },
  { file: /^host\/workflows\.ts$/, opens: "those of a workflow body or a reactor" },
  { file: /^host\/query-projections\.ts$/, opens: "a query-time projection's sources" },
  { file: /^[^/]+\/[^/]+\.history\.query\.ts$/, opens: "the row whose history is read" },
  { file: /^[^/]+\/history\.store\.ts$/, opens: "the audit entry" },
  { file: /^[^/]+\/read-recorder\.ts$/, opens: "the audit entry of a read" },
  { file: /^[^/]+\/read-port\.store\.ts$/, opens: "the rows another database's save asks for" },
  { file: /^host\/files\.store\.ts$/, opens: "the rows that hold a file" },
  { file: /^platform\/orgs\.store\.ts$/, opens: "the tenant registry" },
  { file: /^host\/seed\.ts$/, opens: "the rows of the first boot" },
];
