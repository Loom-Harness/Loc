import type {
  AggregateIR,
  BoundedContextIR,
  EnumIR,
  FieldIR,
  SystemIR,
  ValueObjectIR,
} from "../../../ir/types/loom-ir.js";
import { singleFieldConstraints } from "../../../ir/util/invariant-classify.js";
import { enumPool, valueObjectPool } from "../../../ir/util/reachable-types.js";
import { type ValueCollectionIR, valueCollectionsFor } from "../../../ir/util/value-collections.js";
import { snake, upperFirst } from "../../../util/naming.js";
import { contextFile } from "../layout.js";
import { renderInvariantValidatorFn } from "./changeset-invariant-emit.js";
import { taggedConstraintLines } from "./changeset-validators.js";
import { exEctoIdType, exEctoScalarType } from "./codec-spelling-ex.js";
import { isVanillaDocAgg } from "./document-emit.js";
import { NORMALIZE_KEYS_DEFP } from "./key-normalize.js";
import {
  renderValueColumnsFn,
  usesRelationalContainments,
  valueObjectColumns,
} from "./schema-emit.js";

// ---------------------------------------------------------------------------
// Vanilla (Ecto) value-object COLLECTION child schema (`charges: Money[]`).
//
// The single-VO field (`total: Money`) stays a plain `:map` (JSONB) column;
// a value-object ARRAY instead persists as an id-less relational CHILD TABLE
// — `<owner>_<field>` — modelled as a child Ecto schema the parent
// `has_many`s + `cast_assoc`s.  This module emits that child schema:
//
//   * the shared composite primary key `(<owner>_id, ordinal)` — the
//     `belongs_to :<owner>` FK and `field :ordinal`, both `primary_key: true`
//     (the table any backend on the database creates; `ordinal` preserves
//     declared order);
//   * the value object's flattened fields;
//   * `@derive {Jason.Encoder, only: [<vo fields>]}` — the synthetic id /
//     parent FK / ordinal are stripped, so the wire array stays
//     `[{amount,currency},…]`, byte-identical with every backend;
//   * a `changeset/2` that casts the VO fields + ordinal and runs the value
//     object's invariant validators (a negative `Money` is rejected).
// ---------------------------------------------------------------------------

/** Fully-qualified module name for a value-collection child schema. */
export function valueCollectionModule(
  appModule: string,
  ctx: BoundedContextIR,
  vc: ValueCollectionIR,
): string {
  return `${appModule}.${upperFirst(ctx.name)}.${childSuffix(vc)}`;
}

/** Pascal-cased module suffix — `invoice_line_items` → `InvoiceLineItems`. */
function childSuffix(vc: ValueCollectionIR): string {
  return vc.childTable.split("_").map(upperFirst).join("");
}

/** Descriptors for an owner's (aggregate root's or entity part's)
 *  value-collection fields paired with the resolved VO declaration. */
export function valueCollectionsWithVo(
  owner: { name: string; fields: readonly FieldIR[] },
  ctx: BoundedContextIR,
): { vc: ValueCollectionIR; vo: ValueObjectIR }[] {
  const vosByName = new Map(ctx.valueObjects.map((v) => [v.name, v]));
  return valueCollectionsFor(owner).flatMap((vc) => {
    const vo = vosByName.get(vc.voName);
    return vo ? [{ vc, vo }] : [];
  });
}

/** The (snake-cased) value-collection fields of an aggregate that persist as a
 *  `has_many` child table — exactly the set `valueCollectionsWithVo` gives a
 *  schema module, so an operation's persist tail and the schema agree on which
 *  fields are associations (M-T6.94). */
export function valueRowFieldsOf(agg: AggregateIR, ctx: BoundedContextIR): Set<string> {
  return new Set(valueCollectionsWithVo(agg, ctx).map(({ vc }) => snake(vc.fieldName)));
}

/** Emit one child schema module file per value-collection field on every
 *  aggregate in the context — the root's, and each relational entity part's
 *  (the part's child table FKs the part's own row). */
export function emitVanillaValueCollectionSchemas(
  appModule: string,
  ctx: BoundedContextIR,
  out: Map<string, string>,
  sys?: SystemIR,
): void {
  const appSnake = appModule.replace(/([A-Z])/g, (_, c, i) => (i ? "_" : "") + c.toLowerCase());
  const ctxSnake = snake(ctx.name);
  const enumsByName = new Map(enumPool(ctx).map((e) => [e.name, e]));
  for (const agg of ctx.aggregates) {
    // Event-sourced aggregates have NO state table — the migration emits no
    // `<owner>_<field>` child table for them, and the aggregate module is a
    // plain in-memory struct (not an Ecto schema).  A value-collection child
    // schema's `belongs_to :<owner>, <Struct>` would therefore reference a
    // non-Ecto module (a `mix compile` "invalid association" error) over a
    // table that doesn't exist.  On ES the VO collection lives INLINE in the
    // folded struct as a list of maps (the applier's `charges += Money{…}`
    // appends one), which the ES controller's `serialize_<vo>/1` projects — no
    // child schema needed.
    if (agg.persistedAs === "eventLog") continue;
    // A document aggregate keeps its value-object arrays inside the jsonb
    // `data` embed (`{:array, :map}`); the migration creates no child table
    // for it, so there is no table for a child schema to map.
    if (isVanillaDocAgg(agg, ctx, sys)) continue;
    for (const { vc, vo } of valueCollectionsWithVo(agg, ctx)) {
      out.set(
        contextFile(appSnake, ctxSnake, `${vc.childTable}.ex`),
        renderChildSchema(appModule, ctx, agg, vc, vo, enumsByName),
      );
    }
    // A part folded into the root's jsonb column (`shape: embedded`) keeps its
    // lists inline; only a part with its own table owns a child table.
    if (!usesRelationalContainments(agg, ctx, sys)) continue;
    for (const part of agg.parts) {
      for (const { vc, vo } of valueCollectionsWithVo(part, ctx)) {
        out.set(
          contextFile(appSnake, ctxSnake, `${vc.childTable}.ex`),
          renderChildSchema(appModule, ctx, part, vc, vo, enumsByName),
        );
      }
    }
  }
}

