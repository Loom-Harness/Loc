// ---------------------------------------------------------------------------
// Vanilla `shape: document` persistence (DEBT-07) — the plain-Ecto counterpart
// of the node/dotnet/python/java document emit.
//
// A document-shaped aggregate persists as ONE jsonb column — the canonical
// `(id, data, version)` table the migrations-builder already emits — instead of
// the normalised table-per-entity tree.  Route A: the blob is a TYPED
// `embeds_one :data, <Agg>.Data` embedded schema (`renderDocDataSchema`), so
// `row.data` rehydrates into a `%<Agg>.Data{}` struct carrying every domain
// field.  Validation lives on that embed's `changeset/2` (cast + `cast_embed` +
// the same invariant validators the relational `base_changeset` runs); the root
// `<Agg>Changeset.document_changeset/3` casts inbound attrs INTO the embed
// (`on_replace: :update` giving merge-on-update semantics) and stamps `version`.
// Enums stay `:string` and value objects stay `:map` inside `<Agg>.Data`, and
// `@primary_key false` keeps `id` out of the blob, so the stored jsonb keys +
// the wire remain byte-identical to the pre-Route-A map path.  Reads project the
// struct back through `serialize/1` (snake-cased jsonb keys → camelCase wire).
//
// Beyond CRUD, this module also emits custom finds, named + returning operations,
// and pure functions.  Route A: these all render in STRUCT mode against
// the rehydrated `%<Agg>.Data{}` embed (`record = row.data`) via the SHARED
// relational body renderer (`renderReturningStmt`) — no `docMap` fork; an op
// re-embeds the mutated struct + bumps version, a find filters in memory over the
// struct.  Paged finds build the wire envelope in memory, union finds
// return the single-get tuple the shared find controller tags, and an
// AUDITED op — named or returning — records its audit row
// inside the persist transaction.  A mutating RETURNING op re-embeds + persists
// its write, projecting the wire off the SAVED embed rather than the in-memory
// struct.  Collection READS over the aggregate's own in-memory lists work too:
// a containment is a real `embeds_many` and a scalar array an `{:array, _}`
// field, so `lines.sum(l => l.qty)` renders through the shared
// collection-op table verbatim.  Capability filters are applied IN-APP over the
// same rehydrated embed (`vanillaDocCapabilityFilter`).  The residual the
// document path can't express yet — provenanced ops (no per-field prov columns
// on a jsonb blob), derived / dereferenced-entity reads, value-object METHOD
// calls, and a collection op over a REFERENCE collection (`X id[]` resolves
// through a join table a blob has no equivalent for) — is gated at validate
// time (`loom.vanilla-document-unsupported`) rather than misgenerated; see
// `validateVanillaDocumentScope`.
// ---------------------------------------------------------------------------

import { aggregateTableName } from "../../../ir/enrich/storage-names.js";
import { isRequiredUpdateInput } from "../../../ir/enrich/wire-projection.js";
import type { CachedByIdRead } from "../../../ir/plan/cache.js";
import { rowScopeWriteGuard } from "../../../ir/plan/row-scope.js";
import {
  PAGED_DEFAULT_PAGE,
  PAGED_DEFAULT_PAGE_SIZE,
  pagedReturn,
} from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EnrichedAggregateIR,
  ExprIR,
  FieldIR,
  FindIR,
  OperationIR,
  StmtIR,
  SystemIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { commandAudited } from "../../../ir/util/command-audited.js";
