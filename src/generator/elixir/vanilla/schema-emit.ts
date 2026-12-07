// ---------------------------------------------------------------------------
// Vanilla Ecto.Schema emit — per-aggregate `lib/<app>/<ctx>/<agg>.ex`.
// Per vanilla-foundation-tdd-plan.md.  Field mapping:
//
//   primitives + array-of-primitive map directly; system fields are skipped.
//   enum → `Ecto.Enum` with a values list;
//   valueobject → its leaf columns (`price_amount`, …, the shared schema) plus
//     a virtual `Loom.ValueObject` field in the constructor shape, composed and
//     decomposed by `<App>.Platform.RepoRecords` (records-emit.ts); inside an embed, the
//     jsonb value itself; id (foreign key reference) →
//     `:binary_id` column; optional wrapper unwraps the inner type.
// ---------------------------------------------------------------------------

import { partTableName } from "../../../ir/enrich/storage-names.js";
import { absenceProbe } from "../../../ir/plan/value-object-columns.js";
import type {
  AggregateIR,
  BoundedContextIR,
  ContainmentIR,
  EnrichedAggregateIR,
  EntityPartIR,
  EnumIR,
  ExprIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { directParentName } from "../../../ir/util/containment-parent.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import {
  effectiveSavingShape,
  resolveDataSourceConfig,
} from "../../../ir/util/resolve-datasource.js";
import { isValueCollectionType } from "../../../ir/util/value-collections.js";
import { elixirString, snake, upperFirst } from "../../../util/naming.js";
import type { SourceMapRecorder } from "../../_trace/sourcemap.js";
import { contextFile, platformTestFile } from "../layout.js";
import { quantifiesOver } from "./capability-filter.js";
import { namedRoutesToResidual, renderInvariantValidatorFn } from "./changeset-invariant-emit.js";
import { partConstraintLines } from "./changeset-validators.js";
import { exEctoIdType, exEctoJsonType, exEctoScalarType } from "./codec-spelling-ex.js";
import { LOOM_DATETIME_MODULE } from "./datetime-type-emit.js";
import { isVanillaDocAgg, renderDocSchema } from "./document-emit.js";
import { needsPureDomainCore, renderAggregatePureCore } from "./domain-core-emit.js";
import { isEventSourced } from "./eventsourced-emit.js";
import {
  isDiscriminatedTphBase,
  isTpcBase,
  isTphBase,
  isTphConcrete,
  tphBaseUnionFields,
  vanillaTableName,
} from "./inheritance-emit.js";
import { renderInspectImpl } from "./inspect-emit.js";
import { NORMALIZE_KEYS_DEFP } from "./key-normalize.js";
import { provColumn, provenancedFieldsOf } from "./provenance-emit.js";
import { ectoReadScope, renderSchemaReadScope } from "./read-scope-emit.js";
import { renderRecordsTest } from "./records-emit.js";
import {
  foreignRefCollFields,
  refCollFields,
  refCollRelationLine,
  renderRefRowSchema,
} from "./ref-collection-emit.js";
import { valueCollectionModule, valueCollectionsWithVo } from "./value-collection-schema-emit.js";
import { valueObjectColumnType } from "./value-object-type-emit.js";
/** An aggregate's nested entity-part containments are persisted RELATIONALLY
 *  (each part a child table the root `has_many`s + `cast_assoc`s, §11c) rather
 *  than folded inline as `embeds_many` jsonb — true only for a relational-shaped
 *  aggregate.  `shape: embedded` keeps the inline-embed path; `shape: document`
 *  is routed to `document-emit` before this is consulted.  Without `sys` the
 *  effective shape defaults to `relational` (the IR default). */
export function usesRelationalContainments(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  sys?: SystemIR,
): boolean {
  if (agg.contains.length === 0) return false;
  const resolved = sys ? resolveDataSourceConfig(agg as EnrichedAggregateIR, ctx, sys) : undefined;
  return effectiveSavingShape(agg as EnrichedAggregateIR, resolved) === "relational";
}

