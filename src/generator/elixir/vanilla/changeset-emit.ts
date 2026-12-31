// ---------------------------------------------------------------------------
// Vanilla per-aggregate Changeset module — `lib/<app>/<ctx>/<agg>_changeset.ex`.
// vanilla-foundation-tdd-plan.md.
//
// Plain Ecto.Changeset cast/3 + validate_required.  Per-action
// `change_<op>/2` helpers wrap the basic cast with the action's param
// allow-list.  Per-field `validate_*` (length, format, …) deferred to a later
// slice.  The constraints ARE available at the IR layer now —
// `src/ir/util/invariant-classify.ts`'s `singleFieldShape` yields
// min/max/between/len-*/regex patterns from invariants (the same
// classifier Zod and FluentValidation consume); this emitter just
// doesn't consume it yet.
// ---------------------------------------------------------------------------

import { aggregateTableName } from "../../../ir/enrich/storage-names.js";
import {
  createInputFields,
  createOmissionValue,
  declaredCreateParamNames,
  isRequiredCreateInput,
  isRequiredUpdateInput,
} from "../../../ir/enrich/wire-projection.js";
import type {
  AggregateIR,
  BoundedContextIR,
  FieldIR,
  OperationIR,
  SystemIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { outboundReferenceFields } from "../../../ir/util/aggregate-flags.js";
import { baseOf, ownFieldsOf, uniqueKeyIndex } from "../../../ir/util/inheritance.js";
import { singleFieldConstraints } from "../../../ir/util/invariant-classify.js";
import { aggregateHasMergePatchUpdate } from "../../../ir/util/merge-patch.js";
import { foreignValueObjects } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType } from "../../../ir/util/ref-collection.js";
import type { ServerInitSeed } from "../../../ir/util/server-init-seed.js";
import { aggregateTypeKey } from "../../../ir/util/wire-policy.js";
import { elixirString, snake, upperFirst } from "../../../util/naming.js";
import { ROW_VERSION_COLUMN } from "../../../util/row-version.js";
import { isServerSourcedDefault } from "../../_frontend/server-default.js";
import { namedRuleText } from "../../_i18n/rule-text.js";
import { ELIXIR_RUNTIME as RT } from "../../_symbols/plan.js";
import { serverSeededFields } from "../../construction-default.js";
import { contextFile } from "../layout.js";
import { renderExpr as renderElixirExpr } from "../render-expr.js";
import { exFieldCode, exFieldMessage, exLit, exValuePrefix } from "../wire-policy-ex.js";
import {
  decimalIngressPaths,
  isStringField,
  renderDecimalIngressHelpers,
  renderDecimalIngressList,
  renderRequirePresentHelper,
} from "./changeset-ingress.js";
import {
  aggregateHasDomainFloorCodes,
  aggregateHasResidualInvariants,
  namedRoutesToResidual,
  opAssertedInvariants,
  renderInvariantValidatorFn,
  renderOpInvariantAssertFn,
  renderPatchInvariantFn,
} from "./changeset-invariant-emit.js";
import {
  aggregateBodyValueObjectFields,
  ectoValidator,
  voHasConstraints,
} from "./changeset-validators.js";
import { exInt32Range, exMoneyColumnSql, exMoneyMaxExclusive } from "./codec-spelling-ex.js";
import { normalizeDatetime } from "./datetime-type-emit.js";
import { isVanillaDocAgg, renderDocChangeset } from "./document-emit.js";
import { isEventSourced } from "./eventsourced-emit.js";
import { isAbstractBase } from "./inheritance-emit.js";
import { isVoValuedType, NORMALIZE_KEYS_DEFP, NORMALIZE_VO_KEYS_DEFP } from "./key-normalize.js";
import { managedTimestampNames } from "./managed-timestamps.js";
import { refCollFieldNames } from "./ref-collection-emit.js";
import { usesRelationalContainments } from "./schema-emit.js";
import { stampedFieldNames } from "./stamp-emit.js";
import { valueCollectionsWithVo } from "./value-collection-schema-emit.js";
import { savesLockVersion } from "./version-check-ex.js";

/** The cast/required derivations below run over real `FieldIR`s so they can
 *  consume the canonical create/update required-ness rules from
 *  `wire-projection` (which need the field's `default` and its typed `TypeIR`)
 *  instead of re-deciding from `optional` alone. */
type AggField = FieldIR;

/** A lifecycle-managed field (audit `createdBy`/`updatedBy`, etc.) is never cast
 *  from client attrs nor `validate_required`d — the server owns its value and
 *  the lifecycle stamp `put_change`s it on the changeset right before persist
 *  (see `stampPutChanges`).  Casting it would let a client spoof the actor; a
 *  `validate_required` on it would reject the create before the stamp runs. */
function isManaged(f: AggField): boolean {
  return f.access === "protected" || f.access === "stamped";
}

/** The scalar columns a changeset casts: declared fields minus the id, the
 *  server-managed fields (audit stamps, managed timestamps), the
 *  lifecycle-stamp targets (`tenantOwned`'s `tenantId`, `createdAt := now()`),
 *  and the association-backed fields (value-object collections, `X id[]`
 *  reference collections) — those are wired via `cast_assoc`/`put_assoc`, not
 *  `cast`.  A stamp target is server-owned: the repository `put_change`s it
 *  right before persist, so it must be neither `cast` (a client can't spoof it;
 *  a smuggled value is simply dropped) nor `validate_required`d (that runs
 *  BEFORE the stamp and rejects the create — the 422 `tenant_id can't be blank`
 *  bug for `tenantOwned`). */
function filterCastableFields(
  fields: readonly AggField[],
  agg: AggregateIR,
  ctx: BoundedContextIR,
): AggField[] {
  const vcFieldNames = new Set(valueCollectionsWithVo(agg, ctx).map((v) => v.vc.fieldName));
  const managedTs = managedTimestampNames(agg);
  const stampedFields = stampedFieldNames(agg);
  return fields.filter(
    (f) =>
      f.name !== "id" &&
      !isManaged(f) &&
      !managedTs.has(f.name) &&
      !stampedFields.has(snake(f.name)) &&
      !vcFieldNames.has(f.name) &&
      !isRefCollectionType(f.type),
  );
}

function castScalarFields(agg: AggregateIR, ctx: BoundedContextIR): AggField[] {
  return filterCastableFields(agg.fields as AggField[], agg, ctx);
}

/** Per-field constraint validators derived from single-field invariants (the
 *  same `singleFieldConstraints` classifier Zod / FluentValidation / the Java
 *  validator consume) — `f >= N` → `validate_number`, `f.length <= N` →
 *  `validate_length`, `f.matches(r)` → `validate_format`.  Guarded / cross-field
 *  invariants return null and keep their domain-level enforcement.  Only fields
 *  that are actually cast get a validator.
 *
 *  One list, read by both the cast seams and (its NAMED subset, `namedOnly`)
 *  `validate_field_invariants/1`, which an operation persist pipes through; a
 *  unnamed rule reaches the operation path through `assert_op_invariants/1`
 *  instead, so it answers the operation's domain-error shape. */
export function fieldInvariantValidatorLines(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  namedOnly = false,
): string[] {
  const castFields = new Set(castScalarFields(agg, ctx).map((f) => snake(f.name)));
  return (agg.invariants ?? []).flatMap((inv) =>
    namedOnly && inv.message == null
      ? []
      : // A named rule that routes to the `validate_invariants/1` residual
        // carrier (to carry its wire `code`) is emitted there, not as a native
        // `validate_*` line — otherwise it would double-validate. An unnamed
        // rule (and a named rule that can't route) keeps its native line.
        namedRoutesToResidual(inv)
        ? []
        : (singleFieldConstraints(inv) ?? [])
            .filter((c) => castFields.has(snake(c.field)))
            .map((c) =>
              ectoValidator(snake(c.field), c.pattern, inv.message && namedRuleText(inv.message)),
            ),
  );
}