import { operationIdOf } from "../../../ir/util/declared-request.js";
import type { AggPool } from "../../../ir/util/inheritance.js";
import { singleFieldConstraints } from "../../../ir/util/invariant-classify.js";
import { aggregateHasMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import { isDocumentShaped, resolveDataSourceConfig } from "../../../ir/util/resolve-datasource.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import { stampEventsFor } from "../../../ir/util/stamped-fields.js";
import {
  elixirLocal,
  elixirString,
  escapeElixirIdent,
  snake,
  upperFirst,
} from "../../../util/naming.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../../../util/row-version.js";
import { namedRuleText } from "../../_i18n/rule-text.js";
import { camelId } from "../../_symbols/plan.js";
import { statementSubRegions } from "../../_trace/sourcemap.js";
import { opUsesCurrentUser, stmtUsesParam } from "../domain/predicates.js";
import { platformModule } from "../layout.js";
import {
  elixirPagedSort,
  elixirRuntimeKeySort,
  type RenderCtx,
  renderExpr,
} from "../render-expr.js";
import { auditRecordCall, wireSnapshot } from "./audit-emit.js";
import { renderEvictPipe } from "./by-id-cache-emit.js";
import {
  aggregateUsesPrincipalContextFilter,
  DOC_DENY_HELPER,
  DOC_DENY_PREDICATE,
  vanillaDocCapabilityFilter,
  vanillaDocWriteScopeFilter,
} from "./capability-filter.js";
import { ectoValidator } from "./changeset-validators.js";
import { exEctoIdType, exEctoJsonType, exEctoScalarType } from "./codec-spelling-ex.js";
import { isVoValuedType, NORMALIZE_KEYS_DEFP, NORMALIZE_VO_KEYS_DEFP } from "./key-normalize.js";
import { managedTimestampNames } from "./managed-timestamps.js";
import { applyFnName, opStagesForSave, saveFnName, stagedSaveTransaction } from "./op-in-memory.js";
import { paramGuardClause } from "./op-param-guards.js";
import { isOpTree, type OpTreeRender, renderOpTree } from "./op-tree.js";
import {
  collectOpGuardClauses,
  type OpFragment,
  opHasGuards,
  renderOpGuardClause,
  renderReturningStmt,
  returningOpHasSuccessPath,
  returningOpPersistsChangeset,
  wrapOpBodyWithGuards,
} from "./operation-returns-emit.js";
import { withRecordsAlias } from "./records-emit.js";
import { renderEctoDefault } from "./schema-emit.js";
import { stampAssignmentPairs, stampUsesPrincipal, stampUsesPrincipalFor } from "./stamp-emit.js";
import { decideArmBeforePersist, returnCanFail } from "./union-return-emit.js";
import { savesLockVersion } from "./version-check-ex.js";
/** True iff the aggregate's effective saving shape is `document` (binding-aware,
 *  matching the migration + validator).  `sys` may be absent in a few legacy
 *  test paths — then the header alone decides (`agg.savingShape`). */
export function isVanillaDocAgg(agg: AggregateIR, ctx: BoundedContextIR, sys?: SystemIR): boolean {
  const enriched = agg as EnrichedAggregateIR;
  const resolved = sys ? resolveDataSourceConfig(enriched, ctx, sys) : undefined;
  return isDocumentShaped(enriched, resolved);
}

/** The aggregate's stored document fields (declared fields minus `id`),
 *  snake-cased — the embed's schema / cast allow-list.
 *
 *  A server-managed `createdAt`/`updatedAt` STAYS IN, unlike on the relational
 *  path.  There it is excluded from the cast because the stamp `put_change`s a
 *  real column; a document aggregate HAS no such column — the root table is
 *  `(id, data, version)` — so
 *  dropping it left the field with nowhere to live: the stamp vanished, and the
 *  controller's `serialize/1` (which reads `record.created_at` off the embed)
 *  raised `KeyError` on every read.  It is cast here and supplied by
 *  {@link docStampAttrs}; {@link docRequiredFields} keeps it OUT of
 *  `validate_required` because the SERVER owns its value, not the caller. */
function docFields(agg: AggregateIR): FieldIR[] {
  // Drop `token`-access fields (the optimistic-concurrency `rowVersion`): the
  // document row stores it on the ROOT schema (`field :row_version`,
  // stamped by `document_changeset`), NOT inside the `:data` jsonb blob.  If it
  // leaked into the `<Agg>.Data` embed it would be `cast` + `validate_required`
  // there while `document_changeset` only stamps the root — so create (which
  // never supplies it) fails the embed's `validate_required(:row_version)`,
  // surfacing as a 422 with an empty top-level `errors` array (the nested embed
  // carries the error).  B5.
  return agg.fields.filter((f) => f.name !== "id" && f.access !== "token");
}

/** The embed's `validate_required` allow-list — the stored fields that the
 *  CALLER must supply.  A required field whose value the server stamps
 *  (`createdAt`/`updatedAt` under `auditable` / an explicit `stamp`) is
 *  excluded: it is merged in by {@link docStampAttrs} at the write seam, and
 *  requiring it of the caller would 422 every create. */
/** The optional twin of {@link docRequiredFields} — the stored fields a
 *  full-replacement update must NULL when the body omits them.  Server-stamped
 *  fields and managed timestamps are excluded for the same reason they are
 *  excluded there: the caller does not own their value, so their absence from
 *  the body says nothing. */
function docOptionalFields(agg: AggregateIR): FieldIR[] {
  const managedTs = managedTimestampNames(agg);
  const stamped = new Set(
    (agg.contextStamps ?? []).flatMap((r) => r.assignments.map((a) => a.field)),
  );
  return docFields(agg).filter(
    (f) =>
      (f.optional || f.type.kind === "optional") && !managedTs.has(f.name) && !stamped.has(f.name),
  );
}

function docRequiredFields(agg: AggregateIR): FieldIR[] {
  const managedTs = managedTimestampNames(agg);
  const stamped = new Set(
    (agg.contextStamps ?? []).flatMap((r) => r.assignments.map((a) => a.field)),
  );
  return docFields(agg).filter(
    (f) => !f.optional && !managedTs.has(f.name) && !stamped.has(f.name),
  );
}

/** Ecto type atom for a schemaless `cast/3` types map.  Simpler than the
 *  schema column type: an enum casts as a plain `:string` (no `Ecto.Enum`
 *  schemaless support), a value object / json as `:map`, an id as
 *  `:binary_id`. */
function castType(t: TypeIR): string {
  switch (t.kind) {
    case "primitive":
      return exEctoScalarType(t.name);
    case "id":
      return exEctoIdType();
    case "enum":
      return ":string";
    case "valueobject":
      return exEctoJsonType();
    case "array": {
      const inner = castType(t.element);
      return `{:array, ${inner}}`;
    }
    case "optional":
      return castType(t.inner);
    default:
      return ":string";
  }
}

// ---------------------------------------------------------------------------
// Schema — `(id, data, version)`.
// ---------------------------------------------------------------------------

export function renderDocSchema(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  pool: AggPool,
  schemaPrefix?: string,
  /** The aggregate's pure domain core (`domain-core-emit.ts`), spliced into the
   *  root module; empty when no unit test reaches the aggregate. */
  pureCore: readonly string[] = [],
): string {
  const moduleName = `${appModule}.${ctxModule}.${upperFirst(agg.name)}`;
  const tableName = aggregateTableName(agg, pool);
  const pureCoreBlock = pureCore.length > 0 ? `\n${pureCore.join("\n")}\n` : "";
  const prefixLine = schemaPrefix ? `  @schema_prefix ${JSON.stringify(schemaPrefix)}\n` : "";
  // Route A: the blob is a TYPED `embeds_one :data, <Agg>.Data` embedded schema
  // (not a bare `field :data, :map`), so `row.data` rehydrates into a struct with
  // every domain field — the seam that lets the relational renderers run against
  // `record = row.data` (slices 2+).  The migration is unchanged (`add :data,
  // :map`); Ecto round-trips the embed to/from that jsonb column.  Enums stay
  // `:string` and value objects stay `:map` inside `<Agg>.Data` so the stored
  // jsonb + the wire remain byte-identical to the pre-Route-A map path.
  const root = `# Auto-generated.
defmodule ${moduleName} do
  @moduledoc "Document-shaped aggregate — the whole tree persists as one jsonb \`data\` blob."
  use Ecto.Schema

  # UUIDv7 (time-ordered), NOT :binary_id.  A :binary_id autogenerate mints
  # through Ecto.UUID.autogenerate/0, whose @default_version is 4 -- purely
  # random bytes.  The whole-table read orders by id, and the other four backends
  # mint v7, so a random id made elixir the one backend where "ordered by id" was
  # not insertion order: the same read answered a different order on every boot.
  # The relational schemas have used this type from the start; the document schema
  # was simply never switched over.  uuidv7 ~> 1.0 is already a dependency of
  # every generated project.
  @primary_key {:id, UUIDv7, autogenerate: true}
  @foreign_key_type :binary_id
${prefixLine}
  schema "${tableName}" do
    embeds_one :data, ${moduleName}.Data, on_replace: :update
    field :${ROW_VERSION_COLUMN}, :integer, default: 1
  end
${pureCoreBlock}end
`;
  // A pure core names `%<Agg>.Data{}` in its function heads, and a struct
  // literal expands at COMPILE time — so the embed module must be compiled
  // first, which within one file means written first.
  return pureCore.length > 0
    ? `${renderDocDataSchema(appModule, ctxModule, agg)}\n${root}`
    : `${root}\n${renderDocDataSchema(appModule, ctxModule, agg)}`;
}

/** A document field's Ecto `default:` — the relational literal rendering, plus
 *  an ENUM value.  The embed stores an enum as its declared-case string (enum
 *  casts as `:string`, see {@link castType}), so `status: Status = Draft`
 *  defaults to `"Draft"`.  `renderEctoDefault` renders literals only, and the
 *  relational path never needs it to do more: its changeset supplies the
 *  default through `__default/3` instead.  The document path has no such step,
 *  so without this arm the default never reached the record and a create that
 *  omitted the field was refused by `validate_required`, where the other four
 *  backends store the default. */
function docEctoDefault(e: ExprIR): string | null {
  if (e.kind === "ref" && e.refKind === "enum-value") return elixirString(e.name);
  return renderEctoDefault(e);
}

/** The `<Agg>.Data` embedded schema — THE domain shape the whole document folds
 *  into (`@primary_key false`, so no `id` leaks into the blob).  Scalar fields
 *  use the same document cast types as the pre-Route-A schemaless changeset (enum
 *  → `:string`, value object → `:map`), so the stored jsonb keys/values + the
 *  wire stay byte-identical; containments nest as `embeds_many`/`embeds_one`.
 *  Its `changeset/2` casts the scalar fields + `cast_embed`s the parts + runs the
 *  aggregate's single-field invariant validators (the same set the old
 *  `document_changeset` ran). */
function renderDocDataSchema(appModule: string, ctxModule: string, agg: AggregateIR): string {
  const dataMod = `${appModule}.${ctxModule}.${upperFirst(agg.name)}.Data`;
  const fields = docFields(agg);
  // A declared Loom default (`total: int = 0`) becomes the embed's Ecto
  // `default:`, exactly as the relational schema does it (`renderFieldLine`).
  // Without it the document path DROPPED defaults on the floor: `cast/3` leaves
  // an omitted key alone, the fresh `%<Agg>.Data{}` carried `nil`, and
  // `validate_required` then rejected the create — a 422 whose top-level
  // `errors` array is EMPTY, because the nested embed holds the error (B5).
  // Every other backend applies the default and accepts the same request.
  const fieldLines = fields.map((f) => {
    const def = f.default ? docEctoDefault(f.default) : null;
    return `    field :${snake(f.name)}, ${castType(f.type)}${def ? `, default: ${def}` : ""}`;
  });
  const containLines = agg.contains.map(
    (c) =>
      `    ${c.collection ? "embeds_many" : "embeds_one"} :${snake(c.name)}, ${appModule}.${ctxModule}.${upperFirst(c.partName)}`,
  );
  const schemaBody = [...fieldLines, ...containLines].join("\n");
  const castCols = fields.map((f) => `:${snake(f.name)}`).join(", ");
  const requiredCols = docRequiredFields(agg)
    .map((f) => `:${snake(f.name)}`)
    .join(", ");
  const castEmbeds = agg.contains.map((c) => `    |> cast_embed(:${snake(c.name)})`).join("\n");
  const castEmbedBlock = castEmbeds ? `\n${castEmbeds}` : "";
  // Wire/derive atom list: id is absent (@primary_key false), then domain fields
  // + containments — the fields Jason would dump if the struct is encoded directly.
  const wireAtoms = [
    ...fields.map((f) => `:${snake(f.name)}`),
    ...agg.contains.map((c) => `:${snake(c.name)}`),
  ].join(", ");
  // The aggregate's single-field invariants become Ecto validators on the embed
  // changeset (the same set the pre-Route-A `document_changeset` carried).
  const castFieldSet = new Set(fields.map((f) => snake(f.name)));
  const validatorLines = (agg.invariants ?? []).flatMap((inv) =>
    (singleFieldConstraints(inv) ?? [])
      .filter((c) => castFieldSet.has(snake(c.field)))
      .map((c) =>
        ectoValidator(snake(c.field), c.pattern, inv.message && namedRuleText(inv.message)),
      ),
  );
  const validatorBlock = validatorLines.length > 0 ? `\n${validatorLines.join("\n")}` : "";
  const requiredBlock = requiredCols ? `\n    |> validate_required([${requiredCols}])` : "";
  // A VALUE-OBJECT field inside the embed is a `:map` cast verbatim, so neither
  // `__normalize_keys/1` (top level) nor `cast_embed` reaches its sub-keys — the
  // relational hole (F2-W-01) in the document shape.  Snake is the canonical
  // stored key here too.
  const voKeyFields = fields
    .filter((f) => isVoValuedType(f.type))
    .map((f) => JSON.stringify(snake(f.name)));
  const voKeyLine =
    voKeyFields.length > 0
      ? `\n    attrs = __normalize_vo_keys(attrs, [${voKeyFields.join(", ")}])`
      : "";
  const voKeyHelper = voKeyFields.length > 0 ? `\n\n${NORMALIZE_VO_KEYS_DEFP}` : "";
  return `# Auto-generated.
defmodule ${dataMod} do
  @moduledoc "Embedded domain shape for the document aggregate — the whole tree stored in the jsonb \`data\` column."
  use Ecto.Schema
  import Ecto.Changeset

  @primary_key false
  @derive {Jason.Encoder, only: [${wireAtoms}]}
  embedded_schema do
${schemaBody}
  end

  @doc false
  def changeset(struct, attrs) do
    attrs = __normalize_keys(attrs)${voKeyLine}

    struct
    |> cast(attrs, [${castCols}])${castEmbedBlock}${requiredBlock}${validatorBlock}
  end

${NORMALIZE_KEYS_DEFP}${voKeyHelper}
end
`;
}

// ---------------------------------------------------------------------------
// Changeset — schemaless validation over the document fields.
//
// The per-pattern validator lines come from the SHARED `ectoValidator`
// (`changeset-validators.ts`) — the same leaf the relational changeset and the
// value-object emitter use — so a document embed can't drift from them (it
// carried a byte-identical private copy until the code-point length rules
// landed, which is exactly the drift a duplicate invites).
// ---------------------------------------------------------------------------

export function renderDocChangeset(appModule: string, ctxModule: string, agg: AggregateIR): string {
  const aggMod = `${appModule}.${ctxModule}.${upperFirst(agg.name)}`;
  const changesetMod = `${aggMod}Changeset`;
  // Route A: the validation now lives on the `<Agg>.Data` embedded schema's
  // `changeset/2` (cast + cast_embed + invariant validators).  This root
  // changeset just casts the incoming attrs INTO the `:data` embed (so
  // `on_replace: :update` gives merge-on-update semantics for free) and stamps
  // the version.  `record` is `%<Agg>{}` on insert and the existing row on update.
  //
  // The UPDATE seam takes the second head.  RS-26 says a command-shaped
  // update is full-replacement, so an ABSENT KEY is a missing field — but
  // `on_replace: :update` merges the incoming attrs ONTO the stored embed, and
  // the embed's own `validate_required/2` then reads the retained value and
  // passes.  Elixir answered 204 where the other four backends answer 422.
  // Presence is therefore checked against the RAW attrs on the root changeset,
  // ahead of `cast_embed`, exactly as the relational `update_changeset/2` does
  // (`changeset-emit.ts` `__require_keys/3`) — same helper, same error shape,
  // so ProblemDetails renders the same `{"pointer":"/<field>"}` entry.
  // A merge-patch update (RS-47) wants exactly the merge `on_replace: :update`
  // gives — an absent key keeps the stored value — so neither the presence
  // check nor its optional twin below applies to it.
  const mergePatch = aggregateHasMergePatchUpdate(agg);
  const updateRequired = mergePatch
    ? []
    : docRequiredFields(agg).filter((f) => isRequiredUpdateInput(f));
  // Emitted only where there IS a required field to check, so a document
  // aggregate whose updatable fields are all optional stays byte-identical.
  //
  // The raw attrs carry the CAMELCASE wire keys — the document path snake-cases
  // them inside `<Agg>.Data.changeset/2`, not here — so the presence check reads
  // a normalized COPY (the attrs handed to `cast_embed` are untouched).  Without
  // that, `Map.has_key?(attrs, "item_count")` is false for a body that DID carry
  // `itemCount` and every multi-word field 422s.
  const requireKeys =
    updateRequired.length > 0
      ? `
    |> __require_keys(__normalize_keys(attrs), [${updateRequired
      .map((f) => `:${snake(f.name)}`)
      .join(", ")}])`
      : "";
  // The OPTIONAL twin of the presence check above, and the same divergence one
  // level down.  `cast_embed` with `on_replace: :update` MERGES the incoming
  // attrs onto the stored embed, so a key the body omits keeps whatever the
  // document held — while the other four backends rebuild the aggregate from the
  // request DTO and therefore null it.  Measured on a booted Phoenix: `POST
  // /api/carts/<id>/update {"reference": "R2"}` against a cart created with
  // `note: "hello"` answered 204 and read back `{"note": "hello", "reference":
  // "R2"}`.  Clearing happens BEFORE `cast_embed` by injecting an explicit
  // `nil` for each absent optional key, which is the only lever on this path —
  // a root-level `put_change` cannot reach inside the embed.  The relational
  // twin is `changeset-emit.ts`'s `__clear_absent/3`.
  const updateOptional = mergePatch ? [] : docOptionalFields(agg);
  // Emitted only where there IS an optional field to clear, so a document
  // aggregate whose updatable fields are all required stays byte-identical.
  const clearAbsentData =
    updateOptional.length > 0
      ? `__clear_absent(__normalize_keys(attrs), [${updateOptional
          .map((f) => `:${snake(f.name)}`)
          .join(", ")}])`
      : "attrs";
  const clearAbsentHelper =
    updateOptional.length > 0
      ? `

  # The optional twin of the presence check above.  A full-replacement update
  # that OMITS an optional field is asking for it to be cleared, but
  # \`cast_embed\` MERGES onto the stored embed, so the old value survived.  An
  # explicit \`nil\` is injected for each absent optional key before the embed
  # sees the attrs; \`<Agg>.Data.changeset/2\` re-normalizes keys, so handing it
  # the already-snake-cased map is a no-op.  A key that IS present and null
  # already reaches the embed, so neither path double-writes.
  defp __clear_absent(attrs, fields) do
    Enum.reduce(fields, attrs, fn field, acc ->
      if Map.has_key?(acc, Atom.to_string(field)) or Map.has_key?(acc, field),
        do: acc,
        else: Map.put(acc, Atom.to_string(field), nil)
    end)
  end`
      : "";

  const requireKeysHelper =
    updateRequired.length > 0
      ? `

  # A full-replacement PUT carries every required field, so an ABSENT KEY is a
  # missing field even when the loaded document still holds a value.
  # The embed's \`validate_required/2\` cannot see that — \`cast_embed\` merges
  # onto the stored data first — so presence is checked here, against the raw
  # attrs.  The error shape is \`validate_required/2\`'s own, on the ROOT
  # changeset, so ProblemDetails still renders 422 with \`{"pointer":"/<field>"}\`.
  defp __require_keys(changeset, attrs, fields) do
    Enum.reduce(fields, changeset, fn field, cs ->
      if Map.has_key?(attrs, Atom.to_string(field)) or Map.has_key?(attrs, field),
        do: cs,
        else: add_error(cs, field, "can't be blank", validation: :required)
    end)
  end`
      : "";
  // `__normalize_keys/1` is shared by both checks, so it rides in when EITHER
  // is emitted — it used to hang off the presence helper alone.
  const normalizeKeysHelper =
    updateRequired.length > 0 || updateOptional.length > 0 ? `\n\n${NORMALIZE_KEYS_DEFP}` : "";
  return `# Auto-generated.
defmodule ${changesetMod} do
  @moduledoc "Casts document attrs into the embedded \`:data\` schema + stamps the row version."
  import Ecto.Changeset

  @doc "Cast \`attrs\` into the aggregate's embedded document, stamping \`${ROW_VERSION_COLUMN}\`."
  def document_changeset(%${aggMod}{} = record, attrs, version) when is_map(attrs) do
    record
    |> cast(%{"data" => attrs}, [])
    |> cast_embed(:data, with: &${aggMod}.Data.changeset/2, required: true)
    |> put_change(:${ROW_VERSION_COLUMN}, version)
  end

  @doc "The UPDATE seam — \`document_changeset/3\` plus the raw-attrs presence check."
  def document_update_changeset(%${aggMod}{} = record, attrs, version) when is_map(attrs) do
    record
    |> cast(%{"data" => ${clearAbsentData}}, [])${requireKeys}
    |> cast_embed(:data, with: &${aggMod}.Data.changeset/2, required: true)
    |> put_change(:${ROW_VERSION_COLUMN}, version)
  end${requireKeysHelper}${clearAbsentHelper}${normalizeKeysHelper}
end
`;
}

// ---------------------------------------------------------------------------
// Repository — CRUD over the `(id, data, version)` row.
// ---------------------------------------------------------------------------

/** Does `pred` read the rehydrated embed?  A predicate that doesn't (an
 *  unfiltered find → `true`, a `deny` carve-out → `false`, an id-only scope)
 *  must NOT bind `record = row.data`: an unused binding trips
 *  `mix compile --warnings-as-errors`. */
export function docPredReadsRecord(pred: string): boolean {
  return /\brecord\b/.test(pred);
}

/** The `record = row.data` rehydration line an in-app predicate needs, or "". */
function docBindRecord(pred: string, indent: string): string {
  return docPredReadsRecord(pred) ? `${indent}record = row.data\n` : "";
}

/** The lambda parameter for an in-app `Enum.filter` — underscored when the
 *  predicate reads neither the embed nor the row. */
export function docFilterLambdaArg(pred: string): string {
  return docPredReadsRecord(pred) || /\brow\b/.test(pred) ? "row" : "_row";
}

/** Lifecycle stamps on the DOCUMENT write seam.
 *
 *  The relational path `put_change`s a real column; a document aggregate's
 *  stamped fields live INSIDE the jsonb blob, so there is no column to change —
 *  the values are merged into the inbound `attrs` BEFORE `document_changeset`
 *  casts them into the embed.  Until this existed the stamps were dropped
 *  entirely, which was not merely a missing value: `tenantOwned` never stamped
 *  `tenant_id` (so a tenancy filter could never match), `auditable`
 *  left its NOT-NULL `created_by` unset (422 on every create), and — because
 *  the context facade emits `create_<agg>(attrs, current_user \\ nil)` off the
 *  MODEL, not the shape — the delegate pointed at an `insert/1` that does not
 *  exist (`mix compile --warnings-as-errors` failure).
 *
 *  Keys are normalised to strings first: `Ecto.Changeset.cast/3` refuses a
 *  mixed-key map, and an in-process caller may pass atom-keyed attrs where the
 *  controller passes string-keyed params. */
function docStampAttrs(
  agg: AggregateIR,
  events: readonly ("create" | "update")[],
  contextModule: string,
  principalIdKey: string,
): string {
  const puts = stampAssignmentPairs(agg, events, contextModule, principalIdKey);
  if (puts.length === 0) return "";
  const body = puts
    .map(([field, value]) => `      |> Map.put(${JSON.stringify(field)}, ${value})`)
    .join("\n");
  return (
    "    # Lifecycle stamps land INSIDE the jsonb document (no root column to\n" +
    "    # put_change), so they are merged into the attrs the embed casts.\n" +
    "    attrs =\n" +
    "      attrs\n" +
    "      |> Map.new(fn {k, v} -> {to_string(k), v} end)\n" +
    `${body}\n\n`
  );
}

export function renderDocRepository(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  finds: readonly FindIR[] = [],
  principalIdKey = "id",
  cache?: CachedByIdRead,
): string {
  const aggModule = `${appModule}.${ctxModule}.${upperFirst(agg.name)}`;
  const repoMod = `${aggModule}Repository`;
  // Every write ends in the aggregate's cache eviction when its by-id read is cached.
  const evict = renderEvictPipe(appModule, cache);
  const changesetMod = `${aggModule}Changeset`;
  const contextModule = `${appModule}.${ctxModule}`;
  const versioned = savesLockVersion(agg);

  // Lifecycle stamps on the write seam.  The ARITY mirrors the relational
  // repository exactly, because the context facade derives the delegate's
  // arity from the model (`stampUsesPrincipal`) and cannot see the shape — a
  // document repository that kept `insert/1` was an undefined-function break.
  const stampPrincipal = stampUsesPrincipal(agg);
  const stampActorParam = stampPrincipal
    ? `, ${stampUsesPrincipalFor(agg, stampEventsFor("insert")) ? "" : "_"}current_user \\\\ nil`
    : "";
  // The update seam keeps the arity but only USES the actor when an `onUpdate`
  // stamp reads it — an onCreate-only principal stamp (`tenantOwned`) would
  // otherwise leave `current_user` unused and fail `--warnings-as-errors`.
  const updateStampActorParam = stampPrincipal
    ? `, ${stampUsesPrincipalFor(agg, stampEventsFor("update")) ? "" : "_"}current_user \\\\ nil`
    : "";
  // On insert only the onCreate stamps apply, on update only the onUpdate stamps.
  const insertStamps = docStampAttrs(agg, stampEventsFor("insert"), contextModule, principalIdKey);
  const updateStamps = docStampAttrs(agg, stampEventsFor("update"), contextModule, principalIdKey);

  // Capability `filter` on a DOCUMENT aggregate — the last (family, shape) cell
  // the whole gate-set inventory had unwired.  There is no flattened column to
  // AND an Ecto `where:` onto (the tree is one jsonb blob), so the predicate is
  // evaluated IN-APP over the rehydrated `%<Agg>.Data{}` embed, exactly as
  // node/java/python/dotnet do over their rehydrated instances.  `null` for an
  // aggregate with no capability filter — every read then stays byte-identical
  // to the pre-filter document repository.
  const principal = aggregateUsesPrincipalContextFilter(agg);
  const cap = vanillaDocCapabilityFilter(agg, contextModule, "row", { actor: principal });
  // The WRITE-scope command-load filter (authorization): the
  // context facade emits `get_<agg>_for_write` whenever `writeScopeFilter` is
  // set, regardless of saving shape, so the document repository must define the
  // `find_by_id_for_write` it delegates to.
  const writeScope = vanillaDocWriteScopeFilter(agg, contextModule, "row");
  const writeScopeUsesPrincipal = rowScopeWriteGuard(agg)?.usesPrincipal === true;
  // A `deny` carve-out renders as a call to the `__denied?/1` helper (see
  // `DOC_DENY_HELPER`); emit that helper exactly when some predicate uses it,
  // so a repository without a deny stays byte-identical.
  const needsDenyHelper = [cap, writeScope].some((p) => p?.includes(DOC_DENY_PREDICATE));
  const denyHelperBlock = needsDenyHelper ? `\n\n${DOC_DENY_HELPER}` : "";
  // A principal filter threads the request actor exactly like the relational
  // path (`current_user \\ nil`, so an in-process caller still compiles and
  // reads fail-closed).  Non-principal aggregates keep the original arity.  The
  // ARITY is the facade's (`principal`); whether the body actually READS the
  // actor decides the underscore, or `--warnings-as-errors` trips on a denied
  // aggregate's unused parameter.
  const capActor = !!cap && /\bcurrent_user\b/.test(cap);
  const actorParam = principal ? `${capActor ? "" : "_"}current_user \\\\ nil` : "";

  // Custom finds (DEBT-07).  A document row keeps every field inside the opaque
  // jsonb `data` blob, so a find can't push its predicate into an Ecto `where`
  // over flattened columns — it loads the table and filters IN MEMORY, rendering
  // the predicate against the normalised (string-keyed) `data` map via the
  // struct-mode predicate (`record = row.data`).  The capability filter is
  // AND-ed into that same in-memory predicate, so the ladder narrows the
  // author's own `where` and not only the auto-`findAll`.  `all` is dropped
  // (the `list/0` CRUD seam already covers it).
  //
  // The per-find capability predicate is RECOMPUTED inside `renderDocFindFn`
  // from the find's own `ignoring` clause — passing the aggregate-level `cap`
  // down (which is what this did) silently dropped `ignoring <Cap>` /
  // `ignoring *` on every document find, so an admin "show deleted" read still
  // filtered deleted rows with no diagnostic.  The relational twin
  // (`repository-emit.ts` → `renderFindFn`) has always recomputed.
  const findFns = finds
    .filter((f) => f.name !== "all")
    .map((f) => renderDocFindFn(f, agg, aggModule, contextModule, principal));
  const findBlock = findFns.length > 0 ? `\n\n${findFns.join("\n\n")}` : "";

  return withRecordsAlias(
    appModule,
    `# Auto-generated.
defmodule ${repoMod} do
  @moduledoc "Document-shaped repository — CRUD over the (id, data, ${ROW_VERSION_COLUMN}) jsonb row."
  alias ${appModule}.Repo
  # order_by is a MACRO: a fully-qualified call needs this require, or Elixir
  # parses it as a remote FUNCTION call, the [r] never becomes a query binding,
  # and the module fails to compile with: undefined variable "r".
  require Ecto.Query

  @spec list(${principal ? "map() | nil" : ""}) :: {:ok, [${aggModule}.t()]} | {:error, term()}
  def list${principal ? `(${actorParam})` : ""} do
${
  cap
    ? `    {:ok,
     Ecto.Query.order_by(${aggModule}, [r], r.id)
     |> RepoRecords.all()
     |> Enum.filter(fn ${docFilterLambdaArg(cap)} ->
${docBindRecord(cap, "       ")}       ${cap}
     end)}`
    : `    {:ok, RepoRecords.all(Ecto.Query.order_by(${aggModule}, [r], r.id))}`
}
  end

  @spec find_by_id(binary()${principal ? ", map() | nil" : ""}) :: {:ok, ${aggModule}.t()} | {:error, :not_found}
  def find_by_id(id${principal ? `, ${actorParam}` : ""}) when is_binary(id) do
${
  cap
    ? `    case RepoRecords.get(${aggModule}, id) do
      nil ->
        {:error, :not_found}

      row ->
${docBindRecord(cap, "        ")}        if ${cap}, do: {:ok, row}, else: {:error, :not_found}
    end`
    : `    case RepoRecords.get(${aggModule}, id) do
      nil -> {:error, :not_found}
      record -> {:ok, record}
    end`
}
  end
${
  writeScope
    ? `
  @doc "Command-load path (authorization): scope the by-id load to the WRITE scope; a readable-but-not-writable (or missing) row reads as :not_found → 404."
  @spec find_by_id_for_write(binary(), map() | nil) :: {:ok, ${aggModule}.t()} | {:error, :not_found}
  def find_by_id_for_write(id, ${writeScopeUsesPrincipal ? "current_user" : "_current_user"} \\\\ nil) when is_binary(id) do
    case RepoRecords.get(${aggModule}, id) do
      nil ->
        {:error, :not_found}

      row ->
${docBindRecord(writeScope, "        ")}        if ${writeScope}, do: {:ok, row}, else: {:error, :not_found}
    end
  end
`
    : ""
}
  @spec insert(map()${stampActorParam ? ", map() | nil" : ""}) :: {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t()}
  def insert(attrs${stampActorParam}) when is_map(attrs) do
${insertStamps}    %${aggModule}{}
    |> ${changesetMod}.document_changeset(attrs, 1)
    |> RepoRecords.insert()${evict}
  end

  @spec update(${aggModule}.t(), map()${stampActorParam ? ", map() | nil" : ""}${versioned ? ", integer() | nil" : ""}) :: {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t()${versioned ? " | :conflict" : ""}}
  def update(%${aggModule}{} = record, attrs${updateStampActorParam}${versioned ? ", expected_version \\\\ nil" : ""}) when is_map(attrs) do
${updateStamps}
    # cast_embed(:data, on_replace: :update) casts the incoming (possibly
    # partial) attrs ONTO the existing embedded document, so unspecified fields
    # keep their stored values (merge-on-update semantics) and
    # validate_required still sees the retained values.
${
  versioned
    ? `    # Optimistic concurrency (default-on \`versioned\`): override the loaded
    # struct's \`:${ROW_VERSION_COLUMN}\` with the client's expected value (the If-Match the
    # controller parsed), stamp it as the changeset's current version, then
    # \`optimistic_lock\` guards the UPDATE on that value and bumps it by one.
    # A stale write matches no row → \`Ecto.StaleEntryError\`, rescued into
    # \`{:error, :conflict}\` (→ 409).  Absent → the loaded row's own version
    # (write-time CAS).  \`force: true\` because the lock's increment rides
    # \`prepare_changes\`, which Ecto runs only AFTER deciding the update is
    # non-empty — see repository-emit.ts's \`updateForce\`.
    record = %{record | ${ROW_VERSION_COLUMN}: expected_version || record.${ROW_VERSION_COLUMN}}

    record
    |> ${changesetMod}.document_update_changeset(attrs, record.${ROW_VERSION_COLUMN})
    |> Ecto.Changeset.optimistic_lock(:${ROW_VERSION_COLUMN})
    |> RepoRecords.update(force: true)${evict}
  rescue
    Ecto.StaleEntryError -> {:error, :conflict}
  end`
    : `    record
    |> ${changesetMod}.document_update_changeset(attrs, record.${ROW_VERSION_COLUMN} + 1)
    |> RepoRecords.update()${evict}
  end`
}

  @spec delete(${aggModule}.t()) :: {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t()}
  def delete(%${aggModule}{} = record) do
    Repo.delete(record)${evict}
  end

  @doc "Persist a pre-built changeset (named-operation seam — the document op path re-embeds through this)."
  @spec persist_change(Ecto.Changeset.t()) ::
          {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t()${versioned ? " | :conflict" : ""}}
  def persist_change(%Ecto.Changeset{data: %${aggModule}{}} = changeset) do
    RepoRecords.update(changeset${versioned ? ", force: true" : ""})${evict}${versioned ? "\n  rescue\n    Ecto.StaleEntryError -> {:error, :conflict}" : ""}
  end${findBlock}${denyHelperBlock}
end
`,
  );
}

/** True iff the find's declared return type produces ZERO-OR-ONE record (an
 *  optional / bare entity / union) rather than a list — mirrors the relational
 *  `isSingleReturn` in `repository-emit.ts`. */
function isDocSingleReturn(t: TypeIR): boolean {
  return (
    t.kind === "union" ||
    t.kind === "entity" ||
    (t.kind === "optional" && t.inner.kind === "entity")
  );
}

/** One document custom-find function — an IN-MEMORY filter over the loaded rows.
 *  Route A: the predicate renders in STRUCT mode (`docStruct`) against the
 *  rehydrated `%<Agg>.Data{}` embed bound as `record` (`this.<field>` →
 *  `record.<snake>`, enums as their stored strings, money/decimal native) — the
 *  same relational renderer, no `docMap` fork.  A find with no `where` clause
 *  falls back to the per-param convention predicate (`record.<p> == <p>`).
 *  Single-return finds yield the first match (or `nil`); list finds yield every
 *  match.
 *
 *  The IN-APP capability predicate (rendered over the same `record`/`row`
 *  bindings) is AND-ed into the author's own `where` so the ladder narrows a
 *  custom find, not only the auto-`findAll`.  It is computed HERE, per find,
 *  with the find's own `ignoring` bypass — a bypassed capability's predicate is
 *  omitted from THIS finder only, exactly as the relational `renderFindFn`
 *  does.  (Taking the aggregate-level predicate as a parameter is what made
 *  `ignoring <Cap>` / `ignoring *` a silent no-op on document finds.)  A
 *  principal filter adds the trailing `current_user \\ nil` the context
 *  facade's defdelegate already declares. */
function renderDocFindFn(
  f: FindIR,
  agg: AggregateIR,
  aggModule: string,
  contextModule: string,
  principal = false,
): string {
  const cap = vanillaDocCapabilityFilter(agg, contextModule, "row", {
    actor: principal,
    bypass: { bypassAll: f.bypassAll, bypassCaps: f.bypassCaps },
  });
  const fnName = snake(f.name);
  const argNames = f.params.map((p) => elixirLocal(p.name));
  const paged = pagedReturn(f.returnType) != null;
  const single = isDocSingleReturn(f.returnType);
  const rc: RenderCtx = {
    thisName: "record",
    contextModule: "",
    docStruct: true,
  };
  const authored = f.filter
    ? renderExpr(f.filter, rc)
    : argNames.length > 0
      ? f.params
          .map((p) => `record.${snake(p.name)} == ${escapeElixirIdent(snake(p.name))}`)
          .join(" and ")
      : "true";
  const predicate = cap ? `(${authored}) and (${cap})` : authored;
  // A predicate that doesn't read the embed (an unfiltered find → `true`) must
  // NOT bind `record = row.data` — an unused binding trips `--warnings-as-errors`.
  const filter = docPredReadsRecord(predicate)
    ? `
      Ecto.Query.order_by(${aggModule}, [r], r.id)
      |> RepoRecords.all()
      |> Enum.filter(fn ${docFilterLambdaArg(predicate)} ->
        record = row.data
        ${predicate}
      end)`
    : `
      Ecto.Query.order_by(${aggModule}, [r], r.id)
      |> RepoRecords.all()
      |> Enum.filter(fn ${docFilterLambdaArg(predicate)} -> ${predicate} end)`;
  // The actor parameter the principal-scoped defdelegate threads.  It trails
  // every declared/paged arg, matching `context-emit.ts`'s `findArgs` order.
  // Underscored when the effective predicate never reads it (a `deny`-only
  // filter), or `--warnings-as-errors` trips on the unused variable.
  const actorArgs = principal
    ? [`${/\bcurrent_user\b/.test(predicate) ? "" : "_"}current_user \\\\ nil`]
    : [];
  const actorSpec = principal ? ["map() | nil"] : [];

  if (paged) {
    // Paged WIRE ENVELOPE (`%{items, page, pageSize, total, totalPages}`) built
    // IN MEMORY: filter the whole table, then slice the page.  The controller's
    // paged find action maps `serialize/1` over `items` (the loaded `%<Agg>{}`
    // rows), so the envelope carries rows, not wire maps — parity with the
    // relational `Repo.aggregate(:count)` + `limit/offset` paged shape.
    // `sort` / `dir` are part of the paged CARRIER's arity, not of the
    // relational shape: the context defdelegate and the controller's paged
    // action thread all four (`context-emit.ts` findArgs / `find-controller.ts`),
    // so a document repository that declared only `page`/`page_size` left the
    // delegate pointing at an arity this module never defined — `by_label/5 is
    // undefined or private`, which `--warnings-as-errors` turns into a failed
    // build (pairwise F14).  The whitelist is the same `sortableFields` one the
    // relational builder orders by, applied in memory over the loaded rows.
    const pageArgs = [
      `page \\\\ ${PAGED_DEFAULT_PAGE}`,
      `page_size \\\\ ${PAGED_DEFAULT_PAGE_SIZE}`,
      `sort \\\\ "id"`,
      `dir \\\\ "asc"`,
    ];
    const argList = [...argNames, ...pageArgs, ...actorArgs].join(", ");
    const specArgs = [
      ...argNames.map(() => "term()"),
      "pos_integer()",
      "pos_integer()",
      "String.t()",
      "String.t()",
      ...actorSpec,
    ].join(", ");
    // A document row keys on `row.id` and carries the aggregate's fields inside
    // the `row.data` embed, so the sort key reads the embed for every whitelisted
    // property and falls back to the row's own id (the relational builder's
    // `_ -> :id` default).
    const sortArms = sortableFields(agg)
      .filter((wf) => wf !== "id")
      .map((wf) => `            "${wf}" -> Map.get(row.data, :${snake(wf)})`)
      .join("\n");
    return `  @spec ${fnName}(${specArgs}) :: {:ok, map()} | {:error, term()}
  def ${fnName}(${argList}) do
    matched =${filter}

    total = length(matched)
    offset = (page - 1) * page_size

    sorted =
      ${elixirPagedSort(
        "matched",
        elixirRuntimeKeySort(
          "matched",
          `fn row ->
          case sort do
${sortArms}${sortArms ? "\n" : ""}            _ -> row.id
          end
        end`,
          "dir",
        ),
        sortableFields(agg),
        (defaultSortOrder(f.defaultSort) ?? []).map((t) => ({
          key: `fn row -> Map.get(row.data, :${snake(t.field)}) end`,
          desc: t.direction === "desc",
        })),
      )}

    items = Enum.slice(sorted, offset, page_size)

    {:ok,
     %{
       items: items,
       page: page,
       pageSize: page_size,
       total: total,
       totalPages: if(page_size > 0, do: ceil(total / page_size), else: 0)
     }}
  end`;
  }

  const specArgs = [...argNames.map(() => "term()"), ...actorSpec].join(", ");
  const specTail = single
    ? `{:ok, ${aggModule}.t() | nil} | {:error, term()}`
    : `{:ok, [${aggModule}.t()]} | {:error, term()}`;
  const result = single ? "List.first(results)" : "results";
  return `  @spec ${fnName}(${specArgs}) :: ${specTail}
  def ${fnName}(${[...argNames, ...actorArgs].join(", ")}) do
    results =${filter}

    {:ok, ${result}}
  end`;
}

// ---------------------------------------------------------------------------
// Named operations (DEBT-07) — the document counterpart of
// `context-emit.ts:renderNamedOpFunction`.  A document aggregate has no
// flattened columns, so an op body can't struct-update `record` and `put_change`
// real columns; instead it works over a normalised copy of the jsonb `data` map
// (struct mode: `this.<field>` → `record.<field>` on the rehydrated embed), then re-embeds
// the whole mutated map through the document repository's own `update/2` (which
// re-runs the schemaless changeset + bumps `version`).
//
// Scope (validate-gated in `validateVanillaDocumentScope`): scalar-shaped bodies
// — `assign` / scalar `+=`/`-=` / `precondition` / `requires` / `let` / `emit`,
// value-object-subfield reads, and pure-`function` calls.  A RETURNING op
// (`: A or B`) is emitted too (the in-memory tagged tuple — parity with the
// relational non-audited returning path).  Audited/provenanced ops, collection
// mutation, and derived reads stay gated (they need the struct/transaction
// machinery the document path deliberately omits).
// ---------------------------------------------------------------------------

/** Bind the op's referenced params + render its body statements in STRUCT mode
 *  (`docStruct`) via the SHARED relational body renderer `renderReturningStmt` —
 *  `record` is the rehydrated `%<Agg>.Data{}` embed, so `field := value` →
 *  `record = %{record | field: value}`, `emit` broadcasts, exactly as the
 *  relational path.  No `docMap` fork.
 *
 *  `requires`/`precondition` guards are hoisted OUT of the linear body (returned
 *  separately as `guardClauses`) so the callers can wrap the body + their persist/
 *  return tail in a leading `with :ok <- ensure(...)` chain — an expected denial
 *  returns `{:error, :forbidden}` (403) / `{:error, :precondition_failed}` (422)
 *  BEFORE any write, instead of raising an ArgumentError (→ 500).  Mirrors the
 *  relational named/returning-op guard hoist exactly. */
function docOpStructBody(
  op: OperationIR,
  agg: AggregateIR,
  facadeMod: string,
  ctx: BoundedContextIR,
  /** Source-map collector (`--sourcemap`) — only allocated by the
   *  caller when a recorder is present (zero cost otherwise).  A document op's
   *  body is filtered only of its guards (no emit-hoisting restructuring here),
   *  so `bodyStmts` and `body` line up 1:1 for the sub-region zip. */
  opFragments?: OpFragment[],
  /** When a persisting RETURNING op ends in an explicit `return`, that trailing
   *  statement is excluded from the linear body and rendered SEPARATELY post-commit
   *  (over the saved struct) — mirrors the relational returning-op restructuring.
   *  The excluded line comes back as `trailingReturnLine`. */
  excludeTrailingReturn = false,
  /** One leaf of a body that branches per path (`op-tree.ts`): only these
   *  statements render as body lines, numbered from `indexBase`. */
  segment?: ReadonlySet<StmtIR>,
  indexBase = 0,
): {
  params: string[];
  body: string[];
  guardClauses: string[];
  trailingReturnLine?: string;
  rc: RenderCtx;
} {
  const rc: RenderCtx = {
    thisName: "record",
    contextModule: facadeMod,
    docStruct: true,
    agg: agg as EnrichedAggregateIR,
  };
  // Bind only the params the body references (an unused binding trips
  // `--warnings-as-errors`); `params` itself is always read by the `is_map` guard.
  const usedParams = op.params.filter((p) => op.statements.some((s) => stmtUsesParam(s, p.name)));
  // A `money`/`decimal` param binds through its wire-format `with`-clause
  // (`__decimal_param`, shared with the relational op path): the body
  // computes on `%Decimal{}` structs (the embed's `:decimal` fields), so the
  // raw JSON string/number must become one — and a malformed value answers
  // 422 rather than raising.  The clause leads the guard chain, so a
  // precondition reading the param sees the coerced value.
  const isDecimalParam = (t: TypeIR | undefined): boolean => {
    const inner = t?.kind === "optional" ? t.inner : t;
    return inner?.kind === "primitive" && (inner.name === "money" || inner.name === "decimal");
  };
  const paramGuards = usedParams
    .filter((p) => isDecimalParam(p.type))
    .map((p) => paramGuardClause(p.name, p.type))
    .filter((c): c is string => c != null);
  const params = usedParams
    .filter((p) => !isDecimalParam(p.type))
    .map((p) => `    ${elixirLocal(p.name)} = Map.get(params, ${JSON.stringify(p.name)})`);
  const guardClauses = [...paramGuards, ...collectOpGuardClauses(agg.name, op, rc)];
  const lastIdx = op.statements.length - 1;
  const bodyStmts = op.statements.filter(
    (s, i) =>
      (!segment || segment.has(s)) &&
      s.kind !== "requires" &&
      s.kind !== "precondition" &&
      !(excludeTrailingReturn && i === lastIdx && s.kind === "return"),
  );
  const body = bodyStmts.map((s, i) => renderReturningStmt(s, ctx, rc, indexBase + i));
  const trailingStmt = op.statements[lastIdx];
  const trailingReturnLine =
    excludeTrailingReturn && trailingStmt?.kind === "return"
      ? renderReturningStmt(trailingStmt, ctx, rc, lastIdx).trimStart()
      : undefined;
  if (opFragments && body.length > 0) {
    opFragments.push({
      fragmentText: body.join("\n"),
      subRegions: statementSubRegions(bodyStmts, body, `${ctx.name}.${agg.name}.${op.name}`),
    });
  }
  return { params, body, guardClauses, trailingReturnLine, rc };
}

/** The `OpTreeRender` hooks a document operation shares between its named and
 *  returning forms — everything but the leaf. */
function docTreeHooks(
  op: OperationIR,
  ctx: BoundedContextIR,
  rc: RenderCtx,
): Omit<OpTreeRender, "renderLeaf"> {
  const wireAvailable = new Set(op.params.map((p) => p.name));
  return {
    renderStmt: (s, i) => renderReturningStmt(s, ctx, rc, i),
    renderCond: (e) => renderExpr(e, rc),
    guardClauses: (guards) => guards.map((g) => renderOpGuardClause(g, rc, wireAvailable)),
  };
}

/** `<op>_<agg>(row, params)` for a document aggregate (Route A) — bind
 *  the rehydrated embed as `record`, run the body in struct mode, then re-embed
 *  the mutated struct + bump the version.  `cast_embed` is skipped on the write
 *  back (the struct is already validated on read); `put_embed` stores it verbatim. */
export function renderDocNamedOpFunction(
  facadeMod: string,
  op: OperationIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
  opFragments?: OpFragment[],
  /** `apply` renders `__apply_<op>_<agg>`: the same guards and body, answering
   *  the row with its new document instead of persisting (`save-plan.ts`). */
  mode: "persist" | "apply" = "persist",
): string {
  const opSnake = snake(op.name);
  const aggPascal = upperFirst(agg.name);
  const aggSnake = snake(agg.name);
  const aggModule = `${facadeMod}.${aggPascal}`;
  const repoMod = `${aggModule}Repository`;
  const { params, body, guardClauses, rc } = docOpStructBody(op, agg, facadeMod, ctx, opFragments);
  const actorParam = opUsesCurrentUser(op) ? ", current_user \\\\ nil" : "";
  // An AUDITED named op (Route A) records a who/what/when + before/after
  // wire snapshot into `audit_records` INSIDE the persist transaction, so the
  // history row commits atomically with the embed re-write — parity with the
  // relational `renderNamedOpFunction` audit path.  The `before` snapshot is the
  // pre-mutation document (`row` is never rebound — only `record = row.data` is —
  // so `wireSnapshot("row")` still sees the stored blob); `after` is the saved
  // row.  Both snapshots route through `<App>.Audit.Wire.wire/1` — the shared
  // per-aggregate `wireShape` dispatcher, whose document arm already flattens
  // `row.data` under the row `id` with camelCase keys.  The legacy `isDoc`
  // fallback (`Map.merge(%{id: row.id}, Map.from_struct(row.data))`) dumped the
  // embed's SNAKE_CASE struct fields instead, so a document aggregate's audit
  // history disagreed with both its own `GET /{id}` body and the other four
  // backends' snapshots (ledger M-T6.2-s14, document arm).
  const hasAudit = commandAudited(op);
  const appModule = facadeMod.split(".")[0]!;
  const auditBeforeBind = hasAudit
    ? [`    audit_before = ${wireSnapshot("row", true, appModule)}`]
    : [];
  // The re-embed persist tail.  Guard-free/audit-free: the plain `put_embed` pipe.
  // Audited: build the changeset, then persist + record the audit row in ONE
  // `Repo.transaction` (the audit commits iff the write does).
  // M-T6.27: on a `versioned` aggregate the bump rides `optimistic_lock(:version)`
  // (same +1 on the wire, plus the CAS filter — a raced op write raises
  // `Ecto.StaleEntryError`, rescued to `{:error, :conflict}` → 409 in
  // `persist_change/1`).  An UNVERSIONED document keeps the plain bump: its
  // row column still exists and must advance, but there is no CAS contract.
  const opVersionPipe = (indent: string): string =>
    savesLockVersion(agg)
      ? `${indent}|> Ecto.Changeset.change(%{})\n${indent}|> Ecto.Changeset.optimistic_lock(:${ROW_VERSION_COLUMN})`
      : `${indent}|> Ecto.Changeset.change(%{${ROW_VERSION_COLUMN}: row.${ROW_VERSION_COLUMN} + 1})`;
  // An apply step stages what its op's tail does after the write for the save
  // (`opStagesForSave`): the audit row.  An event is broadcast where the body
  // raised it, as the persisting op does.
  const staging = mode === "apply" && opStagesForSave(op);
  const persistTail =
    mode === "apply"
      ? staging
        ? [
            "",
            `    __after_save = fn ${hasAudit ? "saved" : "_saved"} ->`,
            ...(hasAudit
              ? [
                  auditRecordCall({
                    appModule,
                    operationId: camelId(operationIdOf(ctx.payloads, agg, op.name)),
                    action: op.name,
                    targetType: aggPascal,
                    targetId: "saved.id",
                    before: "audit_before",
                    after: wireSnapshot("saved", true, appModule),
                    indent: "      ",
                  }),
                ]
              : ["      :ok"]),
            "    end",
            "",
            "    {:ok, %{row | data: record}, [__after_save | __callbacks]}",
          ]
        : ["", "    {:ok, %{row | data: record}}"]
      : hasAudit
        ? [
            "",
            "    changeset =",
            "      row",
            opVersionPipe("      "),
            "      |> Ecto.Changeset.put_embed(:data, Map.from_struct(record))",
            "",
            `    ${appModule}.Repo.transaction(fn ->`,
            `      case ${repoMod}.persist_change(changeset) do`,
            "        {:ok, saved} ->",
            auditRecordCall({
              appModule,
              operationId: camelId(operationIdOf(ctx.payloads, agg, op.name)),
              action: op.name,
              targetType: aggPascal,
              targetId: "saved.id",
              before: "audit_before",
              after: wireSnapshot("saved", true, appModule),
              indent: "          ",
            }),
            "          saved",
            "",
            "        {:error, reason} ->",
            `          ${appModule}.Repo.rollback(reason)`,
            "      end",
            "    end)",
          ]
        : [
            "",
            "    row",
            opVersionPipe("    "),
            "    |> Ecto.Changeset.put_embed(:data, Map.from_struct(record))",
            `    |> ${repoMod}.persist_change()`,
          ];
  // A guarded op hoists its `requires`/`precondition` into a leading
  // `with ensure(...)` chain (403/422 denials) — `record = row.data` + param
  // binds (+ the `audit_before` capture) stay before the `with` (the guards read
  // `record.<field>`), the body + persist tail move inside the `do` block.  The
  // The denial spec arm carries the TYPED-DENIAL 2-tuples.  A guard-free op keeps
  // the flat layout (byte-identical when non-audited).
  // A body that branches per path renders one body + persist per leaf
  // (`op-tree.ts`); the persist tail is the same on every path.
  const inner = isOpTree(op.statements)
    ? renderOpTree(op.statements, {
        ...docTreeHooks(op, ctx, rc),
        renderLeaf: (path, segment) => [
          ...docOpStructBody(
            { ...op, statements: path },
            agg,
            facadeMod,
            ctx,
            opFragments,
            false,
            new Set(segment),
            path.length - segment.length,
          ).body,
          ...persistTail,
        ],
      })
    : [...body, ...persistTail];
  const bodyContent =
    guardClauses.length > 0
      ? [
          ...auditBeforeBind,
          `    record = row.data`,
          ...params,
          ...wrapOpBodyWithGuards(guardClauses, inner),
        ].join("\n")
      : [...auditBeforeBind, `    record = row.data`, ...params, ...inner].join("\n");
  const denialSpec =
    guardClauses.length > 0 || opHasGuards(op) ? " | {:error, {atom(), term()}}" : "";
  // Audited persist wraps in `Repo.transaction`, whose failure is `{:error, term()}`;
  // the plain pipe fails with an `Ecto.Changeset.t()`.
  const errSpec = hasAudit ? "{:error, term()}" : "{:error, Ecto.Changeset.t()}";
  const fnName = mode === "apply" ? applyFnName(op.name, agg.name) : `${opSnake}_${aggSnake}`;
  const doc =
    mode === "apply"
      ? `Operation \`${op.name}\` on \`${aggPascal}\` (document shape) over the embedded struct, unsaved — a workflow body saves it once through \`${saveFnName(agg.name)}\`.`
      : `Named operation \`${op.name}\` on \`${aggPascal}\` (document shape) — runs the body against the embedded struct, then re-embeds + bumps version${hasAudit ? " + records an audit row in the persist transaction" : ""}.`;
  const okSpec = staging
    ? `{:ok, ${aggModule}.t(), [(${aggModule}.t() -> term())]}`
    : `{:ok, ${aggModule}.t()}`;
  return `  @doc "${doc}"
  @spec ${fnName}(${aggModule}.t(), map()${staging ? ", list()" : ""}) ::
          ${okSpec} | ${errSpec}${denialSpec}
  def ${fnName}(%${aggModule}{} = row, params${staging ? ", __callbacks" : ""}${actorParam}) when is_map(params) do
${bodyContent}
  end`;
}

/** `__save_<agg>(row, new? \\ false)` for a document aggregate — the one
 *  write of a row a workflow body changed in memory (`save-plan.ts`).  The
 *  embed diffs against the STORED document, re-read here, because the handle
 *  already carries the new one; the lock filters on the version the handle
 *  was loaded with, so a write that raced it answers `{:error, :conflict}`.  A
 *  row the body inserted keeps its version: the insert was its save. */
export function renderDocSaveFunction(
  facadeMod: string,
  agg: AggregateIR,
  /** Some save passes the work its apply steps staged (`opStagesForSave`),
   *  run with the written row in the save's transaction. */
  staged = false,
): string {
  const aggModule = `${facadeMod}.${upperFirst(agg.name)}`;
  const appModule = facadeMod.split(".")[0]!;
  const fn = saveFnName(agg.name);
  const v = ROW_VERSION_COLUMN;
  const version = savesLockVersion(agg)
    ? `        |> Ecto.Changeset.change(%{})\n        |> Ecto.Changeset.optimistic_lock(:${v}, fn version -> if new?, do: version, else: version + 1 end)`
    : `        |> Ecto.Changeset.change(%{${v}: if(new?, do: row.${v}, else: row.${v} + 1)})`;
  if (!staged) {
    return `  @doc "The one write of the \`${upperFirst(agg.name)}\` a workflow body changed in memory — one version bump."
  @spec ${fn}(${aggModule}.t(), boolean()) ::
          {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t() | :conflict}
  def ${fn}(%${aggModule}{} = row, new? \\\\ false) do
    case ${platformModule(appModule, "RepoRecords")}.get(${aggModule}, row.id) do
      nil ->
        {:error, :conflict}

      stored ->
        %{stored | ${v}: row.${v}}
${version}
        |> Ecto.Changeset.put_embed(:data, Map.from_struct(row.data))
        |> ${aggModule}Repository.persist_change()
    end
  end`;
  }
  return `  @doc "The one write of the \`${upperFirst(agg.name)}\` a workflow body changed in memory — one version bump — and the work its apply steps staged, in one transaction."
  @spec ${fn}(${aggModule}.t(), boolean(), [(${aggModule}.t() -> term())]) ::
          {:ok, ${aggModule}.t()} | {:error, Ecto.Changeset.t() | term()}
  def ${fn}(%${aggModule}{} = row, new? \\\\ false, callbacks \\\\ []) do
    case ${platformModule(appModule, "RepoRecords")}.get(${aggModule}, row.id) do
      nil ->
        {:error, :conflict}

      stored ->
        changeset =
          %{stored | ${v}: row.${v}}
${version.replaceAll("        |>", "          |>")}
          |> Ecto.Changeset.put_embed(:data, Map.from_struct(row.data))

${stagedSaveTransaction(appModule, `${aggModule}Repository`, "        ")}
    end
  end`;
}

/** `<op>_<agg>(row, params)` for a RETURNING (`: A or B`) document operation —
 *  runs the body in struct mode, returning the tagged result the controller's
 *  `<op>_<agg>_result/2` translates to HTTP (success → 200 + wire, error variant
 *  → RFC-7807).
 *
 *  A MUTATING returning op PERSISTS its embed re-write, like the relational
 *  sibling — projecting the mutated struct in memory instead would silently
 *  drop the write.  The persist gate is the SAME predicate
 *  the shared returning-op controller uses for its `{:error, %Ecto.Changeset{}}`
 *  clause (`returningOpPersistsChangeset`), so the op fn + controller never
 *  disagree.  A non-committing body (pure read, or an unconditional error return)
 *  stays in-memory (no DB round-trip), byte-identical to before.  Audited-returning
 *  + provenanced doc ops are validate-gated, so the prov/audit/emit-hoist/ref-coll
 *  shapes of the relational path can't reach here — only the plain aggregate-success
 *  and shape-C (non-aggregate success return) persists apply. */
export function renderDocReturningOpFunction(
  facadeMod: string,
  op: OperationIR,
  agg: AggregateIR,
  ctx: BoundedContextIR,
  opFragments?: OpFragment[],
): string {
  const opSnake = snake(op.name);
  const aggPascal = upperFirst(agg.name);
  const aggSnake = snake(agg.name);
  const aggModule = `${facadeMod}.${aggPascal}`;
  const repoMod = `${aggModule}Repository`;
  const appModule = facadeMod.split(".")[0]!;
  const actorParam = opUsesCurrentUser(op) ? ", current_user \\\\ nil" : "";

  const hasAudit = commandAudited(op);
  // One linear body + its persist/return tail.  For a body that branches per
  // path (`op-tree.ts`) this runs once per leaf, over that path as its own
  // linear operation; a linear body is its own single leaf.
  const leafParts = (
    op: OperationIR,
    segment?: ReadonlySet<StmtIR>,
    indexBase = 0,
  ): { body: string[]; tailLines: string[] } => {
    const persists = returningOpPersistsChangeset(op, agg, ctx);
    const fallThrough = returningOpHasSuccessPath(op, agg);
    const lastStmt = op.statements[op.statements.length - 1];
    const trailingReturn =
      lastStmt?.kind === "return" ? (lastStmt as Extract<StmtIR, { kind: "return" }>) : undefined;
    // A trailing `return this` / aggregate-typed success return commits the same
    // mutated aggregate as a fall-through; a trailing NON-aggregate success return
    // (shape C, `return Reserved {…}`) re-renders its own tuple over the saved embed.
    const trailingIsAggregate =
      trailingReturn !== undefined &&
      (trailingReturn.value.kind === "this" || trailingReturn.variantTag === agg.name);
    const aggregateSuccess = persists && (fallThrough || trailingIsAggregate);
    // An AUDITED returning op records its audit row INSIDE the persist
    // transaction, so the history row commits atomically with the embed re-write —
    // the same tail the named-op audit path uses, wrapped around the
    // #1774 returning-op persist.  `audit_before` is the pre-mutation document.
    const { body, trailingReturnLine } = docOpStructBody(
      op,
      agg,
      facadeMod,
      ctx,
      opFragments,
      /* excludeTrailingReturn */ persists && trailingReturn !== undefined,
      segment,
      indexBase,
    );

    // The persist changeset — re-embed the mutated struct + bump version, round-tripped
    // through the doc repo's `persist_change` (shared by every persisting shape).
    // M-T6.27: on a `versioned` aggregate the bump rides `optimistic_lock(:version)`
    // (CAS + the same +1); unversioned keeps the plain bump.
    const persistChangeset = [
      "    changeset =",
      "      row",
      savesLockVersion(agg)
        ? `      |> Ecto.Changeset.change(%{})\n      |> Ecto.Changeset.optimistic_lock(:${ROW_VERSION_COLUMN})`
        : `      |> Ecto.Changeset.change(%{${ROW_VERSION_COLUMN}: row.${ROW_VERSION_COLUMN} + 1})`,
      "      |> Ecto.Changeset.put_embed(:data, Map.from_struct(record))",
      "",
    ];
    const auditCall = hasAudit
      ? auditRecordCall({
          appModule,
          operationId: camelId(operationIdOf(ctx.payloads, agg, op.name)),
          action: op.name,
          targetType: aggPascal,
          targetId: "saved.id",
          before: "audit_before",
          after: wireSnapshot("saved", true, appModule),
          indent: "          ",
        })
      : "";
    // Wrap the persist (+ audit tx) around a committed-`saved` success arm.  Audited:
    // persist + record the audit row in ONE transaction, then project off the saved
    // row post-commit.  Non-audited: the plain `case persist_change`.  `successArm`
    // lines sit in the `{:ok, saved} ->` clause (6-space base).
    const persistThen = (successArm: string[]): string[] =>
      hasAudit
        ? [
            ...persistChangeset,
            "    tx_result =",
            `      ${appModule}.Repo.transaction(fn ->`,
            `      case ${repoMod}.persist_change(changeset) do`,
            "        {:ok, saved} ->",
            auditCall,
            "          saved",
            "",
            "        {:error, reason} ->",
            `          ${appModule}.Repo.rollback(reason)`,
            "      end",
            "    end)",
            "",
            "    case tx_result do",
            ...successArm,
            "      {:error, reason} -> {:error, reason}",
            "    end",
          ]
        : [
            ...persistChangeset,
            `    case ${repoMod}.persist_change(changeset) do`,
            ...successArm,
            "      {:error, changeset} -> {:error, changeset}",
            "    end",
          ];

    let tailLines: string[];
    if (!persists) {
      // Non-committing: a fall-through returns the in-memory wire projection off the
      // (possibly mutated but uncommitted) embed; an explicit `return` renders inline
      // in `body`.  Byte-identical to the pre-#1774 doc path for these shapes.
      tailLines = fallThrough
        ? [`    {:ok, ${docWireMap(agg, "row.id", "record", `row.${ROW_VERSION_COLUMN}`)}}`]
        : [];
    } else if (aggregateSuccess) {
      // Mutating success (fall-through OR normalized trailing `return this`): persist,
      // then project the aggregate wire off the SAVED embed.
      tailLines = persistThen([
        `      {:ok, saved} -> {:ok, ${docWireMap(agg, "saved.id", "saved.data", `saved.${ROW_VERSION_COLUMN}`)}}`,
      ]);
    } else {
      // Shape C: a mutating body ending in a NON-aggregate success return
      // (`return Reserved {…}`).  Persist FIRST, rebind `record = saved.data`, then
      // render the trailing return over the saved embed so its `this.*` reads reflect
      // the persisted values.
      tailLines = persistThen([
        "      {:ok, saved} ->",
        "        record = saved.data",
        `        ${trailingReturnLine}`,
        "",
      ]);
    }
    // A trailing `return match { … }` that can answer an error arm decides its
    // arm before the write, so the error arm persists nothing.
    if (
      persists &&
      trailingReturn?.armVariants &&
      trailingReturnLine !== undefined &&
      returnCanFail(trailingReturn, (tag) =>
        ctx.payloads.some((p) => p.name === tag && p.kind === "error"),
      )
    ) {
      tailLines = decideArmBeforePersist(`    ${trailingReturnLine}`, tailLines);
    }
    return { body, tailLines };
  };
  const persists = returningOpPersistsChangeset(op, agg, ctx);
  const { params, guardClauses, rc } = docOpStructBody(op, agg, facadeMod, ctx);
  let body: string[];
  let tailLines: string[];
  if (isOpTree(op.statements)) {
    body = renderOpTree(op.statements, {
      ...docTreeHooks(op, ctx, rc),
      renderLeaf: (path, segment) => {
        const leaf = leafParts(
          { ...op, statements: path },
          new Set(segment),
          path.length - segment.length,
        );
        return [...leaf.body, ...leaf.tailLines];
      },
    });
    tailLines = [];
  } else {
    ({ body, tailLines } = leafParts(op));
  }

  // `record = row.data` is live when the body reads/writes it, a persist reads it
  // (`Map.from_struct(record)`), the in-memory success projects its fields, or a
  // hoisted guard reads `record.<field>`; otherwise skip it (and underscore `row`,
  // read only for `.data`) so the head doesn't warn under -Werror.  A persisting op
  // always reads `row` (`put_embed` on it), so `row` is never underscored there.
  const usesRecord =
    body.some((l) => /\brecord\b/.test(l)) ||
    tailLines.some((l) => /\brecord\b/.test(l)) ||
    guardClauses.some((l) => /\brecord\b/.test(l));
  const recordBind = usesRecord ? [`    record = row.data`] : [];
  // An audited op captures the pre-mutation snapshot before `record = row.data`
  // (row is never rebound, so `row.data` still sees the stored blob).
  const auditBeforeBind = hasAudit
    ? [`    audit_before = ${wireSnapshot("row", true, appModule)}`]
    : [];
  const rowName = persists || usesRecord ? "row" : "_row";
  // A guarded op hoists its guards into a leading `with ensure(...)` chain
  // (403/422 denials): the `audit_before` capture + `record = row.data` + params
  // stay before the `with`, the body + the persist/return tail move inside the `do`
  // block.  A guard-free op keeps the flat layout.
  const bodyContent =
    guardClauses.length > 0
      ? [
          ...auditBeforeBind,
          ...recordBind,
          ...params,
          ...wrapOpBodyWithGuards(guardClauses, [...body, ...tailLines]),
        ].join("\n")
      : [...auditBeforeBind, ...recordBind, ...params, ...body, ...tailLines].join("\n");
  const denialSpec =
    guardClauses.length > 0 || opHasGuards(op) ? " | {:error, {atom(), term()}}" : "";
  // A persisting op can additionally fail its persist changeset validation; an
  // audited persist wraps in `Repo.transaction`, whose failure is `{:error, term()}`.
  const changesetSpec = persists
    ? hasAudit
      ? " | {:error, term()}"
      : " | {:error, Ecto.Changeset.t()}"
    : "";
  return `  @doc "Returning operation \`${op.name}\` on \`${aggPascal}\` (document shape, exception-less)${persists ? " — persists the mutated embed" : ""}."
  @spec ${opSnake}_${aggSnake}(${aggModule}.t(), map()) ::
          {:ok, term()} | {:error, binary(), map()}${changesetSpec}${denialSpec}
  def ${opSnake}_${aggSnake}(%${aggModule}{} = ${rowName}, params${actorParam}) when is_map(params) do
${bodyContent}
  end`;
}

/** The success wire map a returning op projects off the embed — the same `id` +
 *  stored-field shape (camelCase keys) the document `serialize/1` emits, so the op
 *  response matches `GET /<plural>/:id`.  `idExpr` supplies the id (off the root
 *  row / saved row — the embed carries none, `@primary_key false`); `recvExpr` is
 *  the struct the fields read off (`record` in-memory, `saved.data` post-commit). */
function docWireMap(
  agg: AggregateIR,
  idExpr: string,
  recvExpr: string,
  versionExpr: string,
): string {
  // The `rowVersion` counter is a column on the ROOT row, not the `:data` embed
  // (`docFields` excludes it — B5), so it reads off `versionExpr` (the root), not
  // `recvExpr`.  Present iff the aggregate carries the (default-on) concurrency
  // token, so the op-response wire shape matches `GET /<plural>/:id`.
  const hasVersion = agg.fields.some((f) => f.name === ROW_VERSION_FIELD && f.access === "token");
  const entries = [
    `"id" => ${idExpr}`,
    ...docFields(agg).map((f) => `${JSON.stringify(f.name)} => ${recvExpr}.${snake(f.name)}`),
    ...(hasVersion ? [`${JSON.stringify(ROW_VERSION_FIELD)} => ${versionExpr}`] : []),
  ];
  return `%{${entries.join(", ")}}`;
}

// CLAIM (W2-elixir-document): in-app capability filtering on the document read
// path — see the draft PR.