export function emitVanillaSchemas(
  appModule: string,
  ctx: BoundedContextIR,
  out: Map<string, string>,
  sys?: SystemIR,
  sourcemap?: SourceMapRecorder,
): void {
  const ctxModule = upperFirst(ctx.name);
  // Per-context enum-lookup table so the schema can pull each enum's
  // values list for the Ecto.Enum constraint.
  const enumsByName = new Map(enumPool(ctx).map((e) => [e.name, e]));
  const pool = ctx.aggregates;
  for (const agg of ctx.aggregates) {
    // Event-sourced aggregates have no state table — `eventsourced-emit.ts`
    // emits a plain in-memory struct for `<agg>.ex` instead.
    if (isEventSourced(agg)) continue;
    // A TPC (`ownTable`) abstract base owns NO physical table (each concrete is
    // standalone) — the migration emits no `<base>s` table for it, so an Ecto
    // schema over that phantom table would 500 on read.  The polymorphic
    // `find all <Base>` reader (repository-emit) delegates to the concrete
    // repos instead, so the base needs no schema at all.
    if (isTpcBase(agg, pool)) continue;
    const aggSnake = snake(agg.name);
    const ctxSnake = snake(ctx.name);
    const appSnake = appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());
    // The Postgres schema the table lands in (the migration creates it with
    // the SAME `resolveDataSourceConfig(...).schema` — owning context's schema
    // by default).  Setting `@schema_prefix` makes every Repo query/insert
    // through this module schema-qualified; without it Ecto hits `public.<t>`
    // while the migration created `<schema>.<t>`, so every query 500s.
    const schemaPrefix = sys
      ? resolveDataSourceConfig(agg as EnrichedAggregateIR, ctx, sys)?.schema
      : undefined;
    const isDoc = isVanillaDocAgg(agg, ctx, sys);
    const schemaModule = isDoc
      ? renderDocSchema(
          appModule,
          ctxModule,
          agg,
          pool,
          schemaPrefix,
          needsPureDomainCore(agg, ctx) ? renderAggregatePureCore(appModule, ctx, agg, sys) : [],
        )
      : renderSchema(appModule, ctxModule, agg, enumsByName, schemaPrefix, ctx, sys, pool);
    // A reference collection over a FOREIGN target (no schema in this context)
    // is a `has_many` onto its join-row schema — emit that module beside the
    // owner, in the owner's Postgres schema (where the migration creates the
    // join table).
    if (!isDoc) {
      for (const rc of foreignRefCollFields(agg, pool)) {
        out.set(
          contextFile(appSnake, ctxSnake, `${rc.assoc.joinTable}.ex`),
          renderRefRowSchema(appModule, ctxModule, rc, schemaPrefix),
        );
      }
    }
    // Append the Inspect-protocol redaction impl (sensitive-field leak guard)
    // after the schema module — emitted only for an aggregate carrying a
    // sensitive leaf; `null` otherwise, so unaffected aggregates stay
    // byte-identical.  Rendered from the IR's synthesized `inspect` member, so
    // the redaction contract matches the TS/.NET backends exactly.
    const inspectImpl = renderInspectImpl(appModule, ctxModule, agg as EnrichedAggregateIR, ctx);
    // An app that stores a value object as leaf columns carries the generated
    // test of the rule `<App>.Platform.RepoRecords` composes it by.
    if (schemaModule.includes("def __value_columns__")) {
      out.set(platformTestFile("RepoRecords"), renderRecordsTest(appModule));
      out.set("test/test_helper.exs", "ExUnit.start()\n");
    }
    const schemaPath = contextFile(appSnake, ctxSnake, `${aggSnake}.ex`);
    const schemaContent = inspectImpl ? `${schemaModule}\n${inspectImpl}` : schemaModule;
    out.set(schemaPath, schemaContent);
    sourcemap?.file(schemaPath, schemaContent, agg.origin, `${ctx.name}.${agg.name}`);
    // Each entity part (`entity Line { … }`) becomes either an `embedded_schema`
    // module the aggregate `embeds_many`/`embeds_one`s (stored inline as the
    // parent's jsonb column) on an `shape: embedded` aggregate, OR a real
    // table-backed schema with a `belongs_to` back to its owner on a relational
    // aggregate (§11c — the runtime side of the child-table migration).
    const relational = usesRelationalContainments(agg, ctx, sys);
    for (const part of agg.parts) {
      out.set(
        contextFile(appSnake, ctxSnake, `${snake(part.name)}.ex`),
        renderPartSchema(
          appModule,
          ctxModule,
          part,
          enumsByName,
          relational,
          agg,
          voColumnsOf(ctx, relational),
          ctx,
        ),
      );
    }
  }
}

/** Schema line for one containment.  On an embedded aggregate the part folds
 *  inline (`embeds_many`/`embeds_one`); on a relational aggregate (§11c) it is a
 *  child table the root `has_many`s/`has_one`s with `on_replace: :delete` so
 *  `cast_assoc` gives replace-on-update semantics (mirroring the value-object
 *  collection `has_many`).  The FK is `<owner>_id` — the exact column the shared
 *  child-table migration emits (`migrations-builder.ts` `tableForPart`). */
function containmentLine(
  appModule: string,
  ctxModule: string,
  c: ContainmentIR,
  ownerName: string,
  relational: boolean,
): string {
  const partMod = `${appModule}.${ctxModule}.${upperFirst(c.partName)}`;
  if (relational) {
    const fk = `${snake(ownerName)}_id`;
    const rel = c.collection ? "has_many" : "has_one";
    return `    ${rel} :${snake(c.name)}, ${partMod}, foreign_key: :${fk}, on_replace: :delete`;
  }
  return c.collection
    ? `    embeds_many :${snake(c.name)}, ${partMod}`
    : `    embeds_one :${snake(c.name)}, ${partMod}`;
}