/** The invariant pipes an operation persist appends to its
 *  `change(%{}) |> force_change(…)` changeset, `indent` spaces deep.  That
 *  changeset never passes through `base_changeset`, so it re-runs the floor
 *  there: every unnamed rule as the operation's domain error
 *  (`assert_op_invariants/1`), the named single-field validators
 *  (`validate_field_invariants/1`), and the residual cross-field / guarded /
 *  coded rules (`validate_invariants/1`, or its `validate_domain_floor/1` twin
 *  when a named rule carries a wire code).  Empty when the aggregate declares
 *  none, so such an op is unchanged. */
export function opPersistInvariantPipes(
  agg: AggregateIR,
  ctx: BoundedContextIR,
  changesetMod: string,
  indent: number,
): string {
  const pad = `\n${" ".repeat(indent)}|> ${changesetMod}.`;
  const asserted = opAssertedInvariants(agg).length > 0 ? `${pad}assert_op_invariants()` : "";
  const field =
    fieldInvariantValidatorLines(agg, ctx, true).length > 0
      ? `${pad}validate_field_invariants()`
      : "";
  const invFn = aggregateHasDomainFloorCodes(agg) ? "validate_domain_floor" : "validate_invariants";
  const residual = aggregateHasResidualInvariants(agg) ? `${pad}${invFn}()` : "";
  return `${asserted}${field}${residual}`;
}

/** A TPH/TPC concrete subtype's canonical `update` carries only its OWN
 *  declared fields — the abstract base's fields are not update params
 *  (`docs/inheritance.md`; the `inheritance.ddd` / `payments.ddd` corpus
 *  fixtures assert this explicitly: "the canonical update of a TPH subtype
 *  carries only the subtype's own writable field"). Falls back to the full
 *  merged field list for a non-subtype aggregate. */
function updateSourceFields(agg: AggregateIR, ctx: BoundedContextIR): readonly AggField[] {
  const base = baseOf(agg, ctx.aggregates);
  return base ? (ownFieldsOf(agg, base) as AggField[]) : (agg.fields as AggField[]);
}

/** Update-editable scalar columns — {@link filterCastableFields} over
 *  {@link updateSourceFields}, minus `token` / `internal` / `immutable`
 *  (mirrors `wire-projection.forUpdateInput`).  A client PATCH may modify
 *  only these; `protected` is already dropped upstream. */
const UPDATE_EXCLUDED_ACCESS: ReadonlySet<string> = new Set(["token", "internal", "immutable"]);
function updateScalarFields(agg: AggregateIR, ctx: BoundedContextIR): AggField[] {
  return filterCastableFields(updateSourceFields(agg, ctx), agg, ctx).filter(
    (f) => !UPDATE_EXCLUDED_ACCESS.has(f.access ?? ""),
  );
}

/** Whether an aggregate needs a dedicated `update_changeset/2` distinct from
 *  `base_changeset/2` — true when the generic update must behave differently
 *  from create: it owns a contained part (whose bulk-replace on PATCH would
 *  bypass the part's own add/remove operation), carries an update-excluded
 *  field (immutable / token / internal that create sets but update must not),
 *  or is `versioned` (needs `optimistic_lock`).  When false, the update path
 *  reuses `base_changeset` unchanged (strict additivity — byte-identical). */
export function aggregateNeedsUpdateChangeset(
  agg: AggregateIR,
  ctx?: BoundedContextIR,
  _sys?: SystemIR,
): boolean {
  if (isEventSourced(agg) || isAbstractBase(agg)) return false;
  if (savesLockVersion(agg)) return true;
  // A merge-patch update (RS-47) judges each rule by which keys the patch
  // carried, which only the dedicated seam knows how to do.
  if (aggregateHasMergePatchUpdate(agg)) return true;
  if ((agg.contains ?? []).length > 0) return true;
  // The update-excluded-field check needs the context (value-collection
  // resolution); the emitter always has one, so routing stays in step.
  if (!ctx) return false;
  return updateScalarFields(agg, ctx).length !== castScalarFields(agg, ctx).length;
}

export function emitVanillaChangesets(
  appModule: string,
  ctx: BoundedContextIR,
  out: Map<string, string>,
  sys?: SystemIR,
): void {
  const ctxModule = upperFirst(ctx.name);
  for (const agg of ctx.aggregates) {
    // Event-sourced aggregates mutate via emit+fold, not Ecto changesets.
    if (isEventSourced(agg)) continue;
    // An abstract inheritance base is never instantiated — it has no write seam
    // (insert/update/delete) and so no changeset.  Its concrete subtypes carry
    // their own.  Emitting one would reference a `%Base{}` struct the read-only
    // base schema (or, for TPC, no schema at all) doesn't back as a writable row.
    if (isAbstractBase(agg)) continue;
    const aggSnake = snake(agg.name);
    const ctxSnake = snake(ctx.name);
    const appSnake = appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());
    out.set(
      contextFile(appSnake, ctxSnake, `${aggSnake}_changeset.ex`),
      isVanillaDocAgg(agg, ctx, sys)
        ? renderDocChangeset(appModule, ctxModule, agg)
        : renderChangeset(appModule, ctxModule, agg, ctx, sys),
    );
  }
}