function ectoFieldType(
  t: import("../../../ir/types/loom-ir.js").TypeIR,
  enumsByName: Map<string, EnumIR>,
): string {
  switch (t.kind) {
    case "primitive":
      return exEctoScalarType(t.name);
    case "id":
      return exEctoIdType();
    case "enum": {
      const en = enumsByName.get(t.name);
      if (!en) return ":string";
      // Declared-case unquoted atoms (`:Passed`) — see schema-emit's mapTypeToEcto.
      return `Ecto.Enum, values: [${en.values.map((v) => `:${v}`).join(", ")}]`;
    }
    case "optional":
      return ectoFieldType(t.inner, enumsByName);
    default:
      return ":string";
  }
}

function renderChildSchema(
  appModule: string,
  ctx: BoundedContextIR,
  agg: { name: string },
  vc: ValueCollectionIR,
  vo: ValueObjectIR,
  enumsByName: Map<string, EnumIR>,
): string {
  const ctxModule = upperFirst(ctx.name);
  const moduleName = `${appModule}.${ctxModule}.${childSuffix(vc)}`;
  const ownerModule = `${appModule}.${ctxModule}.${upperFirst(agg.name)}`;
  const ownerRel = snake(agg.name);

  // A value object nested in the element is its leaf columns (`geo_lat`,
  // `geo_lng` — the child table's flattened columns) plus a virtual field.
  const voPools = {
    vos: new Map(valueObjectPool(ctx).map((v) => [v.name, v])),
    enums: enumsByName,
  };
  const nestedVos = vo.fields.flatMap((f) => {
    const cols = valueObjectColumns(f, voPools, enumsByName);
    return cols ? [{ name: f.name, cols }] : [];
  });
  const nestedByName = new Map(nestedVos.map((n) => [n.name, n.cols]));
  const voFieldLines = vo.fields.flatMap((f) => {
    const nested = nestedByName.get(f.name);
    if (nested) return [...nested.lines];
    return [`    field :${snake(f.name)}, ${ectoFieldType(f.type, enumsByName)}`];
  });
  const valueColumnsFn = renderValueColumnsFn(nestedVos.map((n) => n.cols.spec));
  const voCols = vo.fields.map((f) => `:${snake(f.name)}`);
  // Wire: ONLY the value object's own fields (id / FK / ordinal stripped).
  const wireAtoms = voCols.join(", ");
  // Cast list: the VO fields + the ordinal (set by the parent's cast_assoc
  // ordering helper); the parent FK is set by Ecto via the association.
  const castCols = [...voCols, ":ordinal"].join(", ");
  const requiredCols = vo.fields
    .filter((f) => !f.optional)
    .map((f) => `:${snake(f.name)}`)
    .join(", ");

  // Value-object invariant validators (a negative `Money` is rejected at the
  // real create/update path, not just in tests) — the same single-field
  // classifier Zod / FluentValidation / the aggregate changeset consume.
  const _voFieldNames = new Set(vo.fields.map((f) => snake(f.name)));
  const tagging = taggedConstraintLines(vo);
  const validatorLines = tagging.lines;
  const validatorBlock = validatorLines.length > 0 ? `\n${validatorLines.join("\n")}` : "";
  const requiredBlock = requiredCols ? `\n    |> validate_required([${requiredCols}])` : "";
  // Every rule the native lines above cannot carry — a cross-field or guarded
  // invariant (`upper > number when op == Scale`) — goes through the same
  // `validate_invariants/1` seam an aggregate or a part uses.  This changeset is
  // what the owner's `cast_assoc` runs on each element, so it is where a value
  // collection's element rules are enforced, or nowhere: node/.NET/java/python
  // assert them in the value object's constructor and answer 422.
  const nativelyCarried = (inv: ValueObjectIR["invariants"][number]): boolean =>
    (singleFieldConstraints(inv) ?? []).some((c) => _voFieldNames.has(snake(c.field)));
  const invariantFn = renderInvariantValidatorFn(
    {
      invariants: (vo.invariants ?? []).filter((inv) => !nativelyCarried(inv)),
      fields: vo.fields,
      derived: [],
    },
    `${appModule}.${ctxModule}`,
  );
  const invariantBlock = invariantFn ? "\n    |> validate_invariants()" : "";

  return `# Auto-generated.
defmodule ${moduleName} do
  @moduledoc false
  use Ecto.Schema
  import Ecto.Changeset

  @primary_key false
  @foreign_key_type :binary_id
  @derive {Jason.Encoder, only: [${wireAtoms}]}
  schema "${vc.childTable}" do
${voFieldLines.join("\n")}
    field :ordinal, :integer, primary_key: true
    belongs_to :${ownerRel}, ${ownerModule}, foreign_key: :${vc.parentFk}, type: :binary_id, primary_key: true
  end
${valueColumnsFn}
  @doc false
  def changeset(struct, attrs) do
    attrs = __normalize_keys(attrs)

    struct
    |> cast(attrs, [${castCols}])${requiredBlock}${validatorBlock}${invariantBlock}
  end
${invariantFn ? `\n${invariantFn}\n` : ""}
${NORMALIZE_KEYS_DEFP}${tagging.defs ? `\n\n${tagging.defs.trimEnd()}` : ""}
end
`;
}