/** An entity part as an Ecto schema.  On an embedded owner it is an
 *  `embedded_schema` the parent `cast_embed`s/`embeds_*`s (one jsonb column); on
 *  a relational owner (§11c) it is a real `schema "<plural(part)>"` table the
 *  parent `has_many`s/`cast_assoc`s, carrying a `belongs_to` back to its owner
 *  (the `<owner>_id` FK the shared child-table migration emits).  The wire shape
 *  — `@derive {Jason.Encoder, only: …}` — is identical either way (id + scalar
 *  fields + containments); the synthetic owner FK / `belongs_to` are stripped. */
function renderPartSchema(
  appModule: string,
  ctxModule: string,
  part: EntityPartIR,
  enumsByName: Map<string, EnumIR>,
  relational = false,
  // The owning aggregate — needed on a relational owner to resolve a nested
  // part's DIRECT parent (a sibling part's table, not the aggregate root), so a
  // part-in-part FK lines up with the shared migration's `tableForPart` DDL.
  agg?: AggregateIR,
  voColumns?: VoColumns,
  ctx?: BoundedContextIR,
): string {
  const moduleName = `${appModule}.${ctxModule}.${upperFirst(part.name)}`;
  // A part's own value-object collections.  On a relational owner each is a
  // `has_many` onto its child schema over the part's id-less child table
  // (`rule_conditions`, FK `rule_id`), cast through `cast_assoc` with each
  // element's position stamped as its `ordinal`.  On an embedded owner the part
  // is itself inline jsonb, so the list is an `{:array, :map}` field beside its
  // scalars.
  const valueRows = relational && ctx ? valueCollectionsWithVo(part, ctx) : [];
  const valueRowFields = new Set(valueRows.map(({ vc }) => vc.fieldName));
  const valueRowLines = valueRows.map(({ vc }) => {
    const childMod = valueCollectionModule(appModule, ctx!, vc);
    return `    has_many :${snake(vc.fieldName)}, ${childMod}, foreign_key: :${vc.parentFk}, on_replace: :delete, preload_order: [asc: :ordinal]`;
  });
  const inlineValueLines = relational
    ? []
    : part.fields
        .filter((f) => isValueCollectionType(f.type))
        .map((f) => `    field :${snake(f.name)}, ${mapTypeToEcto(f.type, enumsByName)}`);
  // A part's `createdAt` / `updatedAt` are ordinary declared columns: nothing
  // stamps a part (the audit lifecycle stamps the root only), the shared
  // migration emits them as plain columns, and the wire list below names them —
  // so they are schema fields the changeset casts, unlike the root's.
  const fieldLines = [
    ...part.fields.map((f) => renderFieldLine(f, enumsByName, PART_SYSTEM_FIELDS, voColumns)),
    ...inlineValueLines,
  ]
    .filter(Boolean)
    .join("\n");
  // Part-in-part containment.  On a relational owner it is a `has_many`/`has_one`
  // to the nested part's OWN child table (§11c deep-nesting — the migration
  // already emits that grandchild table, FK'd to THIS part); on an embedded owner
  // it stays an inline `embeds_many`/`embeds_one` jsonb fold.
  const containLines = (part.contains ?? [])
    .map((c) => containmentLine(appModule, ctxModule, c, part.name, relational))
    .join("\n");
  // Relational: the parent association — `belongs_to :<direct-parent>` with the
  // migration's `<direct-parent>_id` FK.  For a NESTED part the direct parent is
  // a sibling part (`directParentName`), not the aggregate root, so the FK
  // targets the sibling's table exactly as `tableForPart` FKs it.  Stripped from
  // the wire by `@derive only`.
  const ownerName = relational
    ? agg
      ? directParentName(agg, part.name, part.parentName)
      : part.parentName
    : part.parentName;
  const belongsToLine = relational
    ? `    belongs_to :${snake(ownerName)}, ${appModule}.${ctxModule}.${upperFirst(ownerName)}, foreign_key: :${snake(ownerName)}_id, type: :binary_id`
    : "";
  const schemaBody = [fieldLines, containLines, valueRowLines.join("\n"), belongsToLine]
    .filter(Boolean)
    .join("\n");
  // Cast list: scalar columns only.  A nested containment round-trips via
  // `cast_assoc` on a relational owner (its own child rows) or `cast_embed` on an
  // embedded owner (inline jsonb).
  const castCols = part.fields
    .filter(
      (f) =>
        !PART_SYSTEM_FIELDS.has(f.name) &&
        !valueRowFields.has(f.name) &&
        mapTypeToEcto(f.type, enumsByName),
    )
    .map((f) => `:${snake(f.name)}`);
  const castAssocVerb = relational ? "cast_assoc" : "cast_embed";
  const castEmbeds = [
    ...(part.contains ?? []).map((c) => `    |> ${castAssocVerb}(:${snake(c.name)})`),
    ...valueRows.map(
      ({ vc }) =>
        `    |> cast_assoc(:${snake(vc.fieldName)}, with: &${valueCollectionModule(appModule, ctx!, vc)}.changeset/2)`,
    ),
  ].join("\n");
  // Wire shape: id, scalar fields, then containment names (the
  // `@derive Jason.Encoder` atom list).
  const wireAtoms = [
    ":id",
    ...part.fields
      .filter((f) => mapTypeToEcto(f.type, enumsByName))
      .map((f) => `:${snake(f.name)}`),
    ...(part.contains ?? []).map((c) => `:${snake(c.name)}`),
  ].join(", ");
  // A part-level `check` / `invariant` is enforced HERE or nowhere: this
  // `changeset/2` is what the owner's `cast_embed`/`cast_assoc` runs (M-T6.55
  // F14 — it used to only `cast`, while node/.NET/java/python assert both forms
  // at the part's domain floor).  Same two-carrier split as the aggregate
  // changeset: an unnamed single-field rule takes its native `validate_*`
  // line; everything else (cross-field, guarded, named) routes to the
  // part's own `validate_invariants/1`, so neither double-emits.
  const partInvariants = part.invariants ?? [];
  const nativeLines = partConstraintLines({
    fields: part.fields,
    invariants: partInvariants.filter((inv) => !namedRoutesToResidual(inv)),
  });
  const invariantFn = renderInvariantValidatorFn(
    // `derived` rides along since #3023 — a part's own `derived` must be
    // inlinable in its invariants for the same reason the aggregate's is
    // (`data.<name>` is not a struct key; the fallback is a runtime KeyError).
    { invariants: partInvariants, fields: part.fields, derived: part.derived ?? [] },
    `${appModule}.${ctxModule}`,
  );
  const validateBlock = [
    ...nativeLines,
    ...(invariantFn ? ["    |> validate_invariants()"] : []),
  ].join("\n");
  const castBlock = [castEmbeds, validateBlock].filter(Boolean).join("\n");
  const valueColumnsFn =
    relational && voColumns
      ? renderValueColumnsFn(
          part.fields
            .filter((f) => !PART_SYSTEM_FIELDS.has(f.name))
            .map((f) => valueObjectColumns(f, voColumns, enumsByName)?.spec)
            .filter((x): x is string => !!x),
        )
      : "";
  // Relational parts live in a real table (`@foreign_key_type` for the
  // `belongs_to`); embedded parts stay an `embedded_schema`.
  const schemaDecl = relational
    ? `  @foreign_key_type :binary_id\n  @derive {Jason.Encoder, only: [${wireAtoms}]}\n  schema "${partTableName(part)}" do`
    : `  @derive {Jason.Encoder, only: [${wireAtoms}]}\n  embedded_schema do`;
  return `# Auto-generated.
defmodule ${moduleName} do
  @moduledoc false
  use Ecto.Schema
  import Ecto.Changeset

  @primary_key {:id, UUIDv7, autogenerate: true}
${schemaDecl}
${schemaBody}
  end
${valueColumnsFn}
  @doc false
  def changeset(struct, attrs) do
    attrs = __normalize_keys(attrs)${valueRows.length > 0 ? `\n    attrs = __stamp_ordinals(attrs, [${valueRows.map(({ vc }) => `:${snake(vc.fieldName)}`).join(", ")}])` : ""}

    struct
    |> cast(attrs, [${castCols.join(", ")}])${castBlock ? `\n${castBlock}` : ""}
  end
${invariantFn ? `\n${invariantFn}\n` : ""}
${NORMALIZE_KEYS_DEFP}${valueRows.length > 0 ? `\n\n${STAMP_ORDINALS_DEFP}` : ""}
end
`;
}

