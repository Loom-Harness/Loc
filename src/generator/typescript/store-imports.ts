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
];

/** Modules that ask the ambient frame who the caller is, or in which tenant, instead of
 *  the `work` they stand in (#7878).  A `with` block has to open that frame too for as
 *  long as one is left; the last one takes the frame's copy of the caller with it.  The
 *  list only shrinks, and its length is pinned. */
export const AMBIENT_READERS: readonly { readonly file: RegExp; readonly asks: string }[] = [
  {
    file: /^(?!host\/|platform\/)[^/]+\/(?!(?:routes|dispatch|bus)\.ts$)\w+\.ts$/,
    asks: "a rule's params, a stamp and an observer's entry in an aggregate",
  },
  { file: /^[^/]+\/read-scopes\.ts$/, asks: "the user of a row scope opened without a caller" },
  { file: /^[^/]+\/history\.store\.ts$/, asks: "the audit entry, and the lineage's trace" },
  { file: /^host\/entities\.ts$/, asks: "the user of a MikroORM row filter read without a caller" },
  { file: /^[^/]+\/audit-stamp\.ts$/, asks: "the stamp of a write without a caller" },
  { file: /^host\/workflows\.ts$/, asks: "the origin the outbox keeps and restores" },
  { file: /^[^/]+\/realtime\.ts$/, asks: "the room of a notice" },
  {
    file: /^platform\/delivery\.ts$/,
    asks: "whether an event goes out in the frame it was raised in",
  },
  { file: /^host\/reactions\.ts$/, asks: "the origin a reaction runs for" },
  { file: /^host\/closed-orgs\.ts$/, asks: "the tenant whose events are dropped" },
  { file: /^platform\/audit\/actors\.store\.ts$/, asks: "whose view of an actor it is" },
  {
    file: /^[^/]+\/partners\.store\.ts$/,
    asks: "the tenant whose partners it reads (MikroORM)",
  },
];
