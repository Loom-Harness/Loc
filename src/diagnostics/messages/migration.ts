// The `migration` family of the diagnostic-message catalog: schema migrations, backfills, renames and seed data.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`, and `test/system/diagnostic-catalog.test.ts` fails on a
// key filed under the wrong family.  A code with a brand-new first segment adds
// that segment to the family it belongs with.

import { didYouMean, type MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["migration", "backfill", "rename", "seed", "version", "diff"] as const;

export const messages = {
  // ----------------------------------------------------------------------
  // src/language/validators/migration.ts
  // ----------------------------------------------------------------------
  "loom.migration-duplicate-name": (p: { name: unknown }) =>
    `Duplicate migration block name ${p.name}.`,
  "loom.rename-to-self#table": (p: { fromTable: unknown; to: unknown }) =>
    `Table step '${p.fromTable} -> ${p.to}' names the same declaration on both sides — a rename must change the name, a move the context.`,
  "loom.rename-to-self#field": (p: { agg: unknown; field: unknown }) =>
    `Rename of '${p.agg}.${p.field}' names the same field on both sides — a rename must change the name.`,
  "loom.rename-duplicate-source#table-is-renamed-more-than": (p: { fromTable: unknown }) =>
    `Table '${p.fromTable}' is renamed or moved more than once — a declaration can be renamed or moved FROM only once (ambiguous origin).`,
  "loom.rename-duplicate-source#field-is-renamed-more-than": (p: { sourceKey: unknown }) =>
    `Field '${p.sourceKey}' is renamed more than once — a column can be renamed FROM only once (ambiguous origin).`,
  "loom.rename-duplicate-target#two-renames-target-aggregate": (p: { to: unknown }) =>
    `Two table steps target '${p.to}' — a declaration can be renamed or moved TO only once (ambiguous destination).`,
  "loom.rename-duplicate-target#two-renames-target-a-column": (p: { targetKey: unknown }) =>
    `Two renames target '${p.targetKey}' — a column can be renamed TO only once (ambiguous destination).`,
  "loom.rename-to-self#enum-value": (p: { enumName: unknown; value: unknown }) =>
    `Rename of '${p.enumName}.${p.value}' names the same value on both sides — a rename must change the value.`,
  "loom.rename-duplicate-source#enum-value": (p: { enumName: unknown; value: unknown }) =>
    `Value '${p.enumName}.${p.value}' is renamed more than once — stored rows holding it can be remapped to only one value (ambiguous origin).`,
  "loom.migration-enum-value-form": (p: { enumName: unknown; value: unknown }) =>
    `'${p.enumName}' is an enum: a migration step on it renames a stored value (\`${p.enumName}.${p.value} -> <NewValue>\`); the \`=\` backfill form applies to aggregate fields only.`,
  "loom.migration-enum-value-unknown": (p: {
    enumName: unknown;
    value: unknown;
    values: unknown;
  }) =>
    `'${p.value}' is not a value of enum '${p.enumName}' (${p.values}) — an enum value rename maps stored rows onto a value the enum declares.`,
  "loom.migration-sql-empty": "Empty sql step — a raw migration statement must not be blank.",
  "loom.migration-sql-placement": (p: { placement: unknown }) =>
    `Unknown sql step placement '${p.placement}' — the only placement is \`before\` (\`sql before "…"\` runs ahead of the generation's structural DDL); omit it to run after.`,
  "loom.backfill-unknown-field": (p: { field: unknown; agg: unknown }) =>
    `'${p.field}' is not a field of aggregate '${p.agg}' — a backfill targets a live field (it names the newly-added column).`,
  "loom.backfill-unknown-field#inherited": (p: { field: unknown; agg: unknown; base: unknown }) =>
    `'${p.field}' is inherited by '${p.agg}' from '${p.base}' — backfill it where it is declared: \`${p.base}.${p.field} := …\` fills it in every table that stores it.`,
  "loom.backfill-duplicate": (p: { key: unknown }) =>
    `Field '${p.key}' is backfilled more than once in this block — one backfill per column per block (ambiguous value).`,

  // ----------------------------------------------------------------------
  // src/language/validators/seed.ts
  // ----------------------------------------------------------------------
  "loom.seed-foreign-aggregate": (p: { name: unknown; aggCtxName: unknown; ownCtxName: unknown }) =>
    `Seed row references aggregate '${p.name}' from context ` +
    `'${p.aggCtxName}', but the seed is declared in context ` +
    `'${p.ownCtxName}'. A seed may only populate aggregates of its ` +
    `own context.`,
  "loom.seed-duplicate-field": (p: { name: unknown; name2: unknown }) =>
    `Duplicate field '${p.name}' in seed row '${p.name2}'.`,
  "loom.seed-id-needs-raw":
    "An explicit `id` requires `seed raw { … }` — the domain create path mints ids. " +
    "Cross-references use explicit ids on the raw path.",
  "loom.seed-server-field": (p: { agg: unknown; field: unknown; access: unknown }) =>
    `A seed row cannot set '${p.agg}.${p.field}': it is '${p.access}', and a row is built as 'create' builds it. ` +
    `Remove it, or write the row in a 'seed … raw { … }' block, which sets every column itself.`,
  "loom.seed-raw-column-invalid": (p: { name: unknown }) =>
    `Raw seed column '${p.name}' is a value object / nested record — raw rows ` +
    "support scalar / enum / id columns only; use the domain path for value objects.",
  "loom.seed-dataset-name-collision": (p: { name: unknown; name2: unknown }) =>
    `Seed dataset '${p.name}' collides with '${p.name2}' once cased into a seeder ` +
    "function name (snake on elixir/python, PascalCase on node/java/.NET), so the two " +
    "datasets would emit one duplicated function — a compile error on three backends and " +
    "a silently-dropped dataset on the other two. Rename one, or merge them into a single " +
    "`seed` block (blocks with the SAME name already merge).",
  "loom.seed-raw-document-shape": (p: { name: unknown }) =>
    `Raw seed row on '${p.name}': a \`shape: document\` aggregate is stored as ` +
    "(id, data, version) with the whole tree in one jsonb column, so it has no per-field " +
    "columns for a raw INSERT to target (Postgres answers 42703 at first boot). Use the " +
    "domain path — `seed <dataset> { … }` without `raw` — which writes a document " +
    "aggregate correctly on every backend.",
  "loom.seed-raw-eventsourced": (p: { name: unknown }) =>
    `Raw seed row on event-sourced aggregate '${p.name}': its truth is the append-only ` +
    "`<agg>_events` stream (stream_id, version, type, data, occurred_at), so it has no " +
    "per-field columns for a raw INSERT to target. Use the domain path — " +
    "`seed <dataset> { … }` without `raw` — which appends the creation event correctly " +
    "on every backend.",
  "loom.seed-eventsourced-no-create": (p: { name: unknown }) =>
    `Seed row on event-sourced aggregate '${p.name}': it declares no \`create\` action, ` +
    "so there is no creation event for a seed row to append — it is constructed only " +
    "out-of-band. Add a canonical `create(...)` to seed it, or drop the row.",
  "loom.seed-not-constructible": (p: { aggregate: unknown; invariants: unknown }) =>
    `Seed row on '${p.aggregate}': the aggregate declares no \`create\`, and none is derived, because ` +
    `an invariant reads more than a create is given: ${p.invariants}. ` +
    "Declare a `create(...)`, or write the row with `seed <dataset> raw { … }`.",
  "loom.seed-abstract-aggregate": (p: { name: unknown }) =>
    `Seed row on abstract aggregate '${p.name}': an inheritance base has no create ` +
    "factory and no repository, so every backend drops the row — and elixir still commits " +
    "the dataset's ship-once marker, so it can never be applied later. Seed a concrete " +
    "subtype instead.",
  "loom.seed-tenant-owned-needs-raw": (p: { name: unknown }) =>
    `Seed row on tenant-owned aggregate '${p.name}' uses the domain create path, which ` +
    "stamps `tenant` FROM THE PRINCIPAL — and a first-boot seeder has none, so " +
    "the row is written with an empty/NULL tenant and no tenant can ever read it. Use " +
    "`seed <dataset> raw { … }` and spell the tenant columns (and the row's `id`) " +
    "explicitly instead.",

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/migration-checks.ts
  // ----------------------------------------------------------------------
  "loom.backfill-target-invalid#backfill-a-aggregate-stores": (p: {
    aggregate: unknown;
    field: unknown;
    persistedAs: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': a ${
      p.persistedAs
    } aggregate stores no scalar columns to backfill — use a raw sql step over its payload instead.`,
  "loom.backfill-target-invalid#backfill-the-field-is-not": (p: {
    aggregate: unknown;
    field: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': the field is not a single scalar column (collection and entity fields cannot be backfilled, and a value object only where no experimental backend hosts the context).`,
  "loom.backfill-target-invalid#optional-value-object": (p: {
    aggregate: unknown;
    field: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': an optional value object is absent in every existing row and needs no backfill. Remove this step, or make the field required.`,
  "loom.backfill-target-invalid#backfill-collection-needs-none": (p: {
    aggregate: unknown;
    field: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': a collection field needs no backfill — adding it to a populated table fills every existing row with an empty collection. Remove this step.`,
  "loom.migration-step-unknown-context": (p: { step: unknown; context: unknown }) =>
    `migration step '${p.step}' moves into context '${p.context}', which the model does not declare. Name the context the declaration lives in now.`,
  "loom.migration-step-target-missing": (p: { step: unknown; name: unknown }) =>
    `migration step '${p.step}': '${p.name}' is not an aggregate, workflow or projection of the model. The right-hand side names the declaration as it is NOW (after the rename or move).`,
  "loom.migration-step-ambiguous": (p: { step: unknown; name: unknown; candidates: unknown }) =>
    `migration step '${p.step}': '${p.name}' names more than one declaration (${p.candidates}). Qualify both sides with their contexts: migration "…" { <OldContext>.<Old> -> <NewContext>.<New> }`,
  "loom.migration-move-across-databases": (p: {
    step: unknown;
    from: unknown;
    to: unknown;
    deployables: unknown;
  }) =>
    `migration step '${p.step}' moves tables from context '${p.from}' to context '${p.to}', but deployable ${p.deployables} applies '${p.to}' migrations to its own database, which never held '${p.from}' tables, so there is nothing there to move. Host both contexts on one deployable, or migrate the data with a raw \`sql\` step.`,
  "loom.migration-move-across-deployable-databases": (p: {
    step: unknown;
    from: unknown;
    fromDb: unknown;
    to: unknown;
    toDb: unknown;
    deployable: unknown;
  }) =>
    `migration step '${p.step}' moves tables from context '${p.from}' to context '${p.to}', but deployable '${p.deployable}' keeps them in two databases ('${p.fromDb}' and '${p.toDb}'). A move is a schema change inside one database, and '${p.toDb}' never held '${p.from}' tables, so there is nothing there to move. Remove the step and move the rows in three steps: add the declaration to '${p.to}' as a new table, copy the rows across, and drop it from '${p.from}' in a later release.`,
  // src/ir/plan/migration-chains.ts — `chainHistories`, where the chains are
  // put in apply order.
  "loom.migration-context-changes-database": (p: {
    context: unknown;
    deployable: unknown;
    from: unknown;
    to: unknown;
  }) =>
    `Context '${p.context}' of deployable '${p.deployable}' was recorded in database '${p.from}', and the model now puts it in '${p.to}'.  Its migration chain would start over in an empty database and leave its rows behind.  Move it in three steps: add a new context whose state is in '${p.to}', copy the rows across, and drop the old context in a later release.`,
  "loom.migration-move-cycle": (p: { first: unknown; second: unknown }) =>
    `the migration chains of contexts '${p.first}' and '${p.second}' each need a table of the other, so neither chain can be applied before the other: a fresh database cannot replay them. This backend applies each chain whole, one after another — record the move back as a new table with a raw \`sql\` step instead (in a block that also has a step naming an aggregate of that context).`,
  // src/ir/validate/checks/ref-scope-checks.ts — `validateForeignKeyCycles`.
  "loom.migration-fk-cycle": (p: {
    first: unknown;
    second: unknown;
    field: unknown;
    back: unknown;
  }) =>
    `contexts '${p.first}' and '${p.second}' hold a foreign key into each other ('${p.field}' and '${p.back}'), so neither context's tables can be created before the other's. Mark one of the two references \`unchecked\` (no key, no save-time probe), or move the aggregates into one context.`,
  "loom.migration-expr-invalid": (p: { aggregate: unknown; field: unknown; reason: unknown }) =>
    `backfill '${p.aggregate}.${p.field}': ${p.reason}.`,
  "loom.migration-expr-invalid#value-object-parts": (p: {
    aggregate: unknown;
    field: unknown;
    valueObject: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': a value object is stored part by part, so write out what each part takes: \`${p.valueObject} { <part>: <value>, … }\`.`,
  "loom.migration-expr-invalid#optional-part-not-constant": (p: {
    aggregate: unknown;
    field: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': a part of an optional value object takes a constant or \`null\`, since its parts are present together and a value read from the row is filled in one by one.`,
  "loom.backfill-type-mismatch": (p: {
    aggregate: unknown;
    field: unknown;
    got: unknown;
    expected: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': expression type '${p.got}' does not fit the field's type '${p.expected}'.`,
  "loom.backfill-type-mismatch#guid-literal": (p: { aggregate: unknown; field: unknown }) =>
    `backfill '${p.aggregate}.${p.field}': a guid column takes a UUID written as a string literal, e.g. ${p.aggregate}.${p.field} := "00000000-0000-4000-8000-000000000000".`,
  "loom.backfill-type-mismatch#optional-source": (p: {
    aggregate: unknown;
    field: unknown;
    sources: unknown;
    example: unknown;
  }) =>
    `backfill '${p.aggregate}.${p.field}': the value can be null (it reads the optional field(s) ${p.sources}), but '${p.field}' is required — a row the UPDATE leaves NULL makes the following SET NOT NULL fail. Give it a fallback, e.g. \`${p.aggregate}.${p.field} := ${p.example} ?? <value>\`.`,

  // ----------------------------------------------------------------------
  // src/system/migrations-builder.ts — phase ⑨ (migration derivation)
  // ----------------------------------------------------------------------
  /** A same-table drop+add the rename heuristic could not collapse (a rename
   *  that also changed type, or two renames at once).  The remedy is a
   *  `migration` block, which is a TOP-LEVEL declaration — placed inside
   *  `system { }` it is a parse error — so the text says where it goes. */
  "loom.migration-ambiguous-rename": (p: { module: unknown; renames: unknown }) =>
    `migration for module "${p.module}" drops and adds column(s) on the same table that look like an unannotated rename — emitting them as drop+add would DESTROY the renamed column's data:\n${p.renames}\n` +
    `If this is a rename, declare it explicitly so the data is preserved. Add this block at the TOP LEVEL of the .ddd file — outside \`system { … }\`, as a sibling of it (inside it is a parse error):\n` +
    `  migration "<name>" { <Aggregate>.<oldField> -> <newField> }\n` +
    `(one line per renamed field; this handles both a rename that also changes type and two renames at once.)\n` +
    `If you really mean to drop the old column and add a new empty one — losing the data — record it with \`ddd migrate add <name> <file.ddd> --allow-destructive\` (a required new column also needs a default).`,
  /** A declared backfill whose column is arriving in THIS migration, yet no
   *  step consumed it — the silent-discard shape (F-018). A backfill is
   *  legitimately inert once its column is in the baseline; this fires only
   *  when it is NOT, so nothing will ever run the author's declared value. */
  "loom.migration-backfill-discarded": (p: { module: unknown; columns: unknown }) =>
    `migration for module "${p.module}" declares backfill(s) for column(s) that this migration ADDS, but nothing consumed them — the declared value would never run:\n${p.columns}\nThis is an internal inconsistency in the derived migration, not a mistake in the model. Report it: the migration was NOT written.`,
  /** The rename heuristic GUESSED (docs/migrations.md § Rename detection): one
   *  dropped column plus one added column, same type and nullability, with no
   *  backfill and no default, collapsed into a single `renameColumn`.  The
   *  inference is deliberate and load-bearing — a real rename would otherwise
   *  lose its data — but it is structurally unable to tell a rename from two
   *  unrelated columns, since both produce a byte-identical diff.  So it
   *  ANNOUNCES itself: a warning (never an error — an error would break every
   *  model relying on the collapse) so the one case it gets wrong is a line on
   *  stderr instead of a silently misattributed column. */
  "loom.migration-block-applied": (p: { block: unknown }) =>
    `migration "${p.block}" is fully applied: every step is already recorded in the schema snapshot (its renames and backfills are reflected in the schema, its sql steps are in the applied ledger), so it has no further effect. You may remove it from the source; the migration files already emitted keep its SQL.`,
  "loom.migration-rename-inferred": (p: { module: unknown; from: unknown; to: unknown }) =>
    `migration for module "${p.module}": inferred a RENAME of ${p.from} -> ${p.to} (one dropped column, one added column, same type and nullability, no backfill and no default). If these are unrelated columns, the old column's data will land under the new name. Declare the intent either way:\n` +
    `    migration "rename-…" { <Aggregate>.<oldField> -> <newField> }   // yes, a rename\n` +
    `    migration "backfill-…" { <Aggregate>.<newField> := <value> }     // no — a new column, and this is what its existing rows get`,
  /** One line of `loom.migration-destructive` for a NOT NULL column a built-in
   *  CAPABILITY adds to an existing table, when Loom cannot know what the rows
   *  already there should hold (`tenantOwned`'s tenant, `timestamped`'s
   *  creation stamps).  The author never spelled the column, so the line names
   *  the capability and the field and says why there is no automatic backfill
   *  (`softDeletable`'s flag has one and never reaches this). */
  "loom.migration-destructive#capability-column": (p: {
    column: unknown;
    capability: unknown;
    why: unknown;
  }) =>
    `ADD COLUMN ${p.column} NOT NULL (no default) — contributed by \`is ${p.capability}\`. ${p.why} Declare what the existing rows hold in a migration block (\`migration "…" { <Agg>.<field> := <value> }\`), or add the capability before the table holds data.`,
  /** One line of `loom.migration-destructive` when a TABLE is dropped: a
   *  rename, or a move of the declaration to another context, reads as a
   *  drop + create to the diff, and the table step keeps the rows. */
  /** `--allow-destructive` does not cover a NOT NULL add, or a flip to NOT
   *  NULL, with nothing to put in the rows already there. */
  "loom.migration-destructive#backfill-required": (p: {
    module: unknown;
    columns: unknown;
    blocks: unknown;
  }) =>
    `migration for module "${p.module}" makes column(s) NOT NULL that rows already in the table may have no value for, so the migration would fail at boot (--allow-destructive accepts data loss; it cannot make this run):\n${p.columns}\n` +
    `Say what those rows hold, at the TOP LEVEL of the .ddd file (outside \`system { … }\`):\n${p.blocks || '  migration "<name>" { <Aggregate>.<field> := <value> }'}\n` +
    `Or make the field optional (\`?\`); a default also covers a column that is added.`,
  /** One line of `loom.migration-destructive` for a column type change. */
  "loom.migration-destructive#type-change": (p: {
    table: string;
    column: string;
    from: string;
    to: string;
    query: string;
  }) =>
    `ALTER COLUMN ${p.table}.${p.column} TYPE ${p.to} (was ${p.from}) — fails on a stored value that is no ${p.to}, and may round one that is. List the values that do not read as ${p.to}:\n` +
    `      ${p.query}\n` +
    `    Rewrite them ahead of the change, in this same entry (it still needs the flag):\n` +
    `      migration "fix-…" { sql before "UPDATE ${p.table} SET ${p.column} = … WHERE …" }`,
  /** One line of `loom.migration-destructive` for a foreign key added to a
   *  column that already holds rows. */
  "loom.migration-destructive#foreign-key": (p: {
    table: string;
    column: string;
    target: string;
    query: string;
  }) =>
    `ADD FOREIGN KEY ${p.table}.${p.column} -> ${p.target} — fails on a row naming one that does not exist. List those rows:\n` +
    `      ${p.query}\n` +
    `    Repair or delete them ahead of the key, in this same entry (it still needs the flag):\n` +
    `      migration "fix-…" { sql before "UPDATE ${p.table} SET ${p.column} = … WHERE ${p.column} NOT IN (SELECT id FROM ${p.target})" }`,
  "loom.migration-destructive#table-dropped":
    'A dropped table whose aggregate, workflow or projection was renamed or moved to another context keeps its rows with a migration-block table step: migration "…" { <Old> -> <New> } for a rename, migration "…" { <OldContext>.<Old> -> <NewContext>.<New> } for a move. So does the table of an entity part or of a list field: migration "…" { <Aggregate>.<Old> -> <New> }.',
  /** A dropped table and a created one that differ only in plural. */
  "loom.migration-destructive#plural-changed": (p: {
    from: string;
    to: string;
    name: string;
    plural: string;
  }) =>
    `Table "${p.from}" would be dropped and "${p.to}" created: only the plural differs, and names are not inflected by rule. To keep "${p.from}", declare it: language Domain { term ${p.name} { plural: ${p.plural} } }`,
  "loom.migration-destructive#capability-tenant-owned":
    "Loom cannot infer which tenant owns a row written before tenancy, and a wrong guess hands it to another tenant, so there is no automatic backfill.",
  "loom.migration-destructive#capability-timestamped":
    "The real creation and update times of a row written before timestamping are unknown, so there is no automatic backfill.",
  "loom.migration-destructive#capability-attributed":
    "The real author of a row written before attribution is unknown, so there is no automatic backfill.",
  /** B-20b — a `unique (…)` index added to a table the baseline already has.
   *  Rows may already violate it, which fails the migration at boot and
   *  queues every later generation behind it.  Silenced by declaring a
   *  `sql before` step for the module in the same generation. */
  "loom.migration-unique-on-existing-table": (p: {
    module: unknown;
    table: unknown;
    columns: unknown;
    index: unknown;
    partial: unknown;
    query: string;
    storedTable: string;
    storedColumn: string;
  }) =>
    `migration for module "${p.module}": adds unique index ${p.index} on existing table ${p.table} (${p.columns})${p.partial}. Rows already stored may violate it — a duplicate fails CREATE UNIQUE INDEX at boot, the migration rolls back, and later generations queue behind it. List the duplicates:\n` +
    `    ${p.query}\n` +
    `If there are any, dedupe them AHEAD of the index in this same generation (declaring one silences this warning):\n` +
    `    migration "dedupe-…" { sql before "UPDATE ${p.storedTable} SET ${p.storedColumn} = … WHERE …" }`,
  "loom.migration-unique-on-existing-table#part": (p: {
    module: unknown;
    clauses: unknown;
    index: unknown;
    table: unknown;
    query: string;
    statement: string;
  }) =>
    `migration for module "${p.module}": ${p.clauses} of table ${p.table} may hold several stored parts of one owner, and holds at most one now (unique index ${p.index}). One owner with two fails CREATE UNIQUE INDEX at boot, the migration rolls back, and later generations queue behind it. List them:\n` +
    `    ${p.query}\n` +
    `If there are any, move or delete all but one AHEAD of the index in this same generation (declaring a step silences this warning). This keeps the part with the lowest id and deletes the others:\n` +
    `    migration "one-part" { sql before "${p.statement}" }`,
  /** An enum CHECK on an existing table lost a member (deleted or renamed in
   *  the `enum`) and no migration step accounts for it.  The constraint lands
   *  NOT VALID, so the deploy would succeed, but rows still holding a removed
   *  value fail to load on every backend and cannot be updated — so `ddd
   *  migrate add` refuses it (breaking-for-data) until a declared rename, a
   *  `sql` step or `--allow-destructive` accounts for it. */
  /** A change to a stored event (the history of an event-sourced aggregate or
   *  workflow) under which payloads already in the log no longer read. */
  "loom.migration-stored-event": (p: { module: unknown; changes: unknown }) =>
    `migration for module "${p.module}" changes stored events so that the event log no longer reads:\n${p.changes}\n` +
    `Events in the log are never rewritten: a new field must be optional or have a default, and any other change takes a new event name, with the old event still declared and applied. ` +
    `Only when no log can hold the old shape, record it with \`ddd migrate add <name> <file.ddd> --allow-destructive\`.`,
  "loom.migration-stored-json": (p: { module: unknown; changes: unknown }) =>
    `migration for module "${p.module}" changes the fields of data stored as JSON, and rows already stored no longer fit:\n${p.changes}\n` +
    `A migration block with a \`sql\` step naming the table answers it: complete and use the statement above, which is applied once with this migration. ` +
    `Making a new field optional, or giving it a default, needs no statement. ` +
    `When no stored row matters, record it with \`ddd migrate add <name> <file.ddd> --allow-destructive\`.`,
  "loom.migration-shared-table-rows": (p: { module: unknown; changes: unknown }) =>
    `migration for module "${p.module}" changes a shared table's subtypes, and rows already stored no longer fit:\n${p.changes}\n` +
    `When no stored row matters, record it with \`ddd migrate add <name> <file.ddd> --allow-destructive\`.`,
  "loom.migration-rename-unmade": (p: { module: unknown; changes: unknown }) =>
    `migration for module "${p.module}" declares renames that one migration cannot make:\n${p.changes}\n` +
    `Free a name first: rename it to one nothing uses, and record that alone with \`ddd migrate add\`. Then add the other steps, and record them.`,
  "loom.migration-row-security-on": (p: { module: unknown }) =>
    `context "${p.module}" turns \`rowSecurity\` on. Stop every running version of the app before this one starts: ` +
    `a version without the switch reads no tenant's rows once the policies stand, and its writes fail, while it still reports ready.`,
  "loom.migration-row-security-dropped": (p: { module: unknown }) =>
    `context "${p.module}" had \`rowSecurity:\` on its state resource, or takes over a table of a context that has, and now says nothing about it. ` +
    `The policies stay in the database until a migration takes them away, and an app that does not set the tenant would read no rows. ` +
    `Write \`rowSecurity: off\` there and record it with \`ddd migrate add\`: the next start removes the policies.`,
  "loom.migration-contained-rows": (p: { module: unknown; changes: unknown }) =>
    `migration for module "${p.module}" changes \`contains\` clauses whose parts are stored:\n${p.changes}\n` +
    `To delete the parts, record it with \`ddd migrate add <name> <file.ddd> --allow-destructive\`.`,
  /** A folded projection added to a context whose chain is already recorded:
   *  the events stored before this deployment never reach its fold. */
  "loom.migration-projection-column-start": (p: { name: unknown; fields: unknown }) =>
    `projection '${p.name}' already holds rows, so the new field(s) '${p.fields}' are filled with their start value: that is not what the rows would hold had they folded them from the beginning. To compute them from stored rows, select them in a \`migration\` block step \`${p.name} := from … select …\` before recording the migration.`,
  "loom.migration-projection-column-start#shared": (p: { name: unknown; fields: unknown }) =>
    `the field(s) '${p.fields}' of projection '${p.name}' are filled by shared events, and start with their start value: the shared events raised before this deployment are not in them. No migration step fills them; raise the events again if the rows need them.`,
  "loom.migration-sql-scope": (p: { migration: string }) =>
    `migration "${p.migration}" holds \`sql\` steps alone, so nothing says which context's tables they belong to. Add a step that names one of the context's aggregates, such as the backfill of a field of its.`,
  "loom.migration-sql-scope#several": (p: { migration: string; contexts: string }) =>
    `migration "${p.migration}" names declarations of ${p.contexts}, so nothing says which context's tables its \`sql\` steps belong to. Write one block per context.`,
  "loom.migration-projection-fill": (p: { name: unknown }) =>
    `folded projection '${p.name}' is new, and its fold sees only events raised after this deployment, so it would start empty beside rows that already exist. Say what it starts with, in a migration block:\n` +
    `    migration "add-${p.name}" { ${p.name} := from <Aggregate> as x select <key> = x.id, … }\n` +
    `or, to start it empty on purpose:\n` +
    `    migration "add-${p.name}" { ${p.name} empty }`,
  "loom.migration-enum-narrowed": (p: {
    module: unknown;
    enumName: unknown;
    table: unknown;
    column: unknown;
    check: unknown;
    removed: unknown;
    kept: unknown;
    firstRemoved: unknown;
  }) =>
    `migration for module "${p.module}": enum check ${p.check} on existing table ${p.table} no longer admits ${p.removed} in column ${p.column}. Rows already stored may still hold a removed value: such a row fails to load on every backend except node (python/java/.NET/elixir map the stored string onto the enum; a list route that reads it fails as a whole), node serves it off-contract, and any UPDATE of it is refused by the new check. Declare what the stored values become — a value rename updates every column that stores the enum:\n` +
    `    migration "rename-…" { ${p.enumName}.${p.firstRemoved} -> <one of ${p.kept}> }\n` +
    `or remap them yourself with a \`sql\` step in the same generation, or — when no row can hold a removed value — record it with --allow-destructive.`,
  "loom.migration-enum-narrowed#unchecked": (p: {
    module: unknown;
    enumName: unknown;
    table: unknown;
    column: unknown;
    removed: unknown;
    kept: unknown;
    firstRemoved: unknown;
  }) =>
    `migration for module "${p.module}": enum ${p.enumName} no longer has ${p.removed}, which column ${p.column} of existing table ${p.table} may still store. Such a row fails to load on every backend except node (python/java/.NET/elixir map the stored string onto the enum; a list route that reads it fails as a whole), and node serves it off-contract. Declare what the stored values become — a value rename updates every column that stores the enum:\n` +
    `    migration "rename-…" { ${p.enumName}.${p.firstRemoved} -> <one of ${p.kept}> }\n` +
    `or remap them yourself with a \`sql\` step in the same generation, or — when no row can hold a removed value — record it with --allow-destructive.`,
  /** A declared enum value rename whose enum is also stored where the
   *  generated UPDATEs cannot reach — inside a JSON column (a document-shaped
   *  aggregate's `data`, an embedded containment, a value object collapsed to
   *  one column) or an event-sourced stream's event payloads.  The relational
   *  columns are migrated; these are named so the author remaps them. */
  "loom.migration-enum-value-unmigrated": (p: {
    module: unknown;
    enumName: unknown;
    from: unknown;
    to: unknown;
    where: unknown;
  }) =>
    `migration for module "${p.module}": the rename ${p.enumName}.${p.from} -> ${p.to} updates every column that stores the enum, but ${p.enumName} is also stored inside JSON the generated UPDATEs do not rewrite:\n${p.where}\nA stored '${p.from}' there still fails to load. Remap it with a \`sql\` step in the same migration block (for example \`UPDATE … SET data = jsonb_set(data, '{<path>}', '"${p.to}"') WHERE data #>> '{<path>}' = '${p.from}'\`), or upcast the old value where the event is read. (This note stays after you do.)`,

  // ----------------------------------------------------------------------
  // src/ir/validate/checks/query-checks.ts
  // ----------------------------------------------------------------------
  "loom.seed-missing-field": (p: { aggregate: unknown; field: unknown }) =>
    `seed '${p.aggregate}': the row names no '${p.field}', which '${p.aggregate}' requires. Add it, or give the field a default.`,
  "loom.seed-missing-field#raw": (p: { aggregate: unknown; field: unknown }) =>
    `seed '${p.aggregate}': the row names no '${p.field}'. A \`raw\` row is inserted past ` +
    `'${p.aggregate}'s \`create\`, so nothing else fills it. Name it in the row, or seed through the domain path (without \`raw\`).`,
  "loom.seed-missing-field#raw-unwritable": (p: { aggregate: unknown; field: unknown }) =>
    `seed '${p.aggregate}': '${p.field}' is required, and a \`raw\` row can write neither a list nor a value object. ` +
    `Seed '${p.aggregate}' through the domain path (without \`raw\`).`,
  "loom.seed-unknown-field": (p: { aggregate: unknown; name: unknown; suggestion?: unknown }) =>
    `seed '${p.aggregate}.${p.name}': '${p.aggregate}' has no field '${p.name}', so the seeder would drop it.` +
    didYouMean(p.suggestion),
  "loom.seed-gate-unsatisfiable": (p: { dataset: unknown; aggregate: unknown; gate: unknown }) =>
    `seed ${p.dataset}: '${p.aggregate}' is created through its \`create\`, which is gated by ` +
    `\`requires ${p.gate}\`.  A seed runs as the system principal (no request user: every claim is ` +
    `absent, \`currentUser.isSystem\` is true), and the gate never admits that one, so the app ` +
    `would refuse its own row at first boot.  Admit it in the gate, ` +
    `\`requires currentUser.isSystem or ${p.gate}\`, or write the row past the \`create\` with ` +
    `\`seed … raw\`.`,
  "loom.seed-raw-non-literal-column": (p: { aggregate: unknown; name: unknown; value: unknown }) =>
    `seed raw '${p.aggregate}.${p.name}': a raw-seed column must be a scalar / enum / id ` +
    `literal (or 'now()'); the value '${p.value}' is computed at ` +
    `generate time, which the direct-INSERT seed path can't render. ` +
    `Use a literal value, or the domain seed path ('seed { … }' without 'raw').`,

  // ----------------------------------------------------------------------
  // src/language/validators/file-statements.ts,
  // src/language/ddd-document-validator.ts (the pre-scan)
  // ----------------------------------------------------------------------
  "loom.version-mismatch": (p: { file: unknown; written: unknown; current: unknown }) =>
    Number(p.written) > Number(p.current)
      ? `${p.file} is written for language version ${p.written}; this toolchain compiles version ${p.current}.  Upgrade the toolchain to compile it.`
      : `${p.file} is written for language version ${p.written}; this toolchain compiles version ${p.current}.  Changes from ${p.written} to ${p.current}: docs/versions/${p.current}.md`,
  "loom.version-missing": (p: { current: unknown }) =>
    `This file is a model root and does not say which language version it is written for.  Add 'version ${p.current}' as its first line.`,
  "loom.version-misplaced": () =>
    "'version' is the first statement of the file, before every import and declaration.  Move it to the top.",
  "loom.version-repeated": () =>
    "This file already states its language version.  Keep one 'version' line.",
  "loom.version-not-root": () =>
    "This file is imported by another file, so it is not a model root.  Only the root file states the language version: remove this line.",
  // ----------------------------------------------------------------------
  // src/macros/expander.ts
  // ----------------------------------------------------------------------
  "loom.version-field-collision": (p: { field: unknown; name: unknown }) =>
    `field '${p.field}' on aggregate '${p.name}' collides with Loom's optimistic-concurrency counter 'rowVersion' ` +
    `(column 'row_version'), an 'int' every save rewrites. Rename this field — 'version' is an ordinary field ` +
    `name — or declare it 'rowVersion: int' if you meant the concurrency counter.`,

  // ----------------------------------------------------------------------
  // src/api/evolve.ts
  // ----------------------------------------------------------------------
  "loom.diff-baseline-invalid": (p: { detail: unknown }) =>
    `The baseline source does not load (${p.detail}), so there is nothing to diff against. Pass the previous model as it was, or omit \`baseline\` for a first-run diff.`,
  "loom.migration-chain-invalid": (p: { detail: unknown }) =>
    `The migration chain does not read as one list: ${p.detail}`,

  // ----------------------------------------------------------------------
  // src/api/migrate.ts
  // ----------------------------------------------------------------------
  /** `loom_migration_record`'s name refusal: the name is not kebab-case, or
   *  the module already has a migration by that name.  The CLI prints the
   *  same detail for `ddd migrate add`. */
  "loom.migration-name-invalid": (p: { detail: unknown }) =>
    `The migration cannot be recorded under that name: ${p.detail}`,
} satisfies Record<string, MessageEntry>;