/** Stamp each value-collection element with its list position (the child
 *  row's `ordinal`) before `cast_assoc`.  Runs after `__normalize_keys/1`, so a
 *  field is looked up by its string key (controller) or atom key (op body);
 *  the ordinal takes the element's own key type, since `cast` rejects a map
 *  mixing both.  An element that is already a struct (a loaded row) is left
 *  alone — its `ordinal` is set. */
const STAMP_ORDINALS_DEFP = `  defp __stamp_ordinals(attrs, fields) when is_map(attrs) do
    Enum.reduce(fields, attrs, fn field, acc ->
      key = if Map.has_key?(acc, Atom.to_string(field)), do: Atom.to_string(field), else: field

      case Map.fetch(acc, key) do
        {:ok, items} when is_list(items) ->
          stamped =
            items
            |> Enum.with_index()
            |> Enum.map(fn
              {%{__struct__: _} = item, _i} -> item
              {%{} = item, i} ->
                ordinal = if Enum.any?(Map.keys(item), &is_atom/1), do: :ordinal, else: "ordinal"
                Map.put(item, ordinal, i)

              {item, _i} -> item
            end)

          Map.put(acc, key, stamped)

        _ -> acc
      end
    end)
  end

  defp __stamp_ordinals(attrs, _fields), do: attrs`;

const SYSTEM_FIELDS: ReadonlySet<string> = new Set(["id", "createdAt", "updatedAt"]);
/** A part's only system field is its `id` — see `renderPartSchema`. */
const PART_SYSTEM_FIELDS: ReadonlySet<string> = new Set(["id"]);