function renderChangeset(
  appModule: string,
  ctxModule: string,
  agg: AggregateIR,
  ctx: BoundedContextIR,
  sys?: SystemIR,
): string {
  const aggPascal = upperFirst(agg.name);
  const aggModule = `${appModule}.${ctxModule}.${aggPascal}`;
  const changesetMod = `${aggModule}Changeset`;
  // Value-object collection fields (`charges: Money[]`) are `has_many`
  // associations cast via `cast_assoc`, NOT scalar columns — exclude them from
  // the flat `cast`/`validate_required` field lists (casting an association
  // field raises `unknown field`).
  // Reference-collection (`X id[]`) fields are `many_to_many` relationships, not
  // castable columns either — `cast`ing one raises `unknown field`, and a
  // `validate_required` on a relationship is meaningless.  They're wired via
  // `put_assoc` on the create/update path (repository-emit), so drop them too.
  const vcFieldNames = new Set(valueCollectionsWithVo(agg, ctx).map((v) => v.vc.fieldName));
  // `createdAt`/`updatedAt` stay out of the cast ONLY when they are actually
  // server-managed (a `stamp` target or a `protected` / `stamped` field); a plain declared
  // timestamp field is cast + validated like any column (see managed-timestamps).
  const allFields = castScalarFields(agg, ctx);
  // Required-ness comes from the canonical create-input rule, NOT from type
  // nullability alone: an explicit `= default` and a bare `bool`'s implicit
  // default both make a field OMITTABLE input, exactly as the Hono / .NET /
  // Java / Python create DTOs already encode.  Deciding it locally here is what
  // made Phoenix the sole backend to 422 `can't be blank` on a create that
  // every other backend accepted.
  const requiredFields = allFields.filter((f) => isRequiredCreateInput(f));

  // Dropping an omittable field from `validate_required` is only half the fix:
  // its column is still `null: false`, so without a value the 422 would simply
  // become an insert failure.  Supply the declared default for every omittable
  // create input that has one — an explicit `= <expr>` (rendered in-language)
  // or a bare `bool`'s implicit `false`.  Applied AFTER `cast`, so it also
  // covers an explicit `null` in the body, and keyed on the RESOLVED field
  // value, so an update over a loaded struct (which already has one) is a
  // no-op.  Nullable-with-no-default fields are skipped: `nil` is their value.
  //
  // Server-sourced defaults (`now()` / `currentUser.*`) are deliberately NOT
  // here — the controller coalesces those into the params ahead of the
  // changeset (`api-emit`), because they need the per-request actor.
  const defaultLines = allFields
    .filter((f) => !isRequiredCreateInput(f))
    .map((f) => {
      const omission = createOmissionValue(f);
      if (omission.kind === "null") return null;
      const value =
        omission.kind === "false"
          ? "false"
          : // A non-nullable collection omits to the empty list.  Ecto casts
            // `[]` for an `{:array, _}` / `embeds_many` field the same way it
            // casts a supplied list, so this needs no per-element shape.
            omission.kind === "empty-collection"
            ? "[]"
            : isServerSourcedDefault(omission.expr)
              ? null
              : renderElixirExpr(omission.expr);
      return value === null ? null : `    |> __default(:${snake(f.name)}, ${value})`;
    })
    .filter((l): l is string => l !== null);
  // A server-owned field (`protected openedAt: datetime`) is off the create input
  // and carries no default: it takes the language-defined absent value from the
  // shared seed table, the value every other backend's create factory names.
  // Without it the insert put a NULL into its `null: false` column (500).
  for (const { field, seed } of serverSeededFields(agg)) {
    defaultLines.push(
      `    |> __default(:${snake(field.name)}, ${elixirServerInitSeed(seed, field.type)})`,
    );
  }
  const defaultBlock = defaultLines.length > 0 ? `\n${defaultLines.join("\n")}` : "";
  const defaultHelper =
    defaultLines.length > 0
      ? `

  # Supply an omittable create input's declared default when the attrs carried
  # no value (or an explicit null), so the \`null: false\` column is satisfied
  # without \`validate_required\` rejecting a create the wire contract accepts.
  defp __default(changeset, field, value) do
    if is_nil(get_field(changeset, field)),
      do: put_change(changeset, field, value),
      else: changeset
  end`
      : "";

  const allCols = allFields.map((f) => `:${snake(f.name)}`).join(", ");
  const requiredCols = requiredFields.map((f) => `:${snake(f.name)}`).join(", ");

  // String columns keep a blank value (`changeset-ingress.ts`): they are cast
  // separately with `empty_values: []`, and their presence check is nil-only.
  // An aggregate with no string column keeps the single `cast` and
  // `validate_required` (byte-identical).
  const atoms = (fs: readonly AggField[]): string => fs.map((f) => `:${snake(f.name)}`).join(", ");
  const stringFields = allFields.filter(isStringField);
  const hasStrings = stringFields.length > 0;
  const requiredStrings = requiredFields.filter(isStringField);
  const stringDecls = hasStrings
    ? `\n  @string_fields [${atoms(stringFields)}]\n  @required_strings [${atoms(requiredStrings)}]`
    : "";
  const castLines = (cols: string, strings: string): string =>
    hasStrings
      ? `cast(attrs, ${cols} -- ${strings})\n    |> cast(attrs, ${strings}, empty_values: [])`
      : `cast(attrs, ${cols})`;
  const requireLines = (req: string, reqStrings: string): string =>
    hasStrings
      ? `validate_required(${req} -- ${reqStrings})\n    |> __require_present(${reqStrings})`
      : `validate_required(${req})`;
  // Decimal leaves the ingress guard checks on create (top-level money/decimal
  // columns and value-object leaves).
  const vosForIngress = [...ctx.valueObjects, ...foreignValueObjects(ctx)];
  const createDecimalPaths = decimalIngressPaths(allFields, vosForIngress);
  const createIngressLine =
    createDecimalPaths.length > 0 ? `\n    |> ${RT.decimalIngress}(attrs, @decimal_ingress)` : "";

  // Per-field constraint validators derived from single-field invariants (the
  // same `singleFieldConstraints` classifier Zod / FluentValidation / the Java
  // validator consume) — `f >= N` → `validate_number`, `f.length <= N` →
  // `validate_length`, `f.matches(r)` → `validate_format`.  Guarded / cross-field
  // invariants return null and keep their domain-level enforcement.  Only fields
  // that are actually cast (`@all_fields`) get a validator.
  const validatorLines = fieldInvariantValidatorLines(agg, ctx);
  const namedFieldLines = fieldInvariantValidatorLines(agg, ctx, true);
  const opAssertFn = renderOpInvariantAssertFn(agg, `${appModule}.${ctxModule}`);
  // An operation persist is a `change(%{}) |> force_change` changeset that
  // never passes through `base_changeset`.  A unnamed rule reaches it as
  // `assert_op_invariants/1` (the operation's domain error); the NAMED
  // single-field lines reach it as this public function.
  const fieldInvariantFn =
    namedFieldLines.length > 0
      ? `\n\n  @doc "Assert the aggregate's named single-field invariants on a changeset built outside \`base_changeset\` — the operation persist."
  def validate_field_invariants(changeset) do
    changeset
${namedFieldLines.join("\n")}
  end`
      : "";
  // Money RANGE (M-T6.60 divergence 3) — one `validate_change` per cast money
  // COLUMN.  The create/update path never reaches `__decimal_param` (the
  // op-param guard): it casts straight onto the `:decimal` field, and
  // `Ecto.Type.cast(:decimal, "<40 digits>")` succeeds, so the value reached
  // ${exMoneyColumnSql()} and the DATABASE refused it — a 500 for a client fault.
  // A value object's money leaf is not covered here: the field cast is the
  // virtual value object, whose leaves reach their columns at the write seam.
  const moneyColumns = allFields
    .filter((f) => {
      const t = f.type.kind === "optional" ? f.type.inner : f.type;
      return t.kind === "primitive" && t.name === "money";
    })
    .map((f) => snake(f.name));
  const moneyRangeLines = moneyColumns.map(
    (f) => `    |> validate_change(:${f}, &${RT.moneyRange}/2)`,
  );
  const moneyRangeHelper =
    moneyColumns.length > 0
      ? `

  # The money column is ${exMoneyColumnSql()}; a well-formed decimal string of any
  # magnitude casts cleanly onto it, so without this the DATABASE is what
  # refuses an over-large price — a 500 for a client fault.  The bound is
  # derived from the column's own precision, so one constant governs the guard
  # and the DDL (M-T6.60 divergence 3).
  defp ${RT.moneyRange}(field, %Decimal{} = value) do
    if Decimal.lt?(Decimal.abs(value), Decimal.new(${exMoneyMaxExclusive()})),
      do: [],
      else: [
        {field,
         {${exLit(`${exValuePrefix("money-range")}: `)} <> Jason.encode!(Decimal.to_string(value)),
          [${RT.msgCode}: ${exFieldCode("money-range")}, ${RT.ruleParams}: %{value: Decimal.to_string(value)}]}}
      ]
  end

  defp ${RT.moneyRange}(_field, _value), do: []`
      : "";
  // Int32 RANGE (Schemathesis F11) — the integral twin of the money guard
  // above, and the same failure: an `int` field is a Postgres `integer`
  // COLUMN, `Ecto.Type.cast(:integer, 9543751572142)` succeeds, and the
  // DATABASE is what refuses the write — a 500 for a client fault.  The
  // published schema now declares the bound (`openapi-emit.ts`), so a request
  // that CONFORMS to the contract can no longer 500.  `validate_number/3`
  // rather than a hand-rolled `validate_change`: it already skips an absent
  // change and renders through the same 422 responder.  A `long` is a `bigint`
  // and is left alone — its declared ceiling is the cross-backend
  // `D-LONG-AVG-DEFAULTS` one, not int64.
  const int32Columns = allFields
    .filter((f) => {
      const t = f.type.kind === "optional" ? f.type.inner : f.type;
      return t.kind === "primitive" && t.name === "int";
    })
    .map((f) => snake(f.name));
  // A \`validate_change\` closure rather than \`validate_number\`: its error carries
  // the \`msg_code\` / \`rule_params\` the 422 body reports (\`field.integer-range\`
  // with the int32 bounds), which Ecto's own validator cannot attach.
  const int32RangeLines = int32Columns.map(
    (f) => `    |> validate_change(:${f}, &${RT.int32Range}/2)`,
  );
  const int32RangeHelper =
    int32Columns.length > 0
      ? `

  defp ${RT.int32Range}(field, value)
       when is_integer(value) and (value < ${exInt32Range().min} or value > ${exInt32Range().max}),
       do: [
         {field,
          {${exFieldMessage("integer-range")},
           [validation: :number, ${RT.msgCode}: ${exFieldCode("integer-range")}, ${RT.ruleParams}: %{min: ${exInt32Range().min}, max: ${exInt32Range().max}}]}}
       ]

  defp ${RT.int32Range}(_field, _value), do: []`
      : "";
  // A body `X id` is a `:binary_id` column, and `Ecto.Type.cast(:binary_id, ...)`
  // accepts ANY binary, so a non-uuid reaches the insert and `dump` raises
  // `Ecto.ChangeError` — a 500 for a client fault.  The same check the
  // path-id and op-param edges make (36 characters that cast), refused with the
  // fact's `malformed-id` message at the field's pointer.
  const idColumns = allFields
    .filter((f) => (f.type.kind === "optional" ? f.type.inner : f.type).kind === "id")
    .map((f) => snake(f.name));
  const idLines = idColumns.map((f) => `    |> validate_change(:${f}, &${RT.uuid}/2)`);
  const idHelper =
    idColumns.length > 0
      ? `

  defp ${RT.uuid}(field, value) do
    if is_binary(value) and byte_size(value) == 36 and match?({:ok, _}, Ecto.UUID.cast(value)),
      do: [],
      else: [{field, {${exFieldMessage("malformed-id")}, [${RT.msgCode}: ${exFieldCode("malformed-id")}]}}]
  end`
      : "";
  const validatorBlock =
    validatorLines.length > 0 ||
    moneyRangeLines.length > 0 ||
    int32RangeLines.length > 0 ||
    idLines.length > 0
      ? `\n${[...validatorLines, ...moneyRangeLines, ...int32RangeLines, ...idLines].join("\n")}`
      : "";

  // Containments round-trip via `cast_embed` (embedded jsonb) or `cast_assoc`
  // (relational child table, §11c — `on_replace: :delete` gives
  // replace-on-update, mirroring the value-object collection path).  `cast_embed`
  // forces the embed into the INSERT (an untouched `embeds_many` writes NULL,
  // violating the `null: false` jsonb column); `cast_assoc` casts each child via
  // the part module's `changeset/2`.
  const relationalContainment = usesRelationalContainments(agg, ctx, sys);
  const castEmbedLines = agg.contains
    .map((c) => {
      const f = snake(c.name);
      if (!relationalContainment) return `    |> cast_embed(:${f})`;
      const partMod = `${appModule}.${ctxModule}.${upperFirst(c.partName)}`;
      return `    |> cast_assoc(:${f}, with: &${partMod}.changeset/2)`;
    })
    .join("\n");
  const castEmbedBlock = castEmbedLines.length > 0 ? `\n${castEmbedLines}` : "";

  // Value-object collections (`charges: Money[]`) round-trip via `cast_assoc`
  // onto the child schema (`on_replace: :delete` gives replace-on-update).  The
  // ordinal is stamped into the RAW attrs element maps up front (see
  // `prepare_vc_attrs/1`), NOT onto the cast child changesets — Ecto forbids a
  // second `put_change` over a `cast_assoc` result ("cannot replace related …"),
  // which is exactly what a post-cast ordinal stamp would do on update.
  const valueCollections = valueCollectionsWithVo(agg, ctx);
  const castAssocLines = valueCollections
    .map(({ vc }) => {
      const f = snake(vc.fieldName);
      const childMod = `${appModule}.${ctxModule}.${vc.childTable
        .split("_")
        .map(upperFirst)
        .join("")}`;
      return `    |> cast_assoc(:${f}, with: &${childMod}.changeset/2)`;
    })
    .join("\n");
  const castAssocBlock = castAssocLines.length > 0 ? `\n${castAssocLines}` : "";
  // Attrs preprocessing for every value-collection field, done ONCE on the raw
  // attrs before `cast`/`cast_assoc`: (1) alias the camelCase wire key onto the
  // snake_case association key (the wire body is camelCase, Ecto associations are
  // snake_case); (2) stamp a positional `:ordinal` into each element map (the
  // client body carries none) so the array round-trips in declared order.  The
  // child schema's `changeset/2` casts `:ordinal`, so it flows through naturally.
  const vcSnakeKeys = valueCollections.map(
    ({ vc }) => `{"${snake(vc.fieldName)}", :${snake(vc.fieldName)}}`,
  );
  const keyAliasPairs = valueCollections
    .map(({ vc }) => {
      const camel = vc.fieldName; // already camelCase as authored
      const snk = snake(vc.fieldName);
      return camel === snk ? null : `      {${JSON.stringify(camel)}, ${JSON.stringify(snk)}}`;
    })
    .filter((p): p is string => p !== null);
  const aliasReduce =
    keyAliasPairs.length > 0
      ? `Enum.reduce(
      [
${keyAliasPairs.join(",\n")}
      ],
      attrs,
      fn {camel, snake_key}, acc ->
        case Map.fetch(acc, camel) do
          {:ok, v} -> acc |> Map.delete(camel) |> Map.put(snake_key, v)
          :error -> acc
        end
      end
    )`
      : "attrs";
  const normalizeHelper =
    valueCollections.length > 0
      ? `

  # Normalize the raw attrs for every value-collection field: alias the
  # camelCase wire key → snake association key, then stamp a positional ordinal
  # into each element map (before cast_assoc, so Ecto tracks one change per assoc).
  defp prepare_vc_attrs(attrs) when is_map(attrs) do
    attrs = ${aliasReduce}

    Enum.reduce([${vcSnakeKeys.join(", ")}], attrs, fn {str_key, atom_key}, acc ->
      key = if is_list(Map.get(acc, str_key)), do: str_key, else: atom_key

      case Map.fetch(acc, key) do
        {:ok, items} when is_list(items) ->
          stamped =
            items
            |> Enum.with_index()
            |> Enum.map(fn {item, i} ->
              item = vc_element_params(item)
              if is_map(item), do: Map.put(item, ordinal_key(item), i), else: item
            end)

          Map.put(acc, key, stamped)

        _ -> acc
      end
    end)
  end

  defp prepare_vc_attrs(attrs), do: attrs

  # A value object has no identity, so an element copied from another row (a
  # loaded child struct — \`src.conditions\` handed to a create) is its fields
  # alone: \`cast_assoc\` takes params, not structs, and the source row's
  # \`id\` would make Ecto match it as an existing child.
  defp vc_element_params(%{__struct__: _} = item) do
    item
    |> Map.from_struct()
    |> Map.drop([:__meta__, :id, :ordinal])
    |> Map.reject(fn {_k, v} -> match?(%Ecto.Association.NotLoaded{}, v) end)
  end

  defp vc_element_params(item), do: item

  # An element map is keyed by strings (controller) or atoms (workflow); the
  # ordinal takes the element's own key type, since Ecto \`cast\` rejects a map
  # mixing both.
  defp ordinal_key(item) do
    if Enum.any?(Map.keys(item), &is_atom/1), do: :ordinal, else: "ordinal"
  end`
      : "";
  const ordinalHelper = "";

  // Value-object invariant enforcement (F5).  A VO field is stored as a plain
  // `:map`, so `cast` accepts any object; we run the VO's own validating
  // constructor over the cast value to reject an invariant-violating VO (e.g. a
  // negative `Money`) at the real create/update path — not just in tests.  Only
  // single VO fields whose VO declares a single-field invariant get a line; a
  // VO without invariants (or an array-of-VO field) is left as-is.
  const vosByName = new Map(ctx.valueObjects.map((vo) => [vo.name, vo]));
  const voFieldLines = allFields
    .map((f) => {
      // Resolve the VO name, unwrapping an `optional` (`price: Money?`) — the
      // optional wrapper otherwise hides the value-object type and the field
      // would skip validation (the negative-price-accepted regression).
      const voName =
        f.type.kind === "valueobject"
          ? f.type.name
          : f.type.kind === "optional" && f.type.inner?.kind === "valueobject"
            ? f.type.inner.name
            : undefined;
      if (!voName) return null;
      const vo = vosByName.get(voName);
      if (!vo || !voHasConstraints(vo)) return null;
      const voMod = `${appModule}.${ctxModule}.${upperFirst(vo.name)}`;
      return `    |> validate_vo(:${snake(f.name)}, &${voMod}.new/1)`;
    })
    .filter((l): l is string => l !== null);
  // A single value object casts as one map (its virtual field), so without
  // this an undeclared key rode along and a missing required one reached the
  // aggregate invariants as nil (a 500).
  // `__shape_vo/4` keeps the declared keys and refuses an absent required one
  // at `/<field>/<key>`; it runs before the VO's constructor and the invariants.
  const voShapeLines = allFields
    .map((f) => {
      const t = f.type.kind === "optional" ? f.type.inner : f.type;
      if (t?.kind !== "valueobject") return null;
      const vo = vosByName.get(t.name);
      if (!vo) return null;
      const keys = vo.fields.map((vf) => `:${snake(vf.name)}`);
      const required = vo.fields
        .filter((vf) => vf.type.kind !== "optional")
        .map((vf) => `:${snake(vf.name)}`);
      return `    |> __shape_vo(:${snake(f.name)}, [${keys.join(", ")}], [${required.join(", ")}])`;
    })
    .filter((l): l is string => l !== null);
  const voBlock =
    voShapeLines.length + voFieldLines.length > 0
      ? `\n${[...voShapeLines, ...voFieldLines].join("\n")}`
      : "";
  const voShapeHelper =
    voShapeLines.length > 0
      ? `

  # A value object casts as one map, so the request map would arrive as
  # sent.  Keep only its declared keys (an
  # undeclared key is dropped, as the other backends' typed request bodies drop
  # it) and refuse an absent required one at \`/<field>/<key>\` — before the VO's
  # constructor and the aggregate invariants read it.
  defp __shape_vo(changeset, field, keys, required) do
    case fetch_change(changeset, field) do
      {:ok, value} when is_map(value) and not is_struct(value) ->
        names = Enum.map(keys, &Atom.to_string/1)
        shaped = Map.filter(value, fn {k, _} -> to_string(k) in names end)

        Enum.reduce(required, put_change(changeset, field, shaped), fn key, cs ->
          if is_nil(Map.get(shaped, Atom.to_string(key), Map.get(shaped, key))),
            do: add_error(cs, field, "can't be blank", validation: :required, ${RT.fieldPath}: [key]),
            else: cs
        end)

      _ ->
        changeset
    end
  end`
      : "";
  // A single VALUE OBJECT casts as one map (its virtual field) — cast
  // verbatim, with no nested changeset to recurse through — so neither
  // `__normalize_keys/1` (top level only) nor `cast_assoc`/`cast_embed` reaches
  // its sub-keys.  `{"dims": {"maxWidth": 3}}` was therefore STORED camelCase
  // while every read site (`wire-serialize.ts`, the expression renderer's VO
  // sub-field read, the VO's own `new/1`) looks up `:max_width`: a multi-word VO
  // field round-tripped as `null` on Phoenix and nowhere else (F2-W-01).  Snake
  // is the canonical stored key, so the sub-map is normalized on the way IN.
  const voKeyFields = allFields
    .filter((f) => isVoValuedType(f.type))
    .map((f) => JSON.stringify(snake(f.name)));
  const voKeyNormalizeLine =
    voKeyFields.length > 0
      ? `attrs = __normalize_vo_keys(attrs, [${voKeyFields.join(", ")}])\n    `
      : "";
  // The shared helper is emitted only when a VO field uses it (no unused defp
  // under `mix compile --warnings-as-errors`).
  const voHelper =
    voFieldLines.length > 0
      ? `

  # Run a value object's validating constructor over a cast map field; an
  # invariant violation surfaces as a changeset error rather than persisting.
  #
  # The VO's OWN errors are forwarded verbatim — its rule text, its
  # \`${RT.msgCode}\`, and its inner field name carried on \`${RT.fieldPath}\` so
  # ProblemDetails can render \`/sku/code\` rather than the whole object.  A flat
  # \`[{field, "is invalid"}]\` threw all three away: the wire said only that
  # something about \`/sku\` was wrong, so the frontend ACL could not bind the
  # 422 to the control that caused it and the rule text never reached the
  # user.  A VO casts as one map rather than an embed, so
  # there is no child changeset for the ProblemDetails walk to find — this is
  # the only place that path exists.
  defp validate_vo(changeset, field, new_fun) do
    validate_change(changeset, field, fn ^field, value ->
      if is_map(value), do: __vo_errors(field, new_fun.(value)), else: []
    end)
  end

  # An \`{:error, changeset}\` with an EMPTY error list would return \`[]\` here and
  # persist a value the VO rejected, so the flat marker is kept as the floor —
  # never a silent pass.
  defp __vo_errors(field, {:error, %Ecto.Changeset{errors: [_ | _] = errors}}) do
    Enum.map(errors, fn {inner_field, {msg, opts}} ->
      {field, {msg, Keyword.put(opts, :${RT.fieldPath}, [inner_field])}}
    end)
  end

  defp __vo_errors(field, {:error, _}), do: [{field, "is invalid"}]
  defp __vo_errors(_field, _ok), do: []`
      : "";

  // M-T5.1 — value objects BUILT by an operation body.  The op persists the
  // body's rebinding through `force_change`, which runs no validator, so a
  // body-side `qty := Qty { value: n }` was never checked on this backend.
  // `validate_body_value_objects/1` runs each such field's validating
  // constructor, tagging the error `body_value_object` so ProblemDetails
  // answers it on the DOMAIN-FLOOR rung with one `errors[]` entry — the shape
  // the other four backends' value-object constructor throw answers — rather
  // than the wire-validation 422 a request-body field earns.  A named rule
  // carries its identity-key code (looked up by the rule text the VO's
  // own changeset reports).  Emitted only when some op body assigns such a
  // field, so every other aggregate's changeset module is byte-identical.
  const bodyVoFields = aggregateBodyValueObjectFields(agg, ctx.valueObjects);
  const bodyVoCodes = [
    ...new Map(
      bodyVoFields.flatMap(({ vo }) =>
        vo.invariants.flatMap((inv) =>
          inv.message ? [[namedRuleText(inv.message), inv.message.key] as const] : [],
        ),
      ),
    ),
  ];
  const bodyVoHelper =
    bodyVoFields.length > 0
      ? `

  @doc "Re-validate the value objects an operation BODY assigned (M-T5.1) — \`force_change\` bypasses every validator, so without this a body-built value object was persisted unchecked."
  def validate_body_value_objects(changeset) do
    changeset
${bodyVoFields
  .map(
    ({ field, vo }) =>
      `    |> __validate_body_vo(:${field}, &${appModule}.${ctxModule}.${upperFirst(vo.name)}.new/1)`,
  )
  .join("\n")}
  end

  # A value object the body built, refused by its own constructor: ONE error on
  # the aggregate field, tagged so ProblemDetails answers the domain floor.
  defp __validate_body_vo(changeset, field, new_fun) do
    validate_change(changeset, field, fn ^field, value ->
      case is_map(value) and new_fun.(value) do
        {:error, %Ecto.Changeset{errors: [{_inner, {msg, opts}} | _]}} ->
          [{field, {msg, __body_vo_opts(msg, opts)}}]

        {:error, _} ->
          [{field, {"is invalid", [${RT.bodyValueObject}: true]}}]

        _ ->
          []
      end
    end)
  end
${
  bodyVoCodes.length > 0
    ? `
  @${RT.bodyVoCodes} %{${bodyVoCodes.map(([text, code]) => `${elixirString(text)} => ${JSON.stringify(code)}`).join(", ")}}

  defp __body_vo_opts(msg, opts) do
    opts = Keyword.put(opts, :${RT.bodyValueObject}, true)

    case Map.get(@${RT.bodyVoCodes}, msg) do
      nil -> opts
      code -> Keyword.put(opts, :${RT.msgCode}, code)
    end
  end`
    : `
  defp __body_vo_opts(_msg, opts), do: Keyword.put(opts, :${RT.bodyValueObject}, true)`
}`
      : "";

  // `unique (...)` domain invariants (D-UNIQUE-DOMAIN) — one
  // `unique_constraint/3` per key, tied to the SAME deterministic index name
  // the migration emits (`<table>_<cols>_uq`, `uniqueIndexName` in
  // migrations-builder; recomputed locally so the generator layer never imports
  // upward from `system/`).  This turns the DB unique-violation (which would
  // otherwise raise `Ecto.ConstraintError` → 500) into a `{:error, changeset}`
  // carrying a `constraint: :unique` error, which `ProblemDetails` then renders
  // as 409 Conflict (cross-backend parity with the Hono 23505 → 409 mapping).
  // The error attaches to the first column of a composite key (Ecto ties a
  // multi-column `unique_constraint` to the index by `name:`, not by field).
  // The table the row actually lives in: a TPH concrete writes the SHARED base
  // table, so its unique index (inherited from the base) and its FKs are named
  // for that table, not for the concrete.
  const uniqueTable = aggregateTableName(agg, ctx.aggregates);
  // A key the TPH concrete declares ITSELF is a separate, `kind`-partial index
  // with a discriminator-scoped name; `uniqueKeyIndex` names both shapes.
  const uniqueLines = (agg.uniqueKeys ?? []).map((uk) => {
    const { name, columns: cols } = uniqueKeyIndex(agg, uk, ctx.aggregates);
    return `    |> unique_constraint(:${cols[0]}, name: ${JSON.stringify(name)})`;
  });
  const uniqueBlock = uniqueLines.length > 0 ? `\n${uniqueLines.join("\n")}` : "";

  // Cross-aggregate `X id` references (F16) — one `foreign_key_constraint/2` per
  // reference column, tied to the FK the migration emits.  Without it a write
  // naming a WELL-FORMED uuid for a row that does not exist raises
  // `Ecto.ConstraintError` out of `Repo.insert` and leaks as a 500; with it Ecto
  // returns `{:error, changeset}` and the controller's existing changeset arm
  // renders the declared 422, carrying `{"pointer":"/<field>"}` — the same
  // status the other four backends answer, with a field pointer this backend
  // gets for free.  Exactly the shape `unique_constraint` above uses for 23505.
  //
  // The name is Postgres's own: `migrations-builder` emits the FK as an UNNAMED
  // table constraint, which Postgres names `<table>_<column>_fkey` — which is
  // also Ecto's default, so this is belt-and-braces rather than a correction.
  // Spelled out anyway, for the same reason the unique names are: an implicit
  // name that stops matching fails by RAISING, i.e. by turning the 422 back into
  // the 500 this closes.
  const fkLines = outboundReferenceFields(
    agg.fields,
    new Set(ctx.aggregates.map((a) => a.name)),
  ).map((f) => {
    const col = snake(f.name);
    return `    |> foreign_key_constraint(:${col}, name: ${JSON.stringify(`${uniqueTable}_${col}_fkey`)})`;
  });
  const fkBlock = fkLines.length > 0 ? `\n${fkLines.join("\n")}` : "";

  // Cross-field aggregate invariants (`handle != email`) — no single-field
  // native chain fits, so they run through a custom `validate_invariants/1`
  // (changeset-invariant-emit).  Piped onto BOTH the create (`base_changeset`)
  // and PATCH (`update_changeset`) seams so the rule holds on every write path,
  // matching the other backends' domain-floor `AssertInvariants()`.  Empty when
  // the aggregate has none → byte-identical.
  const hasResidualInvariants = aggregateHasResidualInvariants(agg);
  const invBlock = hasResidualInvariants ? "\n    |> validate_invariants()" : "";
  const invariantFn = renderInvariantValidatorFn(agg, `${appModule}.${ctxModule}`);
  // A merge-patch update judges a rule at the wire only when the patch carried
  // every member it reads; otherwise its error moves to the domain floor.
  const patchInvFn =
    hasResidualInvariants && aggregateHasMergePatchUpdate(agg) ? renderPatchInvariantFn(agg) : "";
  const invariantFnBlock = `${invariantFn ? `\n\n${invariantFn}` : ""}${patchInvFn ? `\n\n${patchInvFn}` : ""}`;

  // Dedicated `update_changeset/2` — the generic PATCH seam (repository `update`
  // routes here when `aggregateNeedsUpdateChangeset` is true).  It differs from
  // `base_changeset` (the create seam) in three ways, so the aggregate stays a
  // real consistency boundary on update, not just create:
  //   1. casts only the UPDATE-EDITABLE columns (`token`/`internal`/`immutable`
  //      dropped — a client can't rewrite an immutable field or a token on PATCH);
  //   2. does NOT cast contained parts (the `castEmbedBlock` — `cast_assoc`/
  //      `cast_embed` — is omitted), so `PATCH {"parts": []}` can't bulk-delete /
  //      replace containment, bypassing the part's own `add<Part>` precondition;
  //   3. adds `optimistic_lock(:version)` for a `versioned` aggregate (a stale
  //      write raises `Ecto.StaleEntryError`, rescued to 409 at `Repo.update`).
  // Gated on `aggregateNeedsUpdateChangeset` so an aggregate that needs none of
  // these keeps reusing `base_changeset` for update — byte-identical (strict
  // additivity).  Value-object fields/collections stay editable (they carry no
  // identity or precondition), so `voBlock` / `castAssocBlock` are retained.
  const versioned = savesLockVersion(agg);
  const emitUpdateChangeset = aggregateNeedsUpdateChangeset(agg, ctx, sys);
  const updateFields = updateScalarFields(agg, ctx);
  const updateFieldsDiffer = updateFields.length !== allFields.length;
  const updateColsList = updateFieldsDiffer ? "@update_fields" : "@all_fields";
  const updateReqList = updateFieldsDiffer ? "@update_required" : "@required_fields";
  const updateAttrDecls = updateFieldsDiffer
    ? `\n  @update_fields [${updateFields.map((f) => `:${snake(f.name)}`).join(", ")}]\n  @update_required [${updateFields
        .filter((f) => isRequiredUpdateInput(f))
        .map((f) => `:${snake(f.name)}`)
        .join(", ")}]`
    : "";
  // The update seam's string / decimal-ingress lists: the create lists when the
  // update-editable subset names the same columns, their own lists otherwise.
  const updateStrings = updateFields.filter(isStringField);
  const updateReqStrings = updateFields.filter((f) => isRequiredUpdateInput(f) && isStringField(f));
  const ownUpdateStrings =
    atoms(updateStrings) !== atoms(stringFields) ||
    atoms(updateReqStrings) !== atoms(requiredStrings);
  const updateStringList = ownUpdateStrings ? "@update_string_fields" : "@string_fields";
  const updateReqStringList = ownUpdateStrings ? "@update_required_strings" : "@required_strings";
  const updateStringDecls =
    emitUpdateChangeset && hasStrings && ownUpdateStrings
      ? `\n  @update_string_fields [${atoms(updateStrings)}]\n  @update_required_strings [${atoms(updateReqStrings)}]`
      : "";
  const updateDecimalPaths = decimalIngressPaths(updateFields, vosForIngress);
  const ownUpdateIngress =
    renderDecimalIngressList(updateDecimalPaths) !== renderDecimalIngressList(createDecimalPaths);
  const updateIngressLine =
    updateDecimalPaths.length > 0
      ? `\n    |> ${RT.decimalIngress}(attrs, ${ownUpdateIngress ? "@update_decimal_ingress" : "@decimal_ingress"})`
      : "";
  const ingressDecls = [
    createDecimalPaths.length > 0
      ? `\n  @decimal_ingress ${renderDecimalIngressList(createDecimalPaths)}`
      : "",
    emitUpdateChangeset && ownUpdateIngress && updateDecimalPaths.length > 0
      ? `\n  @update_decimal_ingress ${renderDecimalIngressList(updateDecimalPaths)}`
      : "",
  ].join("");
  const ingressHelper = createDecimalPaths.length > 0 ? renderDecimalIngressHelpers() : "";
  const optimisticLine = versioned ? `\n    |> optimistic_lock(:${ROW_VERSION_COLUMN})` : "";
  const updateVcPrep = valueCollections.length > 0 ? "attrs = prepare_vc_attrs(attrs)\n\n    " : "";
  // RS-26 presence check.  `validate_required/2` alone CANNOT enforce a required
  // field on update: it resolves through `get_field/2`, which falls back to the
  // loaded row, so an omitted KEY is indistinguishable from one carrying the
  // stored value.  A command-shaped update is full-replacement, so an absent key
  // IS a missing field (the merge-patch `update`, RS-47, skips this check) — and the other four backends reject it at their
  // deserialization boundary, before any row exists to fall back to.  Presence
  // is therefore checked against the raw attrs, ahead of `cast`.
  //
  // Emitted only where there is a required field to check, so an aggregate whose
  // updatable fields are all optional stays byte-identical.
  const updateRequiredNames = updateFields.filter((f) => isRequiredUpdateInput(f));
  // A merge-patch update (RS-47) is the opposite contract: an absent key keeps
  // the stored value — exactly what `cast/3` does — so neither the presence
  // check nor its optional twin below applies.
  const mergePatch = aggregateHasMergePatchUpdate(agg);
  const emitPresenceCheck = emitUpdateChangeset && !mergePatch && updateRequiredNames.length > 0;
  const presenceLine = emitPresenceCheck ? `\n    |> __require_keys(attrs, ${updateReqList})` : "";
  // RS-26's OPTIONAL twin.  The update contract is FULL REPLACEMENT, but
  // `cast/3` ignores a key the attrs do not carry — so an OMITTED optional field
  // kept whatever the loaded row held, while the other four backends rebuild the
  // aggregate from the request DTO and therefore null it.  Measured on
  // `corpus/optional-valueobject`: a PUT that drops `office` read back with the
  // previous `Addr` still in place (`expected {"city":"Shelbyville", …} to be
  // null`).  Clearing is explicit here, against the raw attrs, for exactly the
  // NULLABLE update-editable fields — a field that is merely omittable-with-a-
  // default is not nullable and is deliberately excluded.
  //
  // Emitted only where there is an optional field to clear, so an aggregate whose
  // updatable fields are all required stays byte-identical.
  const updateOptionalNames = updateFields.filter((f) => f.optional || f.type.kind === "optional");
  const emitClearAbsent = emitUpdateChangeset && !mergePatch && updateOptionalNames.length > 0;
  const clearAbsentDecl = emitClearAbsent
    ? `\n  @update_optional [${updateOptionalNames.map((f) => `:${snake(f.name)}`).join(", ")}]`
    : "";
  const clearAbsentLine = emitClearAbsent ? `\n    |> __clear_absent(attrs, @update_optional)` : "";
  const clearAbsentHelper = emitClearAbsent
    ? `

  # The optional twin of the presence check above.  A full-replacement PUT that
  # OMITS an optional field is asking for it to be cleared, but \`cast/3\` skips a
  # key the attrs do not carry, so the stored value survived.  Null it explicitly
  # — against the raw attrs, for the nullable update-editable fields only.  A key
  # that IS present and null already reaches \`cast\`, so neither path double-writes.
  defp __clear_absent(changeset, attrs, fields) do
    Enum.reduce(fields, changeset, fn field, cs ->
      if Map.has_key?(attrs, Atom.to_string(field)) or Map.has_key?(attrs, field),
        do: cs,
        else: put_change(cs, field, nil)
    end)
  end`
    : "";

  const presenceHelper = emitPresenceCheck
    ? `

  # A full-replacement PUT carries every required field, so an ABSENT KEY is a
  # missing field even when the loaded row still holds a value.
  # \`validate_required/2\` cannot see that — it reads through \`get_field/2\`, which
  # falls back to the struct's data — so presence is checked here, against the raw
  # attrs, before \`cast\` can hide it behind the stored value.  The error shape is
  # \`validate_required/2\`'s own, so ProblemDetails still renders 422 with
  # \`{"pointer":"/<field>"}\`.  A key that IS present but null falls through to
  # \`validate_required/2\` instead, so neither case is reported twice.
  defp __require_keys(changeset, attrs, fields) do
    Enum.reduce(fields, changeset, fn field, cs ->
      if Map.has_key?(attrs, Atom.to_string(field)) or Map.has_key?(attrs, field),
        do: cs,
        else: add_error(cs, field, "can't be blank", validation: :required)
    end)
  end`
    : "";
  const updateChangesetBlock = emitUpdateChangeset
    ? `\n\n  @doc "Update changeset — the generic PATCH seam.  Casts only the update-editable wire fields and does NOT touch contained parts (their mutation goes through the aggregate's own operations)${versioned ? "; guards the write with optimistic_lock(:${ROW_VERSION_COLUMN})" : ""}."
  def update_changeset(struct, attrs) do
    attrs = __normalize_keys(attrs)
    ${voKeyNormalizeLine}${updateVcPrep}struct
    |> ${castLines(updateColsList, updateStringList)}${updateIngressLine}${presenceLine}${clearAbsentLine}
    |> ${requireLines(updateReqList, updateReqStringList)}${validatorBlock}${castAssocBlock}${voBlock}${uniqueBlock}${fkBlock}${patchInvFn ? "\n    |> validate_patch_invariants(attrs)" : invBlock}${optimisticLine}
  end`
    : "";

  // Per-action changeset helpers — create + destroy.  Named OPERATIONS no
  // longer get a `change_<op>` helper: their `<op>_<agg>` context fn renders the
  // body and `put_change`s the assigned columns directly (context-emit).  The
  // old operation helper `cast`d the op's *params*, which raises `unknown field`
  // at runtime whenever a param isn't a column (e.g. `reprice(qty, price)`).
  // Reference-collection params are `many_to_many` relationships, not castable
  // columns — exclude them from the per-action helper's `cast`/`validate_required`
  // (the runtime create/update path wires them via `put_assoc`).
  const refColl = refCollFieldNames(agg);
  const actionHelpers = [
    ...(agg.creates ?? []).map((op) =>
      renderActionHelper(aggModule, op, "create", vcFieldNames, refColl),
    ),
    ...(agg.destroys ?? []).map((op) =>
      renderActionHelper(aggModule, op, "destroy", vcFieldNames, refColl),
    ),
  ]
    .filter(Boolean)
    .join("\n\n");

  // Wire bodies arrive camelCase (the cross-backend contract); Ecto casts the
  // SNAKE-cased column atoms verbatim, so the top-level keys are snaked before any
  // cast (§15).  Nested `cast_assoc`/`cast_embed` children snake their own keys in
  // their own changesets (`key-normalize.ts`).
  //
  // A single VALUE OBJECT is the one shape neither pass reaches — see
  // `voKeyFields` above.
  // A narrowed declared `create(…)`: its parameters are the create input, so
  // the create seams (repository insert, the context's validate-first clause,
  // the pure domain core) take ONLY those keys before `base_changeset` casts —
  // every other field, a `when`-gated `status` included, takes its declared
  // default.  `base_changeset` itself still casts `@all_fields`, because the
  // form seed and (absent a dedicated one) the update path share it.
  const createTakeBlock = createTakeAttrsFn(agg);
  const keyNormalizeHelper = `${createTakeBlock}\n\n${NORMALIZE_KEYS_DEFP}${
    voKeyFields.length > 0 ? `\n\n${NORMALIZE_VO_KEYS_DEFP}` : ""
  }`;

  return `# Auto-generated.
defmodule ${changesetMod} do
  @moduledoc false
  import Ecto.Changeset
  alias ${aggModule}

  @all_fields [${allCols}]
  @required_fields [${requiredCols}]${stringDecls}${updateAttrDecls}${updateStringDecls}${clearAbsentDecl}${ingressDecls}

  @doc "Default cast/3 helper applied by every per-action changeset below."
  def base_changeset(struct \\\\ %${aggPascal}{}, attrs) do
    attrs = __normalize_keys(attrs)
    ${voKeyNormalizeLine}${valueCollections.length > 0 ? "attrs = prepare_vc_attrs(attrs)\n\n    " : ""}struct
    |> ${castLines("@all_fields", "@string_fields")}${createIngressLine}${defaultBlock}
    |> ${requireLines("@required_fields", "@required_strings")}${validatorBlock}${castEmbedBlock}${castAssocBlock}${voBlock}${uniqueBlock}${fkBlock}${invBlock}
  end${updateChangesetBlock}${invariantFnBlock}${opAssertFn ? `\n\n${opAssertFn}` : ""}${fieldInvariantFn}${keyNormalizeHelper}${presenceHelper}${hasStrings ? renderRequirePresentHelper() : ""}${ingressHelper}${clearAbsentHelper}${defaultHelper}${moneyRangeHelper}${int32RangeHelper}${idHelper}${voShapeHelper}${voHelper}${bodyVoHelper}${normalizeHelper}${ordinalHelper}

${actionHelpers}
end
`;
}