function renderSchema(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  enumsByName: Map<string, EnumIR>,
  schemaPrefix?: string,
  ctx?: BoundedContextIR,
  sys?: SystemIR,
  pool: readonly AggregateIR[] = ctx?.aggregates ?? [agg],
): string {
  const moduleName = `${appModule}.${ctxModule}.${upperFirst(agg.name)}`;
  // Aggregate-inheritance (inheritance.md): a TPH (`sharedTable`) base OR
  // concrete points at ONE shared table named for the abstract base (the
  // migration names it `plural(snake(base.name))`), NOT the aggregate's own
  // pluralised name.  `vanillaTableName` resolves a concrete to its base.
  // Pointing a TPH concrete's schema at `customers` (a table the migration
  // never creates) is exactly the §8 runtime 500.
  const tableName = vanillaTableName(agg, pool);
  // TPH base/concrete carry the `kind` discriminator (a real text column the
  // shared migration adds).  The concrete filters reads by it + stamps it on
  // insert (repository-emit); the base reads it to hydrate per subtype.  A
  // childless base's table has no `kind` column (`isDiscriminatedTphBase`).
  const isTph = isDiscriminatedTphBase(agg, pool) || isTphConcrete(agg, pool);
  const kindLine = isTph ? "    field :kind, :string" : "";
  // The schema's declared fields.  A TPH BASE must declare the UNION of every
  // subtype's columns (its own + each concrete's own) so the polymorphic reader
  // can SELECT them off the shared table; a concrete already carries its merged
  // `[...base, ...own]` fields from enrichment.
  const schemaFields = isTphBase(agg, pool) ? tphBaseUnionFields(agg, pool) : agg.fields;
  // `X id[]` reference collections are NOT stored columns — they live in join
  // tables and are wired below as `many_to_many` relationships.  Drop them from
  // the plain `field` lines (the migration emits no such column, so a
  // `{:array, :binary_id}` field would query a phantom column → runtime 500).
  const voColumns = ctx ? voColumnsOf(ctx, true) : undefined;
  const declaredLines = schemaFields
    .filter((f) => !isRefCollectionType(f.type))
    .map((f) => renderFieldLine(f, enumsByName, SYSTEM_FIELDS, voColumns))
    .filter(Boolean);
  // A TPH base reads every subtype's rows, so a value object only a concrete
  // declares is absent on the other kinds' rows: optional here whatever its
  // declared optionality.
  const baseOwn = new Set(agg.fields.map((f) => f.name));
  const valueColumnsFn = voColumns
    ? renderValueColumnsFn(
        schemaFields
          .filter((f) => !SYSTEM_FIELDS.has(f.name))
          .map(
            (f) =>
              valueObjectColumns(
                f,
                voColumns,
                enumsByName,
                isTphBase(agg, pool) && !baseOwn.has(f.name),
              )?.spec,
          )
          .filter((x): x is string => !!x),
      )
    : "";
  // `many_to_many :party, App.Ctx.Pokemon, join_through: "<schema>.trainer_party", …`
  // — the runtime side of the already-correct join migration.
  // A FOREIGN target (no schema in this context) is a `has_many` onto its
  // join-row schema instead — see `isForeignRefColl`.
  const refCollLines = refCollFields(agg).map((rc) =>
    refCollRelationLine(appModule, ctxModule, rc, pool),
  );
  // Co-located provenance backing columns — one `<field>_provenance` jsonb
  // (the pass-through `Provenance.Json` Ecto type) per provenanced field,
  // holding the current lineage persisted on the row.  Never cast from client
  // attrs (server-managed); the named-op persist `put_change`s it directly.
  const provLines = provenancedFieldsOf(agg).map(
    (f) => `    field :${provColumn(f.name)}, ${appModule}.Provenance.Json`,
  );
  // Audit timestamp fields (`createdAt`/`updatedAt`, from `with audit`/`auditable`)
  // are lifecycle-stamped onto the changeset (see `stampPutChanges` in
  // `context-emit.ts` / `repository-emit.ts`), so they must be REAL schema
  // fields the stamp can `put_change`.  When present we emit them as explicit
  // `field :created_at|:updated_at, :utc_datetime` (mapped to the audit columns
  // the shared migration adds).
  const hasCreatedAt = agg.fields.some((f) => f.name === "createdAt");
  const hasUpdatedAt = agg.fields.some((f) => f.name === "updatedAt");
  const auditTsLines = [
    ...(hasCreatedAt ? [`    field :created_at, ${LOOM_DATETIME_MODULE}`] : []),
    ...(hasUpdatedAt ? [`    field :updated_at, ${LOOM_DATETIME_MODULE}`] : []),
  ];
  const fieldLines = [...declaredLines, ...auditTsLines, ...provLines].join("\n");
  // Entity containments (`contains items: Item[]`) → `embeds_many`/`embeds_one`
  // over the part's `embedded_schema` module on an embedded aggregate (stored
  // inline in one jsonb column), or `has_many`/`has_one` onto the part's
  // table-backed schema on a relational aggregate (§11c).
  // Embedded-op bodies append the part struct + `put_embed` (`context-emit.ts`).
  const relational = ctx ? usesRelationalContainments(agg, ctx, sys) : false;
  const containLines = agg.contains
    .map((c) => containmentLine(appModule, ctxModule, c, agg.name, relational))
    .join("\n");
  // Value-object collections (`charges: Money[]`) → `has_many` onto the child
  // schema owning the id-less child table, `preload_order` by `:ordinal` so the
  // array round-trips in declared order; `on_replace: :delete` gives the
  // changeset's `cast_assoc` replace-on-update semantics (delete-then-reinsert,
  // mirroring the TS/.NET repositories).
  const valueCollectionLines = ctx
    ? valueCollectionsWithVo(agg, ctx)
        .map(({ vc }) => {
          const childMod = valueCollectionModule(appModule, ctx, vc);
          return `    has_many :${snake(vc.fieldName)}, ${childMod}, foreign_key: :${vc.parentFk}, on_replace: :delete, preload_order: [asc: :ordinal]`;
        })
        .join("\n")
    : "";
  const refCollBlock = refCollLines.join("\n");
  const schemaBody = [kindLine, fieldLines, refCollBlock, containLines, valueCollectionLines]
    .filter(Boolean)
    .join("\n");
  const prefixLine = schemaPrefix ? `  @schema_prefix ${JSON.stringify(schemaPrefix)}\n` : "";

  // Pure domain core (`create/1` + `<op>/2`) — emitted only for an aggregate
  // a unit test reaches (its own `test "..."` blocks, or a sibling's test body
  // that constructs it), so the generated ExUnit suite can run the domain
  // logic in memory (no DB).  See `domain-core-emit.ts`.
  const pureCore =
    ctx && needsPureDomainCore(agg, ctx) ? renderAggregatePureCore(appModule, ctx, agg, sys) : [];
  const pureCoreBlock = pureCore.length > 0 ? `\n${pureCore.join("\n")}\n` : "";
  // Every read of the aggregate starts from `base_query/0`; the bypassable
  // restrictions ride `Repo.prepare_query/3` (read-scope-emit.ts).
  const readScopeBlock = renderSchemaReadScope(
    ectoReadScope(agg, pool, `${appModule}.${ctxModule}`),
    !!ctx && quantifiesOver(agg, ctx),
  );

  return `# Auto-generated.
defmodule ${moduleName} do
  @moduledoc false
  use Ecto.Schema

  @primary_key {:id, UUIDv7, autogenerate: true}
  @foreign_key_type :binary_id
${prefixLine}
  schema "${tableName}" do
${schemaBody}
  end
${valueColumnsFn}${readScopeBlock}${pureCoreBlock}end
`;
}

interface AggField {
  name: string;
  type: TypeIR;
  optional?: boolean;
  default?: ExprIR;
}

/** What a single value-object column needs to render its canonical-shape
 *  type: the value objects (and enums) reachable from the context. */
interface VoColumns {
  readonly vos: ReadonlyMap<string, ValueObjectIR>;
  readonly enums: ReadonlyMap<string, EnumIR>;
  /** True on a table-backed schema: a value object is its leaf columns plus
   *  a virtual field (D-ONE-SCHEMA).  False inside an embed, whose value
   *  objects live in the parent's jsonb. */
  readonly leafColumns: boolean;
}

function voColumnsOf(ctx: BoundedContextIR, leafColumns: boolean): VoColumns {
  return {
    vos: new Map(valueObjectPool(ctx).map((v) => [v.name, v])),
    enums: new Map(enumPool(ctx).map((e) => [e.name, e])),
    leafColumns,
  };
}

/** A stored value-object field on a table-backed schema: its leaf columns
 *  (`field :price_amount, :decimal`, a nested value object prefix-chained —
 *  exactly the columns `MigrationsIR` flattens it into) and the virtual field
 *  domain code reads (`field :price, Loom.ValueObject, …, virtual: true`), plus
 *  the `__value_columns__/0` entry `<App>.Platform.RepoRecords` composes and decomposes it
 *  through (records-emit.ts). */
export interface ValueObjectColumns {
  readonly lines: readonly string[];
  /** `{:price, {probe, [entry]}}`. */
  readonly spec: string;
}

/** `null` when the field is not a resolvable single value object. */
export function valueObjectColumns(
  field: AggField,
  voColumns: Pick<VoColumns, "vos" | "enums">,
  enumsByName: Map<string, EnumIR>,
  forceOptional = false,
): ValueObjectColumns | null {
  const voName = singleValueObjectName(field.type);
  if (!voName) return null;
  const columnType = valueObjectColumnType(voName, voColumns.vos, voColumns.enums);
  if (!columnType) return null;
  const optional = forceOptional || !!field.optional || field.type.kind === "optional";
  const name = snake(field.name);
  const leafLines: string[] = [];
  const node = valueObjectNode(voName, name, optional, voColumns.vos, enumsByName, leafLines, []);
  if (!node) return null;
  return {
    lines: [`    field :${name}, ${columnType}, virtual: true`, ...leafLines],
    spec: `{:${name}, ${node}}`,
  };
}