/** The public `take_create_attrs/1` the create seams call on a narrowed
 *  aggregate; empty otherwise.  Matches both key spellings: wire bodies
 *  arrive string-keyed (snaked by `__normalize_keys`), in-process callers may
 *  pass atom keys. */
function createTakeAttrsFn(agg: AggregateIR): string {
  if (declaredCreateParamNames(agg) === undefined) return "";
  const cols = createInputFields(agg).map((f) => `:${snake(f.name)}`);
  return `

  @create_fields [${cols.join(", ")}]

  @doc "The declared \`create(…)\`'s parameters are the create input: keep only those keys, so every other field takes its declared default."
  def take_create_attrs(attrs) when is_map(attrs) do
    attrs
    |> __normalize_keys()
    |> Map.take(@create_fields ++ Enum.map(@create_fields, &Atom.to_string/1))
  end`;
}

function renderActionHelper(
  aggModule: string,
  op: OperationIR,
  kind: "create" | "operation" | "destroy",
  /** Value-object collection field names — excluded from a cast allow-list
   *  (they are `has_many` associations cast via `cast_assoc`, not columns). */
  vcFieldNames: ReadonlySet<string> = new Set(),
  /** Reference-collection field names (snake-cased) — excluded too; they are
   *  `many_to_many` relationships wired via `put_assoc`, not castable columns. */
  refColl: ReadonlySet<string> = new Set(),
): string {
  const aggPascal = aggModule.split(".").pop()!;
  const opName = snake(op.name);
  const castParams = op.params.filter(
    (p) => !vcFieldNames.has(p.name) && !refColl.has(snake(p.name)),
  );
  const paramCols = castParams.map((p) => `:${snake(p.name)}`).join(", ");
  const allowList = paramCols ? `[${paramCols}]` : "[]";

  if (kind === "create") {
    // The cast allow-list is every param; the REQUIRED list is only the params
    // the caller must actually supply (`isRequiredCreateInput`) — an optional
    // param or one carrying a `= default` is omittable, so requiring it here
    // would reject a create the wire contract accepts.
    const requiredCols = castParams
      .filter((p) => isRequiredCreateInput(p))
      .map((p) => `:${snake(p.name)}`)
      .join(", ");
    return `  @doc "Changeset for the create action \`${op.name}\`."
  def change_${opName}(attrs) do
    %${aggPascal}{}
    |> cast(attrs, ${allowList})
    |> validate_required(${requiredCols ? `[${requiredCols}]` : "[]"})
  end`;
  }
  if (kind === "destroy") {
    // Destroy doesn't cast attrs — the caller supplies the record and
    // the changeset only marks the action.  Repository handles the
    // actual Repo.delete/2.
    return `  @doc "Changeset for the destroy action \`${op.name}\` — pass-through (Repo.delete handles the actual removal)."
  def change_${opName}(struct) do
    Ecto.Changeset.change(struct)
  end`;
  }
  // operation (mutate)
  return `  @doc "Changeset for the operation \`${op.name}\`."
  def change_${opName}(struct, attrs) do
    struct
    |> cast(attrs, ${allowList})
    |> validate_required(${allowList})
  end`;
}