/** One value-object node: pushes its leaf `field` lines and returns its
 *  `{probe, [entry]}` term.  `probe` is `nil` for a required node; for an
 *  optional one it lists the columns whose all-NULL reads as absent
 *  (`absenceProbe`).  The column names follow `flattenValueObject` in the
 *  migrations builder (`<prefix>_<snake(field)>`). */
function valueObjectNode(
  voName: string,
  prefix: string,
  optional: boolean,
  vos: ReadonlyMap<string, ValueObjectIR>,
  enumsByName: Map<string, EnumIR>,
  leafLines: string[],
  stack: readonly string[],
): string | null {
  const vo = vos.get(voName);
  if (!vo || stack.includes(voName)) return null;
  const entries = vo.fields.map((vf) => {
    const column = prefix ? `${prefix}_${snake(vf.name)}` : snake(vf.name);
    const vfOptional = !!vf.optional || vf.type.kind === "optional";
    const inner = vf.type.kind === "optional" ? vf.type.inner : vf.type;
    if (inner.kind === "valueobject") {
      const nested = valueObjectNode(inner.name, column, vfOptional, vos, enumsByName, leafLines, [
        ...stack,
        voName,
      ]);
      if (nested) return `{:${snake(vf.name)}, ${nested}}`;
    }
    leafLines.push(
      `    field :${column}, ${mapTypeToEcto(inner, enumsByName) ?? exEctoJsonType()}`,
    );
    return `{:${snake(vf.name)}, :${column}}`;
  });
  const probe = optional
    ? `[${absenceProbe(
        prefix,
        { kind: "valueobject", name: voName },
        { enums: [], valueObjects: [...vos.values()] },
      )
        .map((l) => `:${l.column}`)
        .join(", ")}]`
    : "nil";
  return `{${probe}, [${entries.join(", ")}]}`;
}

/** The `__value_columns__/0` clause for a schema's stored value objects, or
 *  "" when it has none. */
export function renderValueColumnsFn(specs: readonly string[]): string {
  if (specs.length === 0) return "";
  return `
  @doc false
  # The stored value objects as leaf columns — read by ${"`"}<App>.Platform.RepoRecords${"`"}.
  def __value_columns__, do: [${specs.join(", ")}]
`;
}

function renderFieldLine(
  field: AggField,
  enumsByName: Map<string, EnumIR>,
  skip: ReadonlySet<string> = SYSTEM_FIELDS,
  voColumns?: VoColumns,
): string {
  // Skip system-provided fields.  Reference-collection arrays (`X id[]`) are
  // filtered out by the caller before this point — they live in join tables and
  // are emitted as `many_to_many` relationships, not stored columns.
  if (skip.has(field.name)) return "";
  // Value-object collection arrays (`charges: Money[]`) persist as a `has_many`
  // child schema (emitted separately), NOT a `{:array, :map}` column — skip the
  // scalar field line; `renderSchema` adds the `has_many` instead.
  if (isValueCollectionType(field.type as TypeIR)) return "";
  // A single value object is typed `Loom.ValueObject` (value-object-type-emit.ts),
  // so a loaded, a posted and a constructed value are one canonical shape.  On
  // a table-backed schema it is a VIRTUAL field over its leaf columns
  // (`valueObjectColumns`); inside an embed it is the stored jsonb value.
  const voType = singleValueObjectName(field.type);
  const voColumnType =
    voType && voColumns ? valueObjectColumnType(voType, voColumns.vos, voColumns.enums) : null;
  if (voColumnType && voColumns?.leafColumns) {
    const cols = valueObjectColumns(field, voColumns, enumsByName);
    if (cols) return cols.lines.join("\n");
  }
  const ectoType = voColumnType || mapTypeToEcto(field.type, enumsByName);
  if (!ectoType) return "";
  // A declared Loom default (`field: T = <lit>`) becomes the Ecto schema
  // `default:` so a fresh `%Agg{}` carries it — `base_changeset` then
  // satisfies `validate_required` even when the caller omits the field, and
  // `create/1`'s `apply_action` returns the defaulted value (F6 in
  // https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/test-parity-generated-backends.md).
  const def = field.default ? renderEctoDefault(field.default) : null;
  return `    field :${snake(field.name)}, ${ectoType}${def ? `, default: ${def}` : ""}`;
}

/** The value object a (possibly optional) single-VO field holds, else null. */
function singleValueObjectName(t: TypeIR): string | null {
  if (t.kind === "optional") return singleValueObjectName(t.inner);
  return t.kind === "valueobject" ? t.name : null;
}

/** Render a simple literal default to its Ecto `default:` value, or `null`
 *  for a non-literal default (skipped — keeps the field's struct default
 *  unset rather than emitting an expression Ecto can't evaluate at compile
 *  time), except an enum case, which is an atom.  Shared with the DOCUMENT
 *  embed (`document-emit.ts`), whose `<Agg>.Data` fields need the same
 *  treatment for the same reason. */
export function renderEctoDefault(e: ExprIR): string | null {
  // An enum case is an `Ecto.Enum` atom in its declared casing — the same
  // spelling as the field's `values:` list.
  if (e.kind === "ref" && e.refKind === "enum-value") return `:${e.name}`;
  if (e.kind !== "literal") return null;
  switch (e.lit) {
    case "string":
      // Through the shared escaping funnel: an unescaped `#{` in a `.ddd`
      // default would INTERPOLATE in the schema module body (evaluated at
      // `mix compile` time), not read as text.
      return elixirString(e.value);
    case "money":
    case "decimal":
      return `Decimal.new(${JSON.stringify(e.value)})`;
    case "bool":
      return e.value;
    case "null":
      return "nil";
    case "int":
    case "long":
      return e.value;
    default:
      // `now` (and anything non-static) can't be a compile-time Ecto default.
      return null;
  }
}

/** An Ecto field type split into the TYPE term and the `field/3` OPTIONS that
 *  must accompany it.  The split exists because `Ecto.Enum` carries its
 *  `values:` as an OPTION OF `field/3`, never as a third tuple element — so a
 *  collection of enums is `field :x, {:array, Ecto.Enum}, values: [...]`, and
 *  wrapping the joined `"Ecto.Enum, values: [...]"` string in `{:array, …}`
 *  produced `{:array, Ecto.Enum, [values: …]}`, which Ecto rejects at compile
 *  time ("invalid type … for field").  Keeping the option OUT of the type term
 *  lets `array` wrap the type and carry the option up to the field line. */
interface EctoFieldType {
  /** The Ecto type term (`:string`, `Ecto.Enum`, `{:array, Ecto.Enum}`, …). */
  readonly type: string;
  /** `field/3` options that belong with the type (`values: [...]`), or "". */
  readonly opts: string;
}

/** The type + options split for a Loom type, or `null` for an unmappable one. */
function mapTypeToEctoParts(t: TypeIR, enumsByName: Map<string, EnumIR>): EctoFieldType | null {
  if (t.kind === "enum") {
    const en = enumsByName.get(t.name);
    if (!en) return { type: ":string", opts: "" };
    // Ecto.Enum values use the DECLARED casing (`:Passed`), not snake — the
    // cross-backend wire contract (and the OpenAPI spec) carries the declared
    // value, so casting `"Passed"` must succeed and the dumped/loaded value must
    // round-trip as `"Passed"` (Jason encodes the atom back to the declared
    // string).  Snake-casing here made the field reject every wire value → 422
    // "is invalid".  Value names are grammar identifiers → valid unquoted atoms;
    // `:"Passed"` would trip Elixir's "quotes not required" warning under -Werror.
    return { type: "Ecto.Enum", opts: `values: [${en.values.map((v) => `:${v}`).join(", ")}]` };
  }
  if (t.kind === "array") {
    const inner = mapTypeToEctoParts(t.element, enumsByName);
    if (!inner) return null;
    // The element's OPTIONS ride up to the field line unchanged — `values:` is
    // an option of `field/3`, and Ecto applies it to the array's element type.
    return { type: `{:array, ${inner.type}}`, opts: inner.opts };
  }
  if (t.kind === "optional") return mapTypeToEctoParts(t.inner, enumsByName);
  const plain = mapLeafTypeToEcto(t);
  return plain === null ? null : { type: plain, opts: "" };
}

/** The `field :name, <here>` text for a Loom type — the type term followed by
 *  any `field/3` options it carries — or `null` when the type has no column. */
export function mapTypeToEcto(t: TypeIR, enumsByName: Map<string, EnumIR>): string | null {
  const parts = mapTypeToEctoParts(t, enumsByName);
  if (!parts) return null;
  return parts.opts ? `${parts.type}, ${parts.opts}` : parts.type;
}

/** Leaf (non-enum, non-array, non-optional) Loom type → Ecto type term — the
 *  Ecto spelling of the `Codec` fact's column (`codec-spelling-ex.ts`): a
 *  `datetime` is the millisecond `Loom.Datetime` (RS-38), a `date` a calendar
 *  `%Date{}`, a `File` its FileRef map over the fact's JSON column. */
function mapLeafTypeToEcto(t: TypeIR): string | null {
  switch (t.kind) {
    case "primitive":
      return exEctoScalarType(t.name);
    case "id":
      // X id → FK column of the target's key type; the column itself is
      // enough for wire shape parity (the agg JSON includes the FK value).
      return exEctoIdType();
    case "valueobject":
      // VO → the JSON column for a caller with no value-object table to build
      // the canonical `Loom.ValueObject` column type from (projection rows,
      // dispatch params).  An aggregate or part column renders through
      // `valueObjectColumnType` instead (`renderFieldLine`).
      return exEctoJsonType();
    default:
      return null;
  }
}