/** The Elixir spelling of a shared server-init seed kind. */
function elixirServerInitSeed(seed: ServerInitSeed, type: TypeIR): string {
  switch (seed) {
    case "now":
      return normalizeDatetime("DateTime.utc_now()");
    case "zero":
      // A `decimal` column holds a `Decimal`, which the serializer reads as one.
      return type.kind === "primitive" && type.name === "decimal" ? "Decimal.new(0)" : "0";
    case "false":
      return "false";
    case "empty-string":
      return '""';
    case "empty-collection":
      return "[]";
  }
}

/** The `[constraint name, params.type]` pairs of the unique indexes and
 *  reference FKs the changesets above name — what a LiveView reads the
 *  aggregate a persistence refusal concerns off (an Ecto constraint error
 *  carries only the constraint's name).  A name two aggregates share (a TPH
 *  base's inherited key) names neither, so it is left out. */
export function constraintTypeEntries(
  contexts: readonly BoundedContextIR[],
): (readonly [string, string])[] {
  const byName = new Map<string, string | null>();
  const add = (name: string, type: string): void => {
    const seen = byName.get(name);
    byName.set(name, seen === undefined || seen === type ? type : null);
  };
  for (const ctx of contexts) {
    const names = new Set(ctx.aggregates.map((a) => a.name));
    for (const agg of ctx.aggregates) {
      if (agg.isAbstract) continue;
      const type = aggregateTypeKey(ctx.name, agg.name);
      for (const uk of agg.uniqueKeys ?? [])
        add(uniqueKeyIndex(agg, uk, ctx.aggregates).name, type);
      const table = aggregateTableName(agg, ctx.aggregates);
      for (const f of outboundReferenceFields(agg.fields, names)) {
        add(`${table}_${snake(f.name)}_fkey`, type);
      }
    }
  }
  return [...byName]
    .filter((e): e is [string, string] => e[1] !== null)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
