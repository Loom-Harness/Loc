import { streamTenancyFor } from "../../../ir/enrich/stream-tenancy.js";
import {
  clientSortTieBreak,
  domainFindShape,
  eventLogTable,
  foldedEventNames,
  singleReadOrder,
} from "../../../ir/plan/index.js";
import { rowScopeWriteGuard } from "../../../ir/plan/row-scope.js";
import { codePointSortFields } from "../../../ir/plan/sort-order.js";
import type { AggPool } from "../../../ir/util/inheritance.js";
import {
  recordDurableLines,
  rowDispatchLines,
  rowOriginDeclLines,
  streamCaptureLines,
  streamOriginFrameLines,
  streamScopePredicate,
  streamScopeWhere,
} from "./event-store.js";
// ---------------------------------------------------------------------------
// dapper — minimal-real persistence emitters for the .NET backend
// (D-REALIZATION-AXES).  An ALTERNATE persistence implementation
// selected by `persistence: dapper`: the generated Domain layer (entities, ids,
// value objects, enums, events, commands/handlers/controllers) is
// persistence-agnostic and reused as-is; Dapper only replaces the Infrastructure
// (per-aggregate repository + Npgsql connection), the Program.cs persistence
// wiring, and the project deps.  The SCHEMA is not this file's: it is the
// shared phase-⑨ migration chain, applied at boot (`dapper-migrations.ts`).
//
// SCOPE (v1, validator-gated in `ir/validate/validate.ts`): relational shape,
// flat aggregates whose fields are scalar / enum / value-object / single id-ref.
// Everything else (document/embedded shape, associations, nested parts,
// inheritance, event-sourcing, audit/provenance/managed fields) is rejected at
// validate time, so this emitter only ever sees the supported subset.
//
// Hydration seam: the entity exposes `<Agg>._Create(new <Agg>.State { … })`, so a
// queried row maps cleanly into the domain object without EF.  Value objects are
// stored as a single `jsonb` column (System.Text.Json round-trip); enums as
// `text` (`.ToString()` / `Enum.Parse`).
// ---------------------------------------------------------------------------

import {
  existsScopePredicates,
  type ReadOrderTerm,
  readOrderFor,
  withExistsScopes,
} from "../../../ir/enrich/read-scope.js";
import { aggregateTableName, partTableName } from "../../../ir/enrich/storage-names.js";
import { rowVersionGuarded } from "../../../ir/enrich/version-check.js";
import { admittedReferences } from "../../../ir/plan/ref-scope.js";
import {
  absenceProbe,
  type ValueObjectScope,
  voLeaves,
} from "../../../ir/plan/value-object-columns.js";
import { pagedReturn } from "../../../ir/stdlib/generics.js";
import type {
  AggregateIR,
  ContainmentIR,
  EnrichedAggregateIR,
  EntityPartIR,
  ExprIR,
  FieldIR,
  ParamIR,
  PrimitiveName,
  RepositoryIR,
  RetrievalIR,
  TypeIR,
} from "../../../ir/types/loom-ir.js";
import { findUsesCurrentUser } from "../../../ir/types/loom-ir.js";
import { aggHasAuditedTarget } from "../../../ir/util/audit-capability.js";
import { canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { idColumnVsOperatingTenant } from "../../../ir/util/current-tenant.js";
import {
  type PrincipalOperand,
  type PrincipalTerm,
  principalTerm,
} from "../../../ir/util/principal-term.js";
import { findValueObjectInScope } from "../../../ir/util/reachable-types.js";
import { isRefCollectionType, refCollectionFieldName } from "../../../ir/util/ref-collection.js";
import { defaultSortOrder, sortableFields } from "../../../ir/util/sortable-fields.js";
import { stampEventsFor } from "../../../ir/util/stamped-fields.js";
import { eventsCarryRowTenant, guidFromStringSelfScope } from "../../../ir/util/tenant-stance.js";
import { walkExprDeep } from "../../../ir/util/walk.js";
import { lines } from "../../../util/code-builder.js";
import { rewrite } from "../../../util/emission-sink.js";
import { intrinsicFor, intrinsicKey } from "../../../util/intrinsics.js";
import { plural, snake, upperFirst } from "../../../util/naming.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_PASCAL } from "../../../util/row-version.js";
import { MAKE_INTERVAL_ARG, temporalInterval } from "../../_expr/pg-interval.js";
import { PG_INTRINSIC_SQL } from "../../_expr/pg-intrinsics.js";
import { renderPrincipalTest } from "../../_expr/principal-term.js";
import { refuseOutOfVocabulary } from "../../_expr/target.js";
import { DOMAIN_NAMES, DOTNET_RUNTIME } from "../../_symbols/plan.js";
import { isReservedIdent } from "../../sql-reserved.js";
import { collidingNamesOfAggregate, csTaskType, taskInScopeOfAggregate } from "../bcl-collision.js";
import { csIdSqlType, csJsonSqlType, csSqlType } from "../codec-spelling.js";
import { CS_NAME } from "../cs-symbols.js";
import { csFindMethodName } from "../find-method-name.js";
import { ROLE_ROOT } from "../layout.js";
import { csLocalNamer, csReadOwnParams } from "../local-names.js";
import {
  AMBIENT_CURRENT_USER,
  csValueTypeForId,
  renderCsExpr,
  renderCsType,
} from "../render-expr.js";
import {
  failureLines,
  type SavePreconditionHost,
  type SavePreconditionSql,
  savePreconditionSql,
  spellBinds,
  storedColumnName,
  tokenExpectedExpr,
} from "../save-precondition-sql.js";
import { csFindAbsentException } from "../wire-policy-cs.js";
import {
  buildDapperScope,
  csSqlInterpolated,
  csSqlLiteral,
  documentReadRestrictions,
  documentReadTerms,
} from "./dapper-scope.js";
import { DAPPER_BEGIN_TX, DAPPER_COMMIT_TX, dapperOpenConn } from "./dapper-session.js";
import { documentFindCapFilter } from "./document-cap-filter.js";
import { csClaimStampsFor } from "./entity.js";
import { dapperRefAdmissionLines } from "./ref-admission.js";
import {
  inMemoryFilter,
  inMemoryPagedFindLines,
  inMemoryRunMethodLines,
  renderRetrievalParamsWithCt,
} from "./repository.js";
import { csStateHolderOf } from "./state-holder.js";
import {
  deleteParamsCs,
  handleDeleteOverloadLines,
  handleSaveOverloadLines,
  saveParamsCs,
} from "./version-check-cs.js";

const N = DOMAIN_NAMES.csharp;

/** The locals a relational Dapper `find` method (list / single / paged)
 *  declares for itself — each yields to a same-named find param. */
const DAPPER_FIND_LOCALS = [
  "conn",
  "r",
  "rows",
  "offset",
  "sortColumn",
  "sortDir",
  "total",
  "totalPages",
  "items",
  "__roots",
  "__one",
];
/** The locals a Dapper `<Query>Async` retrieval method declares for itself. */
const DAPPER_RETRIEVAL_LOCALS = [
  "conn",
  "__caps",
  "sql",
  "parameters",
  "window",
  "take",
  "skip",
  "rows",
  "__roots",
];

// ---------------------------------------------------------------------------
// Reserved-word identifier quoting (M-T6.42).
//
// This adapter writes its own SQL, so every table / column name it emits is a
// BARE identifier — and a `.ddd` field named `order` / `group` / `limit` /
// `end` is a Postgres RESERVED word, which makes both the emitted DDL and every
// statement that names the column a syntax error:
//
//     CREATE TABLE tickets (order integer not null, …)
//     SELECT id, order, group FROM tickets WHERE id = @id
//
// The migrations path settled this question the other way long ago —
// `sql-pg.ts` quotes ALWAYS, "safe for reserved words (`order`, `user`,
// `end`)" — and this adapter's own statements must name the same columns.
//
// The WORD LIST is not ours: it lives once in `src/generator/sql-reserved.ts`,
// shared with the Java backend's Hibernate quoting (M-T6.43).  Only the
// ESCAPING is per-backend, and here it is per-CONTEXT, which is what made a
// partial fix worse than none (#2559 reverted one for exactly this reason):
//
//   - `new CommandDefinition("SELECT …")` — a REGULAR literal, needs `\"`.
//
// Every emission site is in that one context (the DDL, which used to be the
// lone verbatim-literal exception, is now the shared migration chain's), so
// `sqlIdent` emits the regular-literal form.
// ---------------------------------------------------------------------------

/** One identifier in SQL position (a table or column name), quoted when it is a
 *  Postgres reserved word.  The quotes are written for a C# REGULAR string
 *  literal (`\"order\"`) — see the header: that is the context ~47 of the 48
 *  emission sites are in, and the one exception translates centrally.
 *
 *  NOT for Dapper parameter names (`@order` is a parameter, not an identifier),
 *  nor for the C# row-DTO property names, nor for derived names an identifier
 *  only seeds (an index name) — all three take the bare `col`. */
export function sqlIdent(name: string): string {
  return isReservedIdent(name) ? `\\"${name}\\"` : name;
}

/** SQL + C# row type of an id (a guid).  The SQL type is the `Codec` fact's
 *  id column. */
export function idTypes(): { sql: string; cs: string } {
  return { sql: csIdSqlType(), cs: "Guid" };
}

/** The C# row type of a primitive column. */
const PRIM_ROW_CS: Readonly<Record<string, string>> = {
  int: "int",
  long: "long",
  decimal: "decimal",
  money: "decimal",
  bool: "bool",
  datetime: CS_NAME.DateTime,
  date: "DateOnly",
  guid: "Guid",
  // A `json` field and a `File` field's FileRef persist as jsonb (M-T1.2); the
  // row DTO carries the raw JSON string (fieldColumn serializes FileRef <-> string).
  json: "string",
  File: "string",
};

/** SQL + C# row type for a primitive.  The SQL type is the `Codec` fact's
 *  column; an unknown primitive falls back to `text` / `string`. */
function primTypes(name: string): { sql: string; cs: string } {
  const cs = PRIM_ROW_CS[name];
  return cs === undefined
    ? { sql: csSqlType("string"), cs: "string" }
    : { sql: csSqlType(name as PrimitiveName), cs };
}

/** The Postgres type of a JSON column and the cast that binds a value to it. */
const JSON_SQL = csJsonSqlType();
const JSON_CAST = `::${JSON_SQL}`;

/** A persisted column + the C# expressions that read it off the aggregate
 *  (save) and reconstruct it into the `State` (hydrate). */
export interface DapperColumn {
  col: string; // snake_case column name (== Dapper param + Row prop)
  sql: string; // Postgres column type
  nullable: boolean;
  rowCs: string; // C# type on the row DTO
  /** placeholder cast in the INSERT VALUES list (`""` or `"::jsonb"`). */
  cast: string;
  /** C# expression reading the save value off `aggregate`. */
  save: string;
  /** State init property (PascalCase).  Absent on every leaf column of a value
   *  object but its first, which composes the whole value. */
  stateProp?: string;
  /** C# expression building the State value from `r.<col>`. */
  hydrate?: string;
  /** A value-object collection: not a column of the owning table but its
   *  `(parent_fk, ordinal)` child table, read as one aggregated json column and
   *  written by replacing the owner's child rows. */
  valueCollection?: DapperValueCollection;
}

/** A value-object collection field's child table, as the repository reads and
 *  writes it. */
export interface DapperValueCollection {
  childTable: string;
  parentFk: string;
  /** The element's leaf columns, in declaration order. */
  leaves: readonly DapperColumn[];
  /** The private row class one aggregated element deserialises into. */
  elementRow: string;
  /** C# expression reading the list off the owner (`aggregate.Charges`). */
  list: string;
  /** C# expression building one element from `x` (an `elementRow`). */
  compose: string;
}

/** The SELECT-list item for `c` off the row of `outer` (the owning table as
 *  the statement names it). */
function selectItem(c: DapperColumn, outer: string): string {
  const vc = c.valueCollection;
  if (!vc) return sqlIdent(c.col);
  const pairs = vc.leaves.map((l) => `'${l.col}', __c.${sqlIdent(l.col)}`).join(", ");
  return `(SELECT COALESCE(jsonb_agg(jsonb_build_object(${pairs}) ORDER BY __c.ordinal), '[]'::jsonb) FROM ${sqlIdent(vc.childTable)} __c WHERE __c.${sqlIdent(vc.parentFk)} = ${outer}.id) AS ${sqlIdent(c.col)}`;
}

/** The columns `cols` writes on the owning table's row (a value-object
 *  collection is written to its child table instead). */
function rowColumns(cols: readonly DapperColumn[]): DapperColumn[] {
  return cols.filter((c) => !c.valueCollection);
}

/** `Prop = <hydrate>,` State-init lines for `cols` (a value object's leaf
 *  columns contribute one line, on the column that composes it). */
export function stateInits(cols: readonly DapperColumn[], indent: string): string[] {
  return cols.flatMap((c) =>
    c.stateProp !== undefined && c.hydrate !== undefined
      ? [`${indent}${c.stateProp} = ${c.hydrate},`]
      : [],
  );
}

/** The private element row classes `cols`' value-object collections read into. */
function elementRowClasses(cols: readonly DapperColumn[]): string[] {
  return cols.flatMap((c) => {
    const vc = c.valueCollection;
    if (!vc) return [];
    return [
      `    private sealed class ${vc.elementRow}`,
      "    {",
      ...vc.leaves.map(
        (l) =>
          `        public ${l.rowCs.endsWith("?") ? l.rowCs : `${l.rowCs}?`} ${N.field(l.col)} { get; set; }`,
      ),
      "    }",
      "",
    ];
  });
}

/** The statements replacing the child rows of every value-object collection in
 *  `cols` for the owner whose id is `ownerId` (a `Guid` expression). */
function valueCollectionSync(
  cols: readonly DapperColumn[],
  ownerId: string,
  indent: string,
): string[] {
  return cols.flatMap((c) => {
    const vc = c.valueCollection;
    if (!vc) return [];
    const colList = [vc.parentFk, "ordinal", ...vc.leaves.map((l) => l.col)]
      .map(sqlIdent)
      .join(", ");
    const vals = [vc.parentFk, "ordinal", ...vc.leaves.map((l) => l.col)]
      .map((n) => `@${n}${vc.leaves.find((l) => l.col === n)?.cast ?? ""}`)
      .join(", ");
    const binds = [
      `${N.field(vc.parentFk)} = ${ownerId}`,
      "ordinal = __i",
      ...vc.leaves.map((l) => `${N.field(l.col)} = ${l.save}`),
    ].join(", ");
    return [
      `${indent}await conn.ExecuteAsync(new CommandDefinition("DELETE FROM ${sqlIdent(vc.childTable)} WHERE ${sqlIdent(vc.parentFk)} = @owner", new { owner = ${ownerId} }, transaction: __tx, cancellationToken: cancellationToken));`,
      `${indent}await conn.ExecuteAsync(new CommandDefinition("INSERT INTO ${sqlIdent(vc.childTable)} (${colList}) VALUES (${vals})", ${vc.list}.Select((__e, __i) => new { ${binds} }).ToList(), transaction: __tx, cancellationToken: cancellationToken));`,
    ];
  });
}

function unwrapOptional(t: TypeIR): { type: TypeIR; nullable: boolean } {
  return t.kind === "optional" ? { type: t.inner, nullable: true } : { type: t, nullable: false };
}

/** The id column — every aggregate has one.  `idClass` names the strongly-typed
 *  id struct the hydrate mints; it defaults to `<Agg>Id` but a TPH concrete
 *  passes its shared base's `<Base>Id` (the concrete declares no id of its own). */
function idColumn(agg: EnrichedAggregateIR, idClass = `${agg.name}Id`): DapperColumn {
  const { sql, cs } = idTypes();
  return {
    col: "id",
    sql,
    nullable: false,
    rowCs: cs,
    cast: "",
    save: "aggregate.Id.Value",
    stateProp: "Id",
    hydrate: `new ${idClass}(r.id)`,
  };
}

/** C# row types that are value types: a nullable one reads `.Value`. */
const CS_VALUE_TYPES = new Set([
  "int",
  "long",
  "decimal",
  "bool",
  CS_NAME.DateTime,
  "DateOnly",
  "Guid",
]);

/** `read` (a nullable row slot of C# type `rowCs`) as its non-null value. */
function nonNull(read: string, rowCs: string): string {
  const base = rowCs.endsWith("?") ? rowCs.slice(0, -1) : rowCs;
  return CS_VALUE_TYPES.has(base) ? `${read}!.Value` : `${read}!`;
}

/** One scalar column: `type` is a primitive, enum or id (never optional).
 *  `nullable` is the COLUMN's; `present` (default `!nullable`) is whether the
 *  composed value is known non-null, so a required leaf of an optional value
 *  object reads its nullable column as non-null.  `read` is the row slot. */
function scalarColumn(
  type: TypeIR,
  col: string,
  prop: string,
  acc: string,
  nullable: boolean,
  read: string,
  present = !nullable,
  /** Whether the value `acc` reads may be null — false for a required leaf
   *  read through a `?.` chain, whose conversion stays inside the chain. */
  accNullable = nullable,
): DapperColumn {
  const valueNullable = !present;
  switch (type.kind) {
    case "primitive": {
      if (type.name === "File") {
        // A `File` field's FileRef persists as jsonb via System.Text.Json.
        const rowCs = nullable ? "string?" : "string";
        const r = nullable && !valueNullable ? `${read}!` : read;
        return {
          col,
          sql: JSON_SQL,
          nullable,
          rowCs,
          cast: JSON_CAST,
          save: nullable
            ? `${acc} is null ? null : System.Text.Json.JsonSerializer.Serialize(${acc})`
            : `System.Text.Json.JsonSerializer.Serialize(${acc})`,
          stateProp: prop,
          hydrate: valueNullable
            ? `${read} is null ? (FileRef?)null : System.Text.Json.JsonSerializer.Deserialize<FileRef>(${read})!`
            : `System.Text.Json.JsonSerializer.Deserialize<FileRef>(${r})!`,
        };
      }
      const { sql, cs } = primTypes(type.name);
      const rowCs = `${cs}${nullable ? "?" : ""}`;
      return {
        col,
        sql,
        nullable,
        rowCs,
        cast: "",
        save: acc,
        stateProp: prop,
        hydrate: nullable && !valueNullable ? nonNull(read, rowCs) : read,
      };
    }
    case "enum": {
      const rowCs = nullable ? "string?" : "string";
      return {
        col,
        sql: csSqlType("string"),
        nullable,
        rowCs,
        cast: "",
        save: accNullable ? `${acc}?.ToString()` : `${acc}.ToString()`,
        stateProp: prop,
        hydrate: valueNullable
          ? `${read} is null ? (${type.name}?)null : Enum.Parse<${type.name}>(${read})`
          : `Enum.Parse<${type.name}>(${nullable ? `${read}!` : read})`,
      };
    }
    case "id": {
      const { sql, cs } = idTypes();
      const rowCs = `${cs}${nullable ? "?" : ""}`;
      return {
        col,
        sql,
        nullable,
        rowCs,
        cast: "",
        save: accNullable ? `${acc}?.Value` : `${acc}.Value`,
        stateProp: prop,
        hydrate: valueNullable
          ? `${read} is null ? (${type.targetName}Id?)null : new ${type.targetName}Id(${read}${cs === "Guid" ? ".Value" : ""})`
          : `new ${type.targetName}Id(${nullable ? nonNull(read, rowCs) : read})`,
      };
    }
    default:
      throw new Error(`dapper: unsupported column kind '${type.kind}' on '${col}' (validator gap)`);
  }
}

/** The C# member path of a value-object leaf below `acc` (a value of type
 *  `t`): each hop dereferences with `?.` exactly when the object it reads is
 *  optional.  A `?.` on a required object would make the compiler treat it as
 *  maybe-null for every later read of it (CS8602). */
function leafAccess(
  acc: string,
  t: TypeIR,
  path: readonly string[],
  vos: ValueObjectScope,
): string {
  let out = acc;
  let cur: TypeIR = t;
  let optional = t.kind === "optional";
  for (const seg of path) {
    out += `${optional ? "?." : "."}${N.prop(seg)}`;
    const inner = cur.kind === "optional" ? cur.inner : cur;
    const vo = inner.kind === "valueobject" ? findValueObjectInScope(vos, inner.name) : undefined;
    const f = vo?.fields.find((x) => x.name === seg);
    cur = f?.type ?? cur;
    optional = !!f?.optional || cur.kind === "optional";
  }
  return out;
}

/** `<Vo>.FromStored(…)` composing the value object of type `voName` whose
 *  leaves sit under row prop / column prefix `prefix` (`""` for a collection
 *  element), each read off `row`.  A nested optional value object is absent
 *  per the shared absence rule (`absenceProbe`). */
function composeValueObject(
  voName: string,
  prefix: string,
  row: string,
  vos: ValueObjectScope,
  columnNullable: boolean,
): string {
  const vo = findValueObjectInScope(vos, voName);
  if (!vo) throw new Error(`dapper: value object '${voName}' not in scope (validator gap)`);
  const args = vo.fields.map((f) => {
    const fOptional = !!f.optional || f.type.kind === "optional";
    const inner = f.type.kind === "optional" ? f.type.inner : f.type;
    const name = prefix ? `${prefix}_${f.name}` : f.name;
    const col = snake(name);
    if (inner.kind === "valueobject" && findValueObjectInScope(vos, inner.name)) {
      const nested = composeValueObject(inner.name, name, row, vos, columnNullable || fOptional);
      if (!fOptional) return nested;
      const probe = absenceProbe(name, inner, vos);
      const absent = probe.map((l) => `${row}.${N.field(l.column)} is null`).join(" && ");
      return `${absent} ? null : ${nested}`;
    }
    const nullable = columnNullable || fOptional;
    return scalarColumn(inner, col, "", "", nullable, `${row}.${N.field(col)}`, !fOptional)
      .hydrate!;
  });
  return `${voName}.FromStored(${args.join(", ")})`;
}

/** Map a supported field to its column(s).  A value object is its leaf
 *  columns, a scalar list a Postgres array, a value-object list its child
 *  table (D-ONE-SCHEMA).  Throws on an unsupported field kind — the validator
 *  gates these out, so reaching the throw means a gating gap.  `accBase` is
 *  the C# object the SAVE expression reads off (`aggregate` for a root field,
 *  the per-child loop variable for a contained part's field); `owner` names
 *  the table owner a value-object collection's child table is named for.  On
 *  an embedded aggregate's root row (`embeddedRoot`) the shared schema keeps a
 *  value object as one jsonb column and a value-object list as `jsonb[]`. */
export function fieldColumns(
  f: FieldIR,
  vos: ValueObjectScope,
  accBase = "aggregate",
  owner?: string,
  embeddedRoot = false,
): DapperColumn[] {
  const { type, nullable } = unwrapOptional(f.type);
  const col = snake(f.name);
  const prop = N.prop(f.name);
  const acc = `${accBase}.${prop}`;
  const read = `r.${N.field(col)}`;
  switch (type.kind) {
    case "primitive":
    case "enum":
    case "id":
      return [scalarColumn(type, col, prop, acc, nullable, read)];
    case "valueobject": {
      if (embeddedRoot) {
        return [
          {
            col,
            sql: JSON_SQL,
            nullable,
            rowCs: nullable ? "string?" : "string",
            cast: JSON_CAST,
            save: nullable
              ? `${acc} is null ? null : System.Text.Json.JsonSerializer.Serialize(${acc})`
              : `System.Text.Json.JsonSerializer.Serialize(${acc})`,
            stateProp: prop,
            hydrate: nullable
              ? `${read} is null ? (${type.name}?)null : System.Text.Json.JsonSerializer.Deserialize<${type.name}>(${read})!`
              : `System.Text.Json.JsonSerializer.Deserialize<${type.name}>(${read})!`,
          },
        ];
      }
      const leaves = voLeaves(f.name, f.type, vos);
      if (leaves.length === 0) {
        throw new Error(`dapper: value object '${type.name}' not in scope (validator gap)`);
      }
      const cols = leaves.map((l) =>
        scalarColumn(
          l.type,
          l.column,
          "",
          leafAccess(acc, f.type, l.path, vos),
          l.nullable,
          `r.${N.field(l.column)}`,
          !l.nullable,
          l.optional,
        ),
      );
      const composed = composeValueObject(type.name, f.name, "r", vos, nullable);
      const probe = absenceProbe(f.name, type, vos);
      const hydrate = nullable
        ? `${probe.map((l) => `r.${N.field(l.column)} is null`).join(" && ")} ? (${type.name}?)null : ${composed}`
        : composed;
      return cols.map((c, i) =>
        i === 0
          ? { ...c, stateProp: prop, hydrate }
          : { ...c, stateProp: undefined, hydrate: undefined },
      );
    }
    case "array": {
      const el = type.element;
      if (el.kind === "valueobject" && embeddedRoot) {
        return [
          {
            col,
            sql: `${JSON_SQL}[]`,
            nullable,
            rowCs: "string[]?",
            cast: `${JSON_CAST}[]`,
            save: `${acc}${nullable ? "?" : ""}.Select(__x => System.Text.Json.JsonSerializer.Serialize(__x)).ToArray()`,
            stateProp: prop,
            // An absent collection reads as empty (RS-8).
            hydrate: `${read} is null ? new List<${el.name}>() : ${read}.Select(__x => System.Text.Json.JsonSerializer.Deserialize<${el.name}>(__x)!).ToList()`,
          },
        ];
      }
      if (el.kind === "valueobject") {
        if (!owner) {
          throw new Error(
            `dapper: value-object collection '${f.name}' outside a table owner (validator gap)`,
          );
        }
        const leaves = voLeaves("", el, vos).map((l) =>
          scalarColumn(
            l.type,
            l.column,
            "",
            leafAccess("__e", el, l.path, vos),
            l.nullable,
            `x.${N.field(l.column)}`,
            !l.nullable,
            l.optional,
          ),
        );
        const childTable = `${snake(owner)}_${snake(f.name)}`;
        const elementRow = `${upperFirst(childTable.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase()))}Element`;
        // The element row reads every leaf as nullable (it is json), so a
        // required leaf reads as non-null.
        const compose = composeValueObject(el.name, "", "x", vos, true);
        return [
          {
            col,
            sql: JSON_SQL,
            nullable: false,
            rowCs: "string",
            cast: "",
            save: acc,
            stateProp: prop,
            // An absent collection reads as empty (RS-8): no child rows.
            hydrate: `System.Text.Json.JsonSerializer.Deserialize<List<${elementRow}>>(${read})!.Select(x => ${compose}).ToList()`,
            valueCollection: {
              childTable,
              parentFk: `${snake(owner)}_id`,
              leaves,
              elementRow,
              list: nullable ? `(${acc} ?? [])` : acc,
              compose,
            },
          },
        ];
      }
      // A scalar / enum / id list is a Postgres array (`text[]`, `numeric[]`, …).
      const elemCs = arrayElemCs(el);
      const listCs = `List<${elemCs}>`;
      const rowElem = el.kind === "enum" ? "string" : el.kind === "id" ? idTypes().cs : elemCs;
      const toRow =
        el.kind === "enum"
          ? `.Select(__x => __x.ToString()).ToArray()`
          : el.kind === "id"
            ? `.Select(__x => __x.Value).ToArray()`
            : `.ToArray()`;
      const fromRow =
        el.kind === "enum"
          ? `.Select(Enum.Parse<${el.name}>).ToList()`
          : el.kind === "id"
            ? `.Select(__x => new ${el.targetName}Id(__x)).ToList()`
            : `.ToList()`;
      return [
        {
          col,
          sql: `${el.kind === "enum" ? csSqlType("string") : el.kind === "id" ? idTypes().sql : primTypes((el as { name: PrimitiveName }).name).sql}[]`,
          nullable,
          // Always a nullable slot: a non-null array property would need an
          // initializer on every row class (CS8618); the hydrate reads null as empty.
          rowCs: `${rowElem}[]?`,
          cast: "",
          save: nullable ? `${acc}?${toRow}` : `${acc}${toRow}`,
          stateProp: prop,
          // An ABSENT collection hydrates to an EMPTY list, not null (RS-8): the
          // wire contract for a collection is `[]`, never `null`.
          hydrate: `${read} is null ? new ${listCs}() : ${read}${fromRow}`,
        },
      ];
    }
    default:
      throw new Error(
        `dapper: unsupported field kind '${type.kind}' on '${f.name}' (validator gap)`,
      );
  }
}

/** The C# element type for a collection field's element.  Mirrors the scalar
 *  arms of `fieldColumns`: primitive → its C# type, enum / value-object → the
 *  declared type name, id → the strongly-typed `<Target>Id`. */
function arrayElemCs(elem: TypeIR): string {
  switch (elem.kind) {
    case "primitive":
      return primTypes(elem.name).cs;
    case "enum":
    case "valueobject":
      return elem.name;
    case "id":
      return `${elem.targetName}Id`;
    default:
      throw new Error(`dapper: unsupported array element kind '${elem.kind}' (validator gap)`);
  }
}

/** Co-located provenance lineage column (`<field>_provenance` jsonb) for a
 *  `provenanced` root field — the current ProvLineage, round-tripped through
 *  System.Text.Json (ProvJson.Options) exactly like the EF value-converter, so
 *  the read DTO's `<Field>Provenance` projection is populated on both adapters. */
function provColumn(f: FieldIR): DapperColumn {
  const col = `${snake(f.name)}_provenance`;
  const prop = `${N.prop(f.name)}Provenance`;
  return {
    col,
    sql: JSON_SQL,
    nullable: true,
    rowCs: "string?",
    cast: JSON_CAST,
    save: `aggregate.${prop} is null ? null : System.Text.Json.JsonSerializer.Serialize(aggregate.${prop}, ProvJson.Options)`,
    stateProp: prop,
    hydrate: `r.${N.field(col)} is null ? null : System.Text.Json.JsonSerializer.Deserialize<ProvLineage>(r.${N.field(col)}, ProvJson.Options)`,
  };
}

/** Embedded (`shape: embedded`) containment column — one JSONB column per
 *  containment holding the serialised part snapshot(s).  The whole contained
 *  sub-graph folds into this one column (no child table): a collection stores a
 *  JSON array of snapshots, a single (optional) containment stores one snapshot
 *  (or null).  Round-trips through the part's persistence-agnostic
 *  `ToSnapshot()` / `FromSnapshot(...)` (emitted under the entity `document`
 *  seam), the raw-Npgsql mirror of EF's owned-type `.ToJson()` mapping.  Save
 *  reads off `aggregate`, hydrate off the flat `Row` (`r.<col>`) into the
 *  `_Create(State)` containment slot. */
function embeddedContainmentColumn(cont: ContainmentIR): DapperColumn {
  const col = snake(cont.name);
  const prop = N.prop(cont.name);
  const snapT = `${cont.partName}Snapshot`;
  if (cont.collection) {
    return {
      col,
      sql: JSON_SQL,
      nullable: false,
      rowCs: "string",
      cast: JSON_CAST,
      save: `System.Text.Json.JsonSerializer.Serialize(aggregate.${prop}.Select(__x => __x.ToSnapshot()).ToList(), __json)`,
      stateProp: prop,
      hydrate: `System.Text.Json.JsonSerializer.Deserialize<List<${snapT}>>(r.${N.field(col)}, __json)!.Select(${cont.partName}.FromSnapshot).ToList()`,
    };
  }
  if (cont.optional) {
    return {
      col,
      sql: JSON_SQL,
      nullable: true,
      rowCs: "string?",
      cast: JSON_CAST,
      save: `aggregate.${prop} is null ? null : System.Text.Json.JsonSerializer.Serialize(aggregate.${prop}.ToSnapshot(), __json)`,
      stateProp: prop,
      hydrate: `r.${N.field(col)} is null ? null : ${cont.partName}.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<${snapT}>(r.${N.field(col)}, __json)!)`,
    };
  }
  return {
    col,
    sql: JSON_SQL,
    nullable: false,
    rowCs: "string",
    cast: JSON_CAST,
    save: `System.Text.Json.JsonSerializer.Serialize(aggregate.${prop}.ToSnapshot(), __json)`,
    stateProp: prop,
    hydrate: `${cont.partName}.FromSnapshot(System.Text.Json.JsonSerializer.Deserialize<${snapT}>(r.${N.field(col)}, __json)!)`,
  };
}

export function columnsOf(
  agg: EnrichedAggregateIR,
  vos: ValueObjectScope,
  embedded = false,
  idClass = `${agg.name}Id`,
): DapperColumn[] {
  // Reference-collection fields (`X id[]`) live in their join tables, not as
  // root columns — see the association load/save blocks in the repository.
  const assocFields = new Set((agg.associations ?? []).map((a) => a.fieldName));
  return [
    idColumn(agg, idClass),
    ...agg.fields
      .filter((f) => !assocFields.has(f.name))
      .flatMap((f) => fieldColumns(f, vos, "aggregate", agg.name, embedded)),
    // One co-located `<field>_provenance` lineage column per provenanced field.
    ...agg.fields.filter((f) => f.provenanced).map(provColumn),
    // shape: embedded: each containment folds into one JSONB column (no child
    // table).  Relational (default) keeps them as child tables (partChildrenOf).
    ...(embedded ? (agg.contains ?? []).map(embeddedContainmentColumn) : []),
  ];
}

// ---------------------------------------------------------------------------
// Nested entity parts (`contains lineItems: LineItem[]`).  Each root-level
// containment persists as one FLAT child table (`id` PK + `<agg>_id` FK + the
// part's scalar/enum/vo/id columns), bulk-loaded on every read and hydrated
// through the root's `_Create(State)` seam, full-list-replaced on save, and
// cascade-deleted.  Part-in-part, part reference collections, and containments
// on event-sourced aggregates stay validator-gated (v1 scope).
// ---------------------------------------------------------------------------

interface PartChild {
  cont: ContainmentIR;
  part: EntityPartIR;
  /** Child table (`line_items`). */
  table: string;
  /** The entity whose table this part's row FKs to — the aggregate root (or, for
   *  a TPH concrete, the shared base) for a root-level part, a sibling part for
   *  a nested (part-in-part) one.  Drives the `<fkOwner>_id` column + the schema
   *  `references plural(fkOwner)`. */
  fkOwner: string;
  parentFk: string;
  /** The entity type the part's `State.ParentId` is typed to — the entity's
   *  `parentName` (`directParentName`): the CONCRETE aggregate for a TPH
   *  concrete's root-level part (whose FK still targets the base table), the
   *  sibling part for a nested one.  Off the TPH path this equals `fkOwner`. */
  parentEntityId: string;
  /** C# / SQL types for the owner FK and the part's own `id`. */
  parentIdCs: string;
  partIdCs: string;
  parentIdSql: string;
  partIdSql: string;
  /** The per-child loop variable the SAVE block reads off — unique per
   *  containment so two save blocks in the one `SaveAsync` don't collide
   *  (`__lineItemsChild`, `__shippingChild`). */
  childVar: string;
  /** The part's field columns (save expressions read off `childVar`; hydrate
   *  expressions read off the child `r` row). */
  fieldCols: DapperColumn[];
  /** Nested part-in-part containments — this part's own `contains`, each a
   *  grandchild table FK'd to THIS part's row (recursion). */
  children: PartChild[];
}

/** Build the containment tree for `agg`.  `ownerName` is the entity that owns
 *  the physical root table the top-level parts FK to — `agg.name` for a plain
 *  aggregate, the shared TPH base for a TPH concrete (so a concrete's contained
 *  parts hang off the base row, EF's TPT-via-contains).  Recurses into each
 *  part's own `contains`, FK'ing a grandchild to its DIRECT parent part. */
function partChildrenOf(
  agg: EnrichedAggregateIR,
  vos: ValueObjectScope,
  ownerName: string = agg.name,
): PartChild[] {
  const buildLevel = (
    containments: readonly ContainmentIR[],
    fkOwner: string,
    parentEntityId: string,
  ): PartChild[] =>
    containments.map((cont): PartChild => {
      const part = (agg.parts ?? []).find((p) => p.name === cont.partName)!;
      const childVar = `__${cont.name}Child`;
      return {
        cont,
        part,
        table: partTableName(part),
        fkOwner,
        parentFk: `${snake(fkOwner)}_id`,
        parentEntityId,
        parentIdCs: idTypes().cs,
        partIdCs: idTypes().cs,
        parentIdSql: idTypes().sql,
        partIdSql: idTypes().sql,
        childVar,
        fieldCols: part.fields.flatMap((f) => fieldColumns(f, vos, childVar, part.name)),
        // A nested part FKs its DIRECT parent (this part), for both the storage
        // FK and the `State.ParentId` type — so `fkOwner === parentEntityId`
        // below (the TPH split only ever applies at the root level).
        children: buildLevel(part.contains ?? [], part.name, part.name),
      };
    });
  return buildLevel(agg.contains ?? [], ownerName, agg.name);
}

/** Flatten the containment tree to every part table (pre-order) — the schema,
 *  save, and delete passes that need one row per table walk this. */
function flattenParts(children: readonly PartChild[]): PartChild[] {
  return children.flatMap((pc) => [pc, ...flattenParts(pc.children)]);
}

/** A `{ upperFirst(cont) } = <dict>.TryGetValue(<key>, out var …) ? … : <empty>`
 *  containment slot, shared by the root `_Create` and each part `Map`.  `indent`
 *  and `keyExpr` differ per site (12 spaces + `r.id` in a part Map; 16 spaces +
 *  `r.id` in the root reconstruction). */
function containmentSlot(pc: PartChild, indent: string, keyExpr: string): string {
  const byOwner = `__${pc.cont.name}ByOwner`;
  const local = `__${pc.cont.name}`;
  const head = `${indent}${N.prop(pc.cont.name)} = ${byOwner}.TryGetValue(${keyExpr}, out var ${local}) ? ${local}`;
  return pc.cont.collection ? `${head} : new List<${pc.part.name}>(),` : `${head} : null,`;
}

/** The C# dictionary value type a containment groups its children into —
 *  `IReadOnlyList<Part>` for a collection, `Part` for a single. */
function containmentValueType(pc: PartChild): string {
  return pc.cont.collection ? `IReadOnlyList<${pc.part.name}>` : pc.part.name;
}

/** The nested row class every Dapper repository reads its root rows into. */
const ROW = DOTNET_RUNTIME.rowClass;

/** The nested row class a part's rows are read into, beside {@link ROW}: the
 *  part's name between the leading `__` and `Row`, so it never takes a name the
 *  model declares (`<Part>Row` would hide a value object of that name). */
function partRowClass(part: string): string {
  return `__${part}Row`;
}

/** Row DTO + `Map<Part>` static for one part.  A part that itself contains
 *  nested parts takes each grandchild's grouped dictionary as an extra
 *  parameter and slots them into its `State`, so a whole part-in-part subtree
 *  reconstructs bottom-up.  A leaf part keeps the parameterless `Map<Part>(Row)`
 *  shape (byte-identical to the pre-recursion single-level output). */
function partRowAndMap(pc: PartChild): string {
  const rowCols = [
    `        public ${pc.partIdCs} id { get; set; }`,
    `        public ${pc.parentIdCs} ${N.field(pc.parentFk)} { get; set; }`,
    ...pc.fieldCols.map(
      (c) =>
        `        public ${c.rowCs} ${N.field(c.col)} { get; set; }${c.rowCs === "string" ? " = default!;" : ""}`,
    ),
  ];
  // The grandchild dictionaries are the concrete `Dictionary<…>` that
  // `ToDictionary` returns — declared as such (not `IReadOnlyDictionary`) so the
  // `/warnaserror` CA1859 "use the concrete type" analyzer stays quiet.
  const dictParams = pc.children.map(
    (gc) => `, Dictionary<${gc.parentIdCs}, ${containmentValueType(gc)}> __${gc.cont.name}ByOwner`,
  );
  const childSlots = pc.children.map((gc) => containmentSlot(gc, "            ", "r.id"));
  return lines(
    `    private sealed class ${partRowClass(pc.part.name)}`,
    "    {",
    ...rowCols,
    "    }",
    "",
    `    private static ${pc.part.name} Map${pc.part.name}(${partRowClass(pc.part.name)} r${dictParams.join("")}) =>`,
    `        ${pc.part.name}._Create(new ${csStateHolderOf(pc.part.name)}`,
    "        {",
    `            Id = new ${pc.part.name}Id(r.id),`,
    `            ParentId = new ${pc.parentEntityId}Id(r.${N.field(pc.parentFk)}),`,
    ...stateInits(pc.fieldCols, "            "),
    ...childSlots,
    "        });",
  );
}

/** Load + group a containment subtree.  Returns the top-down `loads` (each
 *  level's rows filtered by its parent's ids) and the bottom-up `dicts` (each
 *  level's `GroupBy → ToDictionary`, children first so a parent's `Map` call can
 *  reference the grandchild dictionaries).  A leaf subtree yields
 *  `[rowsQuery]` / `[dict]`, whose concatenation reproduces the pre-recursion
 *  single-level output exactly. */
function hydrateSubtree(pc: PartChild, parentIdsVar: string): { loads: string[]; dicts: string[] } {
  const cols = [
    "id",
    sqlIdent(pc.parentFk),
    ...pc.fieldCols.map((c) => selectItem(c, sqlIdent(pc.table))),
  ].join(", ");
  const rowsVar = `__${pc.cont.name}Rows`;
  const byOwner = `__${pc.cont.name}ByOwner`;
  const idsVar = `__${pc.cont.name}Ids`;
  const loads: string[] = [
    `        var ${rowsVar} = (await conn.QueryAsync<${partRowClass(pc.part.name)}>(new CommandDefinition("SELECT ${cols} FROM ${sqlIdent(pc.table)} WHERE ${sqlIdent(pc.parentFk)} = ANY(@ids) ORDER BY ${sqlIdent(pc.parentFk)}, id", new { ids = ${parentIdsVar} }, cancellationToken: cancellationToken))).ToList();`,
  ];
  const childDicts: string[] = [];
  if (pc.children.length > 0) {
    loads.push(`        var ${idsVar} = ${rowsVar}.Select(x => x.id).ToArray();`);
    for (const gc of pc.children) {
      const sub = hydrateSubtree(gc, idsVar);
      loads.push(...sub.loads);
      childDicts.push(...sub.dicts);
    }
  }
  // A leaf part maps via the method group (`g.Select(MapPart)`); a part with
  // children passes the grandchild dictionaries into each `Map` call.
  const mapArgs = pc.children.map((gc) => `, __${gc.cont.name}ByOwner`).join("");
  const collectSelect =
    pc.children.length === 0
      ? `g.Select(Map${pc.part.name})`
      : `g.Select(x => Map${pc.part.name}(x${mapArgs}))`;
  const dictLine = pc.cont.collection
    ? `        var ${byOwner} = ${rowsVar}.GroupBy(x => x.${pc.parentFk}).ToDictionary(g => g.Key, g => (IReadOnlyList<${pc.part.name}>)${collectSelect}.ToList());`
    : `        var ${byOwner} = ${rowsVar}.GroupBy(x => x.${pc.parentFk}).ToDictionary(g => g.Key, g => Map${pc.part.name}(g.First()${mapArgs}));`;
  return { loads, dicts: [...childDicts, dictLine] };
}

/** Per-part Row DTOs + `Map<Part>` statics (every part in the tree), plus the
 *  private `HydrateAsync` that bulk-loads every containment level for a page of
 *  root rows and reconstructs each root through `_Create(State)` with its
 *  (recursively nested) children in place. */
function containmentMembers(
  agg: EnrichedAggregateIR,
  vos: ValueObjectScope,
  children: PartChild[],
  idClass = `${agg.name}Id`,
): string[] {
  // The root's `State.Id` hydrate mints the SHARED base id class for a TPH
  // concrete (`idClass`), matching the concrete's `State.Id : <Base>Id`.
  const rootStateBody = stateInits(columnsOf(agg, vos, false, idClass), "                ");
  const rowClasses = flattenParts(children).map(partRowAndMap);
  // Per root-level child: its full subtree loads (top-down) then dicts
  // (bottom-up).  For a flat child this is `[rowsQuery, dict]` — the exact
  // interleaving the pre-recursion emitter produced.
  const loadBlocks = children.flatMap((pc) => {
    const sub = hydrateSubtree(pc, "__ids");
    return [...sub.loads, ...sub.dicts];
  });
  const slotLines = children.map((pc) => containmentSlot(pc, "                ", "r.id"));
  return [
    ...rowClasses.flatMap((m) => [m, ""]),
    `    private static async Task<List<${agg.name}>> HydrateAsync(NpgsqlConnection conn, List<${ROW}> rows, CancellationToken cancellationToken)`,
    "    {",
    `        if (rows.Count == 0) return new List<${agg.name}>();`,
    "        var __ids = rows.Select(r => r.id).ToArray();",
    ...loadBlocks,
    `        return rows.Select(r => ${agg.name}._Create(new ${csStateHolderOf(agg.name)}`,
    "            {",
    ...rootStateBody,
    ...slotLines,
    "            })).ToList();",
    "    }",
  ];
}

// ---------------------------------------------------------------------------
// find `where` → SQL — every shape the IR queryable gate admits.  Anything
// else throws `QueryEmissionRefusal` (`loom.query-emission-invalid`): reaching
// it is a validator gap, so it fails generation rather than shipping a stub.
// ---------------------------------------------------------------------------

const SQL_BINOP: Record<string, string> = {
  "==": "=",
  "!=": "<>",
  "<": "<",
  ">": ">",
  "<=": "<=",
  ">=": ">=",
  "&&": "AND",
  "||": "OR",
};

// Raw-Postgres scalar-intrinsic snippets come from the shared
// `PG_INTRINSIC_SQL` table (`src/generator/_expr/pg-intrinsics.ts`), which this
// adapter shares with Java's `@SQLRestriction` renderer — the other emitter that
// writes a filter predicate as SQL TEXT.  The EF Core sibling adapter needs no
// table at all (its where-path feeds the same C# expression to EF, which
// translates it), but Dapper writes the SQL itself, so every `queryable`
// catalogue row needs a snippet or `whereToSql` throws.
//
// It threw for ALL of them until M-T3.6: `whereToSql` had no intrinsic arm at
// all, while `DAPPER_SUBSET` (the per-adapter descriptor, deleted in wave C2
// packet 2n once the whole family was shown to be target-neutral)
// declared this adapter fully-lowerable — so `criterion C of X = this.s.trim()
// == "a"` + `filter C` under `persistence: dapper` died at generate time with a
// bare `Error`, never a `loom.*` diagnostic.  Same shape as the `policy { deny }`
// crash of #2492.  The fix is the table, not a narrowing of the descriptor:
// every one of these IS expressible in Postgres SQL.

/** Optional context threaded into `whereToSql` so a
 *  `this.<refColl>.contains(x)` membership predicate can resolve its
 *  AssociationIR and correlate the EXISTS subquery on the owner table's
 *  `id`.  Absent for callers with no reference collections (byte-identical). */
export interface WhereSqlCtx {
  agg: EnrichedAggregateIR;
  table: string;
  /** The context's aggregates — needed only to resolve an `exists <Agg> …`
   *  quantifier to the quantified table and its read scope. */
  pool?: readonly AggregateIR[];
  /** Each in-scope `exists … as <row>` binding → its table alias. */
  rows?: ReadonlyMap<string, string>;
  /** Inside an `exists` subquery the filtered row's columns are qualified
   *  with `table` (unqualified they would resolve to the quantified table);
   *  while rendering the quantified aggregate's own read scope, `this` is the
   *  subquery's alias instead. */
  thisQualifier?: string;
}

/** A column of the row a `this`-rooted read names, qualified when inside an
 *  `exists` subquery (see `WhereSqlCtx.thisQualifier`). */
function thisColumn(column: string, sqlCtx: WhereSqlCtx | undefined): string {
  const q = sqlCtx?.thisQualifier;
  return q ? `${q}.${sqlIdent(column)}` : sqlIdent(column);
}

/** Hand-rolled ExprIR → raw Postgres SQL, the `persistence: dapper` adapter's
 *  narrow query-language renderer.  Declared `QueryEmissionMode` (§F2, Wave 2
 *  packet 2.4): `"sql-dapper"` — constant, threaded directly at each refusal
 *  site rather than through a `ctx.mode` field (this renderer has exactly one
 *  target sub-language, unlike JPQL's two SpEL-vs-plain-param sub-modes). */
export function whereToSql(e: ExprIR, sqlCtx?: WhereSqlCtx): string {
  // The registry SELF-SCOPE comparison whose id is `guid` and whose tenancy
  // claim is declared `string` (M-T3.7(c) — `guidFromStringSelfScope`).  It is
  // the ONE comparison whose principal side can fail to parse, and on raw SQL
  // it is also the one whose two sides have DIFFERENT Postgres types: the
  // generic `member` arm below renders the claim as a plain `@__cu_<claim>`
  // text parameter, so `id = @__cu_tenantId` reaches the server as `uuid =
  // text` and every read of the registry answers 42883 — a 500 that compiles
  // green (`dotnet build /warnaserror` cannot see inside a SQL string).  Bind a
  // SEPARATE uuid-typed parameter instead, parsed fail-closed app-side by
  // `__ClaimGuid` so a malformed claim reads empty rather than throwing — the
  // raw-SQL twin of EF's `Guid.TryParse(…) ? new <Agg>Id(g) : null` hoist and
  // of MikroORM's regex-guarded `id:` entry.
  const selfScope = guidFromStringSelfScope(e);
  if (selfScope) {
    const claimParam = `@${guidClaimParam(selfScope.claim)}`;
    const idCol = sqlIdent("id");
    return selfScope.idOnLeft ? `(${idCol} = ${claimParam})` : `(${claimParam} = ${idCol})`;
  }
  // A principal term (`currentUser.role == "agent"`) reads no column: it is
  // decided in C# against the principal (Loom null semantics, which a SQL
  // `@claim <> 'agent'` over a null claim would not give) and bound as ONE
  // boolean parameter — see `collectFilterPrincipalRefs`.
  const pt = principalTerm(e);
  if (pt) return `@${principalTermParam(pt)}`;
  switch (e.kind) {
    case "exists": {
      // `exists <Agg> as s where p` — a correlated EXISTS over the quantified
      // table (on the connection's `search_path`, like every table here),
      // carrying that aggregate's own read scope.
      const inner = sqlCtx?.pool?.find((a) => a.name === e.aggregate);
      if (!sqlCtx || !inner)
        return refuseOutOfVocabulary("sql-dapper", `'exists ${e.aggregate}' without its aggregate`);
      const alias = `q_${snake(e.binding)}`;
      const rows = new Map(sqlCtx.rows ?? []);
      rows.set(e.binding, alias);
      const terms = [
        whereToSql(e.where, {
          ...sqlCtx,
          rows,
          thisQualifier: sqlCtx.thisQualifier ?? sqlCtx.table,
        }),
      ];
      for (const pred of existsScopePredicates(inner.name, sqlCtx.pool ?? [])) {
        terms.push(
          whereToSql(pred, {
            ...sqlCtx,
            agg: inner as EnrichedAggregateIR,
            rows,
            thisQualifier: alias,
          }),
        );
      }
      const table = sqlIdent(aggregateTableName(inner, sqlCtx.pool ?? []));
      return `EXISTS (SELECT 1 FROM ${table} ${alias} WHERE ${terms.join(" AND ")})`;
    }
    case "paren":
      return `(${whereToSql(e.inner, sqlCtx)})`;
    case "unary":
      if (e.op === "!") return `(NOT ${whereToSql(e.operand, sqlCtx)})`;
      return refuseOutOfVocabulary("sql-dapper", "unary operator in find");
    case "binary": {
      // A5 temporal — `datetime ± days/hours/minutes(n)` is not a comparison,
      // so it has no `SQL_BINOP` row; it is Postgres interval arithmetic and
      // must be recognised BEFORE the operator lookup, which would otherwise
      // refuse the `+`.
      const interval = temporalInterval(e);
      if (interval) {
        const side = whereToSql(interval.operand, sqlCtx);
        const amount = whereToSql(interval.duration.amount, sqlCtx);
        const arg = MAKE_INTERVAL_ARG[interval.duration.unit];
        return `(${side} ${interval.op} make_interval(${arg} => ${amount}))`;
      }
      // `== null` / `!= null`: SQL's `= NULL` is never true, so a null
      // operand renders as `IS NULL` / `IS NOT NULL` (what EF Core, Drizzle
      // and MikroORM emit for the same source).
      if (e.op === "==" || e.op === "!=") {
        const isNull = (x: ExprIR): boolean => x.kind === "literal" && x.lit === "null";
        const other = isNull(e.right) ? e.left : isNull(e.left) ? e.right : undefined;
        if (other) {
          return `(${whereToSql(other, sqlCtx)} IS ${e.op === "==" ? "" : "NOT "}NULL)`;
        }
      }
      // An id column against the operating tenant compares as text (see
      // `idColumnVsOperatingTenant`): `uuid = text` is no Postgres operator.
      {
        const orgCmp = idColumnVsOperatingTenant(e);
        if (orgCmp) {
          return `(CAST(${whereToSql(orgCmp.column, sqlCtx)} AS text) ${orgCmp.negated ? "<>" : "="} ${whereToSql(orgCmp.org, sqlCtx)})`;
        }
      }
      const op = SQL_BINOP[e.op];
      if (!op) return refuseOutOfVocabulary("sql-dapper", `operator '${e.op}' in find`);
      const l = whereToSql(e.left, sqlCtx);
      const r = whereToSql(e.right, sqlCtx);
      // A NULLABLE comparison value — a `currentUser.<claim>` declared `T?` or
      // a find parameter typed `T?` — compares null-aware (eval B-A6b, the
      // node twin #3085): `col = @v` with a null `@v` is UNKNOWN and matched
      // nothing, where Loom reads `==` against null as `IS NULL` and `!=` as
      // `IS NOT NULL`.  An ordering against null matches no row everywhere,
      // so only `==`/`!=` grow the null arm.  The parameter is reused, so
      // Npgsql types the `@v IS NULL` test off the one binding.
      if (
        (e.op === "==" || e.op === "!=") &&
        isNullableValue(e.left) !== isNullableValue(e.right)
      ) {
        const valueOnLeft = isNullableValue(e.left);
        const value = valueOnLeft ? l : r;
        const col = valueOnLeft ? r : l;
        const nullArm = `${value} IS NULL AND ${col} IS ${e.op === "==" ? "" : "NOT "}NULL`;
        return `(${l} ${op} ${r} OR (${nullArm}))`;
      }
      return `(${l} ${op} ${r})`;
    }
    case "method-call": {
      // `this.<refColl>.contains(x)` → EXISTS join subquery, the raw-SQL
      // mirror of EF's `_db.<JoinDbSet>.Any(link => link.owner == x.Id && …)`.
      // Detection is structural (receiverType `array<id>`, `this.<field>`
      // receiver resolving to an AssociationIR) so a regular collection
      // `.contains` never reaches here — those aren't queryable predicates.
      if (
        e.member === "contains" &&
        e.receiverType.kind === "array" &&
        e.receiverType.element.kind === "id" &&
        e.args.length === 1 &&
        sqlCtx
      ) {
        const fieldName = refCollectionFieldName(e.receiver);
        const assoc = fieldName
          ? sqlCtx.agg.associations.find((a) => a.fieldName === fieldName)
          : undefined;
        if (assoc) {
          const arg = whereToSql(e.args[0]!, sqlCtx);
          return (
            `EXISTS (SELECT 1 FROM ${sqlIdent(assoc.joinTable)} __j ` +
            `WHERE __j.${sqlIdent(assoc.ownerFk)} = ${sqlCtx.table}.id AND __j.${sqlIdent(assoc.targetFk)} = ${arg})`
          );
        }
      }
      // Queryable scalar intrinsic (src/util/intrinsics.ts) — `this.s.trim()`,
      // `this.code.startsWith(p)`, `this.total.abs()`, …  Keyed off the
      // catalogue's `queryable` flag exactly like the four sibling SQL tables,
      // so a new queryable row is a completeness-test failure here rather than
      // a generate-time crash on this adapter.
      if (e.receiverType.kind === "primitive") {
        const key = intrinsicKey(e.receiverType.name, e.member);
        const snippet = intrinsicFor(e.receiverType.name, e.member)?.queryable
          ? PG_INTRINSIC_SQL[key]
          : undefined;
        if (snippet) {
          return snippet(
            whereToSql(e.receiver, sqlCtx),
            e.args.map((a) => whereToSql(a, sqlCtx)),
          );
        }
      }
      return refuseOutOfVocabulary("sql-dapper", `method call '${e.member}' in find`);
    }
    case "member":
      // `this.<field>` → column.
      if (e.receiver.kind === "this") return thisColumn(snake(e.member), sqlCtx);
      // `s.<field>` on an `exists … as s` row → the quantified table's column.
      if (e.receiver.kind === "ref" && e.receiver.refKind === "row") {
        const alias = sqlCtx?.rows?.get(e.receiver.name);
        if (!alias) return refuseOutOfVocabulary("sql-dapper", "row read outside its 'exists'");
        return `${alias}.${sqlIdent(snake(e.member))}`;
      }
      // `this.<vo>.<leaf>` / `s.<vo>.<leaf>` (any depth) → the value
      // object's flattened leaf column (`<vo>_<leaf>`, D-ONE-SCHEMA).  The gate
      // admits a value-object leaf in every predicate position — a comparison
      // as much as a bare boolean (`this.flags.active`).
      {
        const leaf = voLeafPath(e);
        if (leaf?.root === "this") return thisColumn(leaf.column, sqlCtx);
        if (leaf) {
          const alias = sqlCtx?.rows?.get(leaf.root);
          if (!alias) return refuseOutOfVocabulary("sql-dapper", "row read outside its 'exists'");
          return `${alias}.${sqlIdent(leaf.column)}`;
        }
      }
      // `currentUser.<claim>` → a Dapper named parameter bound from the ambient
      // request principal (`RequestContext.Current!.CurrentUser!.<Claim>`).  The
      // caller (a capability `filter`) binds `@__cu_<claim>` into every SELECT's
      // parameter object — see `filterPrincipalRefs` in renderDapperRepository.
      if (e.receiver.kind === "ref" && e.receiver.refKind === "current-user")
        return `@${currentUserParam(e.member)}`;
      return refuseOutOfVocabulary("sql-dapper", "member access in find");
    case "ref":
      // A find/retrieval parameter → Dapper named parameter.
      if (e.refKind === "param") return `@${e.name}`;
      // A candidate field (criterion / retrieval `where`) → its column.
      if (e.refKind === "this-prop") return thisColumn(snake(e.name), sqlCtx);
      // An enum value (`Status.Confirmed`) → its text representation, matching
      // the `text` column the enum is stored as.
      if (e.refKind === "enum-value") return `'${e.name.replace(/'/g, "''")}'`;
      return refuseOutOfVocabulary("sql-dapper", `ref '${e.refKind}' in find`);
    case "authz-filter":
      return authzFilterToSql(e);
    case "literal":
      switch (e.lit) {
        case "string":
          return `'${e.value.replace(/'/g, "''")}'`;
        case "bool":
          return e.value === "true" ? "TRUE" : "FALSE";
        case "null":
          return "NULL";
        // Read at query time, server-side: the same instant every other
        // adapter's `now()` reads.
        case "now":
          return "now()";
        case "int":
        case "long":
        case "decimal":
        case "money":
          return e.value;
        default:
          return refuseOutOfVocabulary("sql-dapper", `literal kind '${e.lit}' in find`);
      }
    default:
      return refuseOutOfVocabulary("sql-dapper", `expression kind '${e.kind}' in find`);
  }
}

/** Whether a comparison operand is a NULLABLE value — a `currentUser.<claim>`
 *  declared `T?` or a find parameter typed `T?` (the shapes the drizzle twin's
 *  `isNullableValue` branches on). */
function isNullableValue(x: ExprIR): boolean {
  if (x.kind === "paren") return isNullableValue(x.inner);
  if (x.kind === "member")
    return (
      x.receiver.kind === "ref" &&
      x.receiver.refKind === "current-user" &&
      x.memberType.kind === "optional"
    );
  return x.kind === "ref" && x.refKind === "param" && x.type?.kind === "optional";
}

/** `T` under any number of `optional` layers (a `T?` principal claim lowers as
 *  a doubly-wrapped optional). */
function stripOptional(t: TypeIR): TypeIR {
  return t.kind === "optional" ? stripOptional(t.inner) : t;
}

/** A member chain `this.<vo>(.<vo>)*.<leaf>` or `s.<vo>(.<vo>)*.<leaf>` (an
 *  `exists … as s` row) as its flattened leaf column, joined `_` from the
 *  value-object field down — the name `voLeaves` gives the shared schema's
 *  column.  `root` is `"this"` or the row binding's name. */
function voLeafPath(e: ExprIR): { root: string; column: string } | undefined {
  const names: string[] = [];
  let cur: ExprIR = e;
  while (cur.kind === "member") {
    names.unshift(cur.member);
    cur = cur.receiver;
  }
  if (names.length < 2) return undefined;
  const root =
    cur.kind === "this"
      ? "this"
      : cur.kind === "ref" && cur.refKind === "row"
        ? cur.name
        : undefined;
  if (root === undefined) return undefined;
  return { root, column: names.map(snake).join("_") };
}

/** The `authz-filter` sentinels as raw Postgres SQL (M-T9.9 / M-T6.29).  A
 *  discriminated node, so a missing arm is a `tsc` error here rather than a
 *  fall-through to `whereToSql`'s `default:`, where the `deny` carve-out would
 *  reach the generic dispatcher and CRASH codegen on this adapter.  That is the
 *  whole point of giving the sentinel its own `ExprIR.kind`. */
function authzFilterToSql(e: Extract<ExprIR, { kind: "authz-filter" }>): string {
  const kind = e.filter.kind;
  switch (kind) {
    // DENY carve-out (deny-wins).  The always-false
    // term, ANDed into every read SELECT (and into the write-scope existence
    // pre-guard).  `1 = 0` rather than `FALSE` to match the JPQL/Java rendering
    // and stay a valid standalone predicate in every SQL position.
    case "deny":
      return "1 = 0";
    default: {
      const _exhaustive: never = kind;
      throw new Error(`unhandled authz-filter kind: ${String(_exhaustive)}`);
    }
  }
}

/** Dapper param name for a `currentUser.<claim>` principal reference in a
 *  capability filter (`this.tenantId == currentUser.tenantId` →
 *  `@__cu_tenantId`).  Stable per claim so repeated references share one param. */
function currentUserParam(member: string): string {
  return `__cu_${member}`;
}

/** Dapper param holding the tenancy claim PARSED to a uuid, for the registry
 *  self-scope comparison against the `guid` id column (`guidFromStringSelfScope`).
 *  A distinct param from the claim's own text one: a system can compare the
 *  same claim against a `text` column elsewhere, and the two must not share a
 *  binding. */
function guidClaimParam(member: string): string {
  return `${currentUserParam(member)}__uuid`;
}

/** The fail-closed claim→uuid coercion the self-scope parameter binds through.
 *  A private static on the emitting class rather than an inline
 *  `Guid.TryParse(…, out var g)`: the same parameter is bound in SEVERAL
 *  statements of one method (a paged find binds it in both the COUNT and the
 *  PAGE object), and a declaration expression repeated in one scope is CS0128. */
const CLAIM_GUID_HELPER =
  "    private static Guid? __ClaimGuid(string? __text) => " +
  "Guid.TryParse(__text, out var __parsed) ? __parsed : (Guid?)null;";

/** `CLAIM_GUID_HELPER` when any of `refs` binds through it, else nothing. */
export function claimGuidHelperLines(refs: readonly FilterPrincipalRef[]): string[] {
  return refs.some((r) => r.needsGuidParse) ? ["", CLAIM_GUID_HELPER] : [];
}

/** A `currentUser.<claim>` reference found in a filter / find / retrieval
 *  predicate: the Dapper param name it lowers to (`__cu_<claim>`) and the
 *  principal claim property (PascalCased) read to bind it.  The accessor BASE
 *  is chosen at the binding site — the ambient
 *  `RequestContext.Current!.CurrentUser!` for queries with no principal param
 *  (GetById / FindManyByIds / retrievals), or the `currentUser` method
 *  parameter the shared repository interface adds to a `currentUser`-referencing
 *  find. */
export interface FilterPrincipalRef {
  param: string; // `__cu_tenantId`
  claimProp: string; // `TenantId`
  /** How to spell the bound VALUE from the principal accessor `base`.  Omitted
   *  for the ordinary `currentUser.<claim>` reference (`base.ClaimProp`); an
   *  id-typed claim, a principal term and the registry self-scope bind DERIVED
   *  values, which are expressions rather than property reads. */
  valueExpr?: (base: string) => string;
  /** This ref binds through the `__ClaimGuid` helper, so the emitting class
   *  must carry it (`claimGuidHelperLines`). */
  needsGuidParse?: true;
}

/** `${param} = ${base}.${claimProp}` fields for a `new { … }` / DynamicParameters. */
export function principalFields(refs: readonly FilterPrincipalRef[], base: string): string[] {
  return refs.map((r) => `${r.param} = ${principalValue(r, base)}`);
}

/** The C# value one principal ref binds, read off the accessor `base`. */
function principalValue(r: FilterPrincipalRef, base: string): string {
  return r.valueExpr ? r.valueExpr(base) : `${base}.${r.claimProp}`;
}

/** Collect the distinct `currentUser.<claim>` references across the given
 *  predicates (deduped by claim), so the repository can bind each
 *  `@__cu_<claim>` param from the principal on every SELECT.
 *
 *  Rides `walkExprDeep` rather than a hand-rolled recursion: the hand-rolled
 *  traversal must reach a principal reference nested anywhere (a `match` arm,
 *  a list literal), or its parameter goes unbound. */
export function collectFilterPrincipalRefs(
  given: readonly ExprIR[],
  /** The context's aggregates: an `exists` subquery binds the principal its
   *  quantified aggregate's read scope reads, too. */
  pool: AggPool = [],
): FilterPrincipalRef[] {
  const filters = withExistsScopes(given, pool);
  const byParam = new Map<string, FilterPrincipalRef>();
  const add = (ref: FilterPrincipalRef): void => {
    if (!byParam.has(ref.param)) byParam.set(ref.param, ref);
  };
  const addClaim = (member: string, type?: TypeIR): void => {
    const claimProp = N.prop(member);
    // A principal list of typed ids binds as the raw uuid array.
    if (type && isRefCollectionType(type)) {
      add({
        param: currentUserParam(member),
        claimProp,
        valueExpr: (base) =>
          `System.Linq.Enumerable.ToArray(System.Linq.Enumerable.Select(${base}.${claimProp}, __id => __id.Value))`,
      });
      return;
    }
    // An id-typed claim is the strongly-typed id struct on `User`, which Dapper
    // has no handler for ("cannot be used as a parameter value") — bind its
    // wrapped `.Value`, exactly as an id-typed find parameter does.
    const inner = type ? stripOptional(type) : undefined;
    if (inner?.kind === "id") {
      const nav = type?.kind === "optional" ? "?." : ".";
      add({
        param: currentUserParam(member),
        claimProp,
        valueExpr: (base) => `${base}.${claimProp}${nav}Value`,
      });
      return;
    }
    add({ param: currentUserParam(member), claimProp });
  };
  // Claim ACCESSES a parent node has already bound under a different parameter.
  // `walkExprDeep` visits the parent first and then descends regardless of what
  // the visitor did, so without this the self-scope comparison's claim operand
  // is reached a second time by the generic `member` arm and binds its plain
  // TEXT param too — a parameter the rendered SQL no longer names, which is the
  // F2-ADP-9 defect shape (SQL and its bindings disagreeing) in the other
  // direction.
  const consumed = new Set<ExprIR>();
  const unparen = (x: ExprIR): ExprIR => (x.kind === "paren" ? unparen(x.inner) : x);
  for (const f of filters)
    walkExprDeep(f, (e) => {
      // A principal term binds one C# boolean (see `whereToSql`); its claim
      // operands are read inside that value, not bound as `@__cu_<claim>`.
      const pt = principalTerm(e);
      if (pt) {
        if (e.kind === "binary" || e.kind === "paren") {
          walkExprDeep(e, (x) => {
            if (x !== e) consumed.add(x);
          });
        }
        add({
          param: principalTermParam(pt),
          claimProp: "",
          valueExpr: (base) => principalTermValue(pt, base),
        });
        return;
      }
      if (
        e.kind === "member" &&
        e.receiver.kind === "ref" &&
        e.receiver.refKind === "current-user"
      ) {
        if (!consumed.has(e)) addClaim(e.member, e.memberType);
        return;
      }
      // The registry self-scope comparison binds a uuid-typed parameter parsed
      // from the claim, NOT the claim's own text param (see `whereToSql`).
      const selfScope = guidFromStringSelfScope(e);
      if (selfScope) {
        const prop = N.prop(selfScope.claim);
        if (e.kind === "binary") consumed.add(unparen(selfScope.idOnLeft ? e.right : e.left));
        add({
          param: guidClaimParam(selfScope.claim),
          claimProp: prop,
          valueExpr: (base) => `__ClaimGuid(${base}.${prop})`,
          needsGuidParse: true,
        });
        return;
      }
    });
  return [...byParam.values()];
}

/** The C# boolean a principal term binds, read off the accessor `base`. */
function principalTermValue(pt: PrincipalTerm, base: string): string {
  const test = renderPrincipalTest(pt, {
    claim: (field) => `${base}.${N.prop(field)}`,
    value: (v) => renderCsExpr(v),
    isNull: (x) => `${x} == null`,
    isNotNull: (x) => `${x} != null`,
    eq: (l, r) => `${l} == ${r}`,
    ne: (l, r) => `${l} != ${r}`,
  });
  if (test === null) return refuseOutOfVocabulary("sql-dapper", "principal term in filter");
  return `(${test})`;
}

/** What a principal term tests, as words: `RoleIsManager`, `RegionIsNotNull`. */
function principalTermWords(pt: PrincipalTerm): string {
  const word = (o: PrincipalOperand): string => {
    if (o.kind === "claim") return N.prop(o.field);
    if (o.kind === "null") return "Null";
    const text = o.expr.kind === "literal" ? o.expr.value : renderCsExpr(o.expr);
    const last = text.split(".").at(-1)!;
    return last
      .split(/[^A-Za-z0-9]+/)
      .map(upperFirst)
      .join("");
  };
  const [subject, object] = pt.left.kind === "claim" ? [pt.left, pt.right] : [pt.right, pt.left];
  return `${word(subject)}${pt.op === "==" ? "Is" : "IsNot"}${word(object)}`;
}

/** The Dapper parameter a principal term binds.  Derived from the term's own
 *  text, so the SQL renderer and the binding collector name it identically
 *  and two references to the same term share one parameter.  The leading words
 *  say what it tests, and `spellCsSqlParams` keeps them alone. */
function principalTermParam(pt: PrincipalTerm): string {
  const text = principalTermValue(pt, "u");
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `__pt_${principalTermWords(pt)}__${h.toString(16).padStart(8, "0")}`;
}

/** Dedup principal refs by param name (a claim referenced by both a capability
 *  filter and a find's own predicate binds one parameter). */
function dedupPrincipalRefs(refs: readonly FilterPrincipalRef[]): FilterPrincipalRef[] {
  return [...new Map(refs.map((r) => [r.param, r])).values()];
}

/** Find/method parameter list.  A `currentUser`-referencing find carries a
 *  trailing `User currentUser` parameter (after any page args, before the
 *  CancellationToken) — the SAME position the shared `I<Agg>Repository`
 *  interface renders (`renderParamsWithCt`), so the Dapper impl matches it. */
function renderParams(params: ParamIR[], extra: readonly string[] = [], usesUser = false): string {
  const ps = params.map((p) => `${renderCsType(p.type)} ${N.binding(p.name)}`);
  return [
    ...ps,
    ...extra,
    ...(usesUser ? ["User currentUser"] : []),
    `CancellationToken ${csReadOwnParams(params.map((p) => p.name)).ct} = default`,
  ].join(", ");
}

/** The SQL placeholders a read binds beside its declared `params` (`@take`,
 *  `@skip`), each numbered past a parameter of that name.  Npgsql matches a
 *  placeholder without regard to case. */
function sqlPlaceholders(params: readonly ParamIR[]): (word: string) => string {
  const taken = new Set(params.map((p) => p.name.toLowerCase()));
  return (word) => {
    let name = word;
    for (let k = 2; taken.has(name); k++) name = `${word}${k}`;
    return name;
  };
}

/** The Dapper audit staging seam (audit-and-logging.md).
 *
 *  The command handlers stage an `AuditRecord` for an audited aggregate
 *  REGARDLESS of its persistence shape, so every Dapper repository emitter —
 *  relational, document AND event-sourced — has to drain that buffer.  Wiring
 *  only the relational one is what made document- and event-sourced-shaped
 *  audited aggregates compile clean and then silently drop their audit rows;
 *  this seam exists so the three emitters cannot drift apart again.
 *
 *  The drain runs on the repository's OPEN transaction, so the audit rows and
 *  the state change commit or roll back together — the Dapper mirror of the EF
 *  writer's `_db.AuditRecords.Add` riding the shared `SaveChangesAsync`.
 *  `before`/`after` arrive as already-serialized JSON strings (the handler
 *  serializes the wire snapshots), so they CAST to jsonb.
 *
 *  `begin`/`commit` are supplied for the emitters whose save/delete paths are
 *  otherwise a single un-transacted statement (document, event-sourced); the
 *  relational path already opens `__tx` unconditionally in `SaveAsync` and uses
 *  only `flush` there. */
function dapperAuditSeam(
  agg: EnrichedAggregateIR,
  ns?: string,
): {
  on: boolean;
  usingLine: string | null;
  field: string | null;
  ctorParam: string;
  ctorAssign: string | null;
  txArg: string;
  begin: string | null;
  flush: string[];
  commit: string | null;
} {
  const on = aggHasAuditedTarget(agg);
  return {
    on,
    usingLine: on && ns ? `using ${ns}.${ROLE_ROOT.Application}.Common;` : null,
    field: on ? "    private readonly IAuditWriter _audit;" : null,
    ctorParam: on ? ", IAuditWriter audit" : "",
    ctorAssign: on ? "        _audit = audit;" : null,
    txArg: on ? "transaction: __tx, " : "",
    begin: on ? `        ${DAPPER_BEGIN_TX}` : null,
    flush: on
      ? [
          "        foreach (var __ar in _audit.Drain())",
          "        {",
          "            // `Before`/`After` bind as `JsonNode?` on the POCO (uniform with the",
          "            // other four backends); Dapper has no jsonb parameter for a node, so",
          "            // they go over the wire as text and are CAST back — the same shape",
          "            // `actor` already uses.",
          `            await conn.ExecuteAsync(new CommandDefinition("INSERT INTO audit_records (audit_id, operation_id, action, target_type, target_id, actor, before, after, at, status, correlation_id, scope_id, parent_id) VALUES (@audit_id, @operation_id, @action, @target_type, @target_id, CAST(@actor AS jsonb), CAST(@before AS jsonb), CAST(@after AS jsonb), @at, @status, @correlation_id, @scope_id, @parent_id)", new { audit_id = __ar.AuditId, operation_id = __ar.OperationId, action = __ar.Action, target_type = __ar.TargetType, target_id = __ar.TargetId, actor = __ar.Actor, before = __ar.Before?.ToJsonString(), after = __ar.After?.ToJsonString(), at = __ar.At, status = __ar.Status, correlation_id = __ar.CorrelationId, scope_id = __ar.ScopeId, parent_id = __ar.ParentId }, transaction: __tx, cancellationToken: cancellationToken));`,
          "        }",
        ]
      : [],
    commit: on ? `        ${DAPPER_COMMIT_TX}` : null,
  };
}

// ---------------------------------------------------------------------------
// Per-aggregate Dapper repository.
// ---------------------------------------------------------------------------

export function renderDapperRepository(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ns: string,
  retrievals: RetrievalIR[] = [],
  /** The request principal's id property (PascalCased, e.g. `Id`) — present
   *  when the deployable carries auth.  A bare `currentUser` stamp value
   *  (`createdBy := currentUser`) resolves to `RequestContext.Current!.CurrentUser!.<actorIdProp>`,
   *  mirroring the EF AuditableInterceptor.  Undefined ⇒ no principal stamp
   *  reaches this emitter (rejected upstream by loom.stamp-principal-without-auth). */
  actorIdProp?: string,
  /** shape: embedded: each containment folds into one JSONB column (serialised
   *  part snapshots) instead of a child table.  Adds the STJ `__json` options
   *  field the containment (de)serialisation uses. */
  embedded = false,
  /** TPH (`sharedTable`) concrete: the aggregate persists to the shared table
   *  named for `baseName`, discriminated by a `kind` column carrying
   *  `discriminator` (this concrete's name).  Every SELECT splices `kind = '…'`
   *  into its WHERE; every INSERT writes the `kind` literal; the id class is the
   *  shared `<Base>Id` (this concrete declares no id of its own).  Undefined for
   *  a standalone aggregate / TPC concrete (byte-identical off this path). */
  tph?: { baseName: string; discriminator: string },
  /** The aggregate's context pool — the read-scope fact resolves the `extends`
   *  chain through it.  Defaults to the aggregate alone (a standalone one). */
  pool: readonly EnrichedAggregateIR[] = [agg],
  /** The value objects in scope — a stored value object is its leaf columns. */
  vos: ValueObjectScope = { enums: [], valueObjects: [] },
): string {
  // BCL type-name collision (#3024) — the dapper adapter is a SECOND repository
  // emitter beside the EF one, with its own using block and its own non-generic
  // async returns, so it needs the same two halves: alias every colliding name
  // reached through `using <ns>.Domain.<Plural>;` (general), and qualify the
  // non-generic `Task` returns (only when a type named `Task` is in scope, since
  // that is the one colliding name used as a return type here). Both no-ops
  // without a collision, so dapper output stays byte-identical.
  const bclTask = csTaskType(taskInScopeOfAggregate(agg));
  const domainAliases = collidingNamesOfAggregate(agg).map(
    (n) => `using ${n} = ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}.${n};`,
  );
  const idClass = tph ? `${tph.baseName}Id` : `${agg.name}Id`;
  const table = sqlIdent(aggregateTableName(agg, pool));
  const sqlCtx: WhereSqlCtx = { agg, table, pool };
  // The read scope: ONE generated `<Agg>Scope` helper holds the `kind` scope and
  // every capability / tenancy / deny predicate; each statement below splices a
  // member of it (see dapper-scope.ts).
  const scope = buildDapperScope(agg, pool, (e) => whereToSql(e, sqlCtx));
  const cols = columnsOf(agg, vos, embedded, idClass);
  const colList = cols.map((c) => selectItem(c, table)).join(", ");
  // A value-object collection is written to its child table, not the row.
  const rowCols = rowColumns(cols);
  const insertVals = rowCols.map((c) => `@${c.col}${c.cast}`).join(", ");
  // TPH INSERT splices the `kind` discriminator literal right after `id` (the
  // SELECT `colList` stays discriminator-free — the discriminator lives in the
  // spliced WHERE filter, not the projected columns).
  const insertColList = tph
    ? [sqlIdent(rowCols[0]!.col), "kind", ...rowCols.slice(1).map((c) => sqlIdent(c.col))].join(
        ", ",
      )
    : rowCols.map((c) => sqlIdent(c.col)).join(", ");
  const kindLiteral = tph ? scope.kindLiteral : "";
  // Lifecycle stamps (`stamp onCreate/onUpdate { field: expr }` →
  // `contextStamps`).  EF applies these via SaveChangesInterceptor (writing the
  // stamped column through EF metadata, so the entity's `{ get; private set; }`
  // is honoured).  The Dapper repository can't mutate those private setters, so
  // it computes each stamp value into a local and BINDS it as a parameter of
  // the one upsert statement:
  //   - an onCreate assignment binds the INSERT value of its column; a column
  //     only onCreate writes is EXCLUDED from the ON CONFLICT UPDATE SET, so an
  //     existing row keeps its original value.
  //   - an onUpdate assignment binds a separate `Upd_<col>` parameter the
  //     ON CONFLICT UPDATE SET reads; the INSERT value of a column only onUpdate
  //     writes stays the aggregate's own value.
  // Neither mutates the in-memory aggregate (its stamped fields are private-set;
  // the crud update handler returns Unit, so no in-memory projection needs it).
  const stampRules = agg.contextStamps ?? [];
  const onCreateStamps = stampRules
    .filter((r) => stampEventsFor("insert").includes(r.event))
    .flatMap((r) => r.assignments);
  const onUpdateStamps = stampRules
    .filter((r) => stampEventsFor("update").includes(r.event))
    .flatMap((r) => r.assignments);
  const onCreateCols = new Set(onCreateStamps.map((a) => snake(a.field)));
  const onUpdateCols = new Set(onUpdateStamps.map((a) => snake(a.field)));
  const createLocal = (col: string): string => `__create_${col}`;
  const updateLocal = (col: string): string => `__stamp_${col}`;
  const updateParam = (col: string): string => `upd_${col}`;
  /** The ON CONFLICT SET entry of a row column, or null when the update leaves
   *  the column at its on-disk value. */
  const setEntry = (c: { col: string; cast: string }): string | null => {
    if (onUpdateCols.has(c.col)) return `${sqlIdent(c.col)} = @${updateParam(c.col)}${c.cast}`;
    if (onCreateCols.has(c.col)) return null;
    return `${sqlIdent(c.col)} = excluded.${sqlIdent(c.col)}`;
  };
  const upsertSet = rowCols
    .filter((c) => c.col !== "id")
    .map(setEntry)
    .filter((e): e is string => e !== null)
    .join(", ");
  const stampParam = (col: string): string | null =>
    onCreateCols.has(col) ? createLocal(col) : null;
  const saveParams = [
    ...rowCols.map((c) => `${N.field(c.col)} = ${stampParam(c.col) ?? c.save}`),
    ...rowCols
      .filter((c) => onUpdateCols.has(c.col))
      .map((c) => `${N.field(updateParam(c.col))} = ${updateLocal(c.col)}`),
  ].join(", ");
  // A stamp value referencing the request principal resolves through the same
  // ambient accessor the EF AuditableInterceptor uses: `currentUser.<claim>` →
  // `RequestContext.Current!.CurrentUser!.<Claim>` (via `currentUserExpr`), and
  // a bare `currentUser` → the principal's id (`.<actorIdProp>`), the .NET
  // analogue of Java's `currentUser.id()`.  Non-principal stamps (`now()`) are
  // byte-identical (the ctx just carries an unused accessor).
  const renderStampValue = (value: ExprIR): string =>
    value.kind === "ref" && value.refKind === "current-user" && actorIdProp
      ? `${AMBIENT_CURRENT_USER}.${actorIdProp}`
      : renderCsExpr(value, {
          thisName: "aggregate",
          ...(actorIdProp ? { currentUserExpr: AMBIENT_CURRENT_USER } : {}),
        });
  const stampLines: string[] = [
    ...onCreateStamps.map(
      (a) => `        var ${createLocal(snake(a.field))} = ${renderStampValue(a.value)};`,
    ),
    ...onUpdateStamps.map(
      (a) => `        var ${updateLocal(snake(a.field))} = ${renderStampValue(a.value)};`,
    ),
  ];

  // Optimistic concurrency (`versioned`, default-on): the guarded upsert seeds
  // `version = 1` on INSERT and, on ON CONFLICT, bumps `version = version + 1`
  // ONLY when the row's current version matches the expected version (the
  // client's `If-Match`, or the loaded aggregate's own version) — a CAS in the
  // conflict branch's `WHERE`.  A stale row / stale precondition makes the
  // UPDATE match zero rows, so `RETURNING version` yields no row and we throw
  // `ConcurrencyConflictException` (→ 409 via DomainExceptionFilter's Dapper
  // arm) — the persistence-neutral mirror of EF's `IsConcurrencyToken()` +
  // `DbUpdateConcurrencyException`.  The expected version is read from the
  // ambient RequestContext (populated from `If-Match` by
  // RequestContextMiddleware — persistence-independent), EXACTLY as the EF
  // repository threads it, so the port signature `SaveAsync(agg, ct)` is
  // unchanged.  A non-versioned aggregate keeps the blind upsert below
  // (byte-identical).
  const versioned = rowVersionGuarded(agg);
  const versionCol = ROW_VERSION_COLUMN;
  const upsertSetNoVersion = rowCols
    .filter((c) => c.col !== "id" && c.col !== versionCol)
    .map(setEntry)
    .filter((e): e is string => e !== null)
    .join(", ");
  const versionedInsertVals = rowCols
    .map((c) => (c.col === versionCol ? "1" : `@${c.col}${c.cast}`))
    .join(", ");
  // TPH INSERT VALUES: the `kind` literal follows the `id` value (matching
  // `insertColList`).  Off the TPH path these equal `insertVals` /
  // `versionedInsertVals` (byte-identical).
  const insertValsTph = tph
    ? [
        `@${rowCols[0]!.col}${rowCols[0]!.cast}`,
        kindLiteral,
        ...rowCols.slice(1).map((c) => `@${c.col}${c.cast}`),
      ].join(", ")
    : insertVals;
  const versionedInsertValsTph = tph
    ? [
        `@${rowCols[0]!.col}${rowCols[0]!.cast}`,
        kindLiteral,
        ...rowCols.slice(1).map((c) => (c.col === versionCol ? "1" : `@${c.col}${c.cast}`)),
      ].join(", ")
    : versionedInsertVals;
  const versionedSetClause = upsertSetNoVersion
    ? `${upsertSetNoVersion}, ${versionCol} = ${table}.${versionCol} + 1`
    : `${versionCol} = ${table}.${versionCol} + 1`;
  // SaveAsync writes the root upsert, join-table replaces, containment-tree
  // replaces, and the provenance flush as ONE unit of work: a crash between the
  // full-list-replace DELETE and its re-INSERT would otherwise permanently lose
  // an aggregate's children/associations (autocommit).  The EF path is atomic
  // via SaveChanges and the Hono path via `db.transaction`; this matches them.
  // `transaction: __tx` is threaded into every save-path CommandDefinition, and
  // the body commits before dispatching events (see renderRelationalRepository).
  // Inside a `transactional` workflow the lease ENLISTS instead: `__tx` is the
  // unit of work's transaction and the commit is a no-op, so the save is only
  // durable once the whole workflow commits (dapper-session.ts).
  // Reference admission (ref-admission.ts): each probed target is counted under
  // its own `<Target>Scope` — the restrictions its reads carry.
  const admissionScopes = new Map(
    admittedReferences(agg, pool).map((ref) => {
      const target = pool.find((a) => a.name === ref.target)!;
      const targetTable = sqlIdent(aggregateTableName(target, pool));
      return [
        ref.target,
        buildDapperScope(target, pool, (e) =>
          whereToSql(e, { agg: target, table: targetTable, pool }),
        ),
      ] as const;
    }),
  );
  const admissionLines = dapperRefAdmissionLines(agg, pool, (ref, target) => {
    const targetScope = admissionScopes.get(ref.target)!;
    const targetTable = sqlIdent(aggregateTableName(target, pool));
    return {
      sqlExpr: csSqlLiteral(
        `SELECT COUNT(*) FROM ${targetTable} WHERE id = ANY(@ids)${targetScope.andScope(true)}`,
      ),
      fields: principalFields(
        collectFilterPrincipalRefs(targetScope.keptExprs(), pool),
        AMBIENT_CURRENT_USER,
      ),
    };
  });
  // Save-time preconditions (the plan fact, `ir/plan/save-preconditions.ts`):
  // the ON CONFLICT branch updates the stored row only where the predicate
  // holds, so the check is atomic with the write.  `persisted.<field>` is the
  // stored column; a bare field binds the aggregate's value, which the stamp
  // locals above never replace (they bind the column parameters instead), so it
  // is the value BEFORE `stamp onUpdate`.  An insert is never guarded; a row the
  // predicate refuses yields no `RETURNING` row and answers the declared error.
  const preconditionHost = (writer: string): SavePreconditionHost => ({
    stored: (field) => `${table}.${sqlIdent(storedColumnName(field))}`,
    writer,
    token: "__expected",
  });
  const updateGuard = savePreconditionSql(agg, "update", preconditionHost("aggregate"));
  /** `, __pre0 = …, __pre1 = …` appended inside a `new { … }` that already has fields. */
  const guardParams = (g: SavePreconditionSql): string =>
    g.binds.map((b, i) => `, __pre${i} = ${b}`).join("");
  const guardSql = (g: SavePreconditionSql): string => spellBinds(g, (i) => `@__pre${i}`);
  const expectedLine = (writer: string): string[] => {
    const token = tokenExpectedExpr(agg, writer);
    return token ? [`        var __expected = ${token};`] : [];
  };
  const guardedSaveLines = updateGuard
    ? [
        `        ${dapperOpenConn(ns)}`,
        `        ${DAPPER_BEGIN_TX}`,
        ...admissionLines,
        ...expectedLine("aggregate"),
        `        var __written = await conn.ExecuteScalarAsync<object?>(new CommandDefinition(${csSqlLiteral(`INSERT INTO ${table} (${insertColList}) VALUES (${insertValsTph}) ON CONFLICT (id) DO UPDATE SET ${upsertSet} WHERE ${tph ? `${scope.writeKindOn(table)} AND ` : ""}(${guardSql(updateGuard)}) RETURNING id`)}, new { ${saveParams}${guardParams(updateGuard)} }, transaction: __tx, cancellationToken: cancellationToken));`,
        "        if (__written is null)",
        "        {",
        ...failureLines(
          agg,
          "update",
          "aggregate.Id.Value",
          "            ",
          preconditionHost("aggregate"),
          (g) =>
            `await conn.ExecuteScalarAsync<bool>(new CommandDefinition(${csSqlLiteral(`SELECT EXISTS (SELECT 1 FROM ${table} WHERE id = @id AND (${guardSql(g)}))`)}, new { id = aggregate.Id.Value${guardParams(g)} }, transaction: __tx, cancellationToken: cancellationToken))`,
        ),
        "        }",
        ...valueCollectionSync(cols, "aggregate.Id.Value", "        "),
      ]
    : null;
  const saveUpsertLines = guardedSaveLines
    ? guardedSaveLines
    : versioned
      ? [
          `        ${dapperOpenConn(ns)}`,
          `        ${DAPPER_BEGIN_TX}`,
          ...admissionLines,
          `        var __expected = expectedVersion ?? aggregate.${ROW_VERSION_PASCAL};`,
          `        var __written = await conn.ExecuteScalarAsync<int?>(new CommandDefinition(${csSqlLiteral(`INSERT INTO ${table} (${insertColList}) VALUES (${versionedInsertValsTph}) ON CONFLICT (id) DO UPDATE SET ${versionedSetClause} WHERE ${table}.${versionCol} = @ExpectedVersion${tph ? ` AND ${scope.writeKindOn(table)}` : ""} RETURNING ${versionCol}`)}, new { ${saveParams}, ExpectedVersion = __expected }, transaction: __tx, cancellationToken: cancellationToken));`,
          `        if (__written is null) throw new ConcurrencyConflictException("${agg.name}", aggregate.Id.Value);`,
          // The aggregate now carries the version it was stored at, so a response
          // projected after the save reads it, as on the EF path, where the change
          // tracker writes the bumped token back.  `Version` has a private setter,
          // reached through the declaring type's property.
          `        typeof(${agg.name}).GetProperty("${ROW_VERSION_PASCAL}")!.DeclaringType!.GetProperty("${ROW_VERSION_PASCAL}")!.SetValue(aggregate, __written.Value);`,
          ...valueCollectionSync(cols, "aggregate.Id.Value", "        "),
        ]
      : [
          `        ${dapperOpenConn(ns)}`,
          `        ${DAPPER_BEGIN_TX}`,
          ...admissionLines,
          `        await conn.ExecuteAsync(new CommandDefinition(${csSqlLiteral(`INSERT INTO ${table} (${insertColList}) VALUES (${insertValsTph}) ON CONFLICT (id) DO UPDATE SET ${upsertSet}${tph ? ` WHERE ${scope.writeKindOn(table)}` : ""}`)}, new { ${saveParams} }, transaction: __tx, cancellationToken: cancellationToken));`,
          ...valueCollectionSync(cols, "aggregate.Id.Value", "        "),
        ];

  // Capability filters (`filter !this.isDeleted`, `filter this.tenantId ==
  // currentUser.tenantId`) AND into every read (GetById / FindManyByIds /
  // finds / retrievals) — Dapper has no EF HasQueryFilter, so the predicate is
  // spliced into each SELECT's WHERE.  A principal-referencing filter lowers
  // `currentUser.<claim>` to a `@__cu_<claim>` Dapper param bound from the
  // ambient request principal (`filterPrincipalRefs`), threaded into every
  // query's parameter object — the raw-SQL mirror of EF's per-request
  // HasQueryFilter.  A predicate outside the Dapper SQL subset throws here
  // (loud) rather than silently dropping the filter — half-applying a
  // soft-delete/tenant filter would be a correctness hole.
  const capabilityFilters = scope.declaredExprs;
  /** `currentUser.<claim>` refs the SURVIVING capability conjuncts read.
   *
   *  A read that bypasses every principal-bearing filter names no claim in its
   *  SQL, so it must bind none.  Binding them anyway was two bugs at once: an
   *  `@__cu_tenantId` parameter the statement never references, and — the one
   *  that actually 500s — a `RequestContext.Current!.CurrentUser!` dereference
   *  evaluated on a read whose whole point is that it runs without the
   *  principal scope.  `ignoring *` on an unauthenticated call NREs. */
  const filterPrincipalRefsFor = (bypass?: { bypassAll?: boolean; bypassCaps?: string[] }) =>
    collectFilterPrincipalRefs(scope.keptExprs(bypass), pool);
  /** ` AND <scope>` / ` WHERE <scope>` for a read carrying `bypass`: a marker
   *  that `csSqlLiteral` turns into a `<Agg>Scope` member reference.  The TPH
   *  discriminator is never bypassable — a type mapping, not a query filter. */
  const andFilter = (
    existingWhere: boolean,
    bypass?: { bypassAll?: boolean; bypassCaps?: string[] },
  ): string => scope.andScope(existingWhere, bypass);
  // Principal-filter param bindings appended to every SELECT's parameter object
  // (`__cu_tenantId = RequestContext.Current!.CurrentUser!.TenantId`).  Empty
  // for a non-principal (or no) filter, so those SELECTs stay byte-identical.
  // GetById / FindManyByIds have no `currentUser` method param, so they bind
  // from the ambient accessor.
  const filterPrincipalRefs = filterPrincipalRefsFor();
  const princFields = principalFields(filterPrincipalRefs, AMBIENT_CURRENT_USER);
  /** `__ClaimGuid` when ANY predicate this repository renders binds through it
   *  — capability filters, the write scope, a declared find's own `where`, or a
   *  retrieval's.  Taken over the whole superset rather than per-method: the
   *  helper is one private static on the class, and computing it from a subset
   *  is how a find whose predicate is the only self-scope one ends up calling a
   *  method the class never declares (CS0103). */
  const writeGuard = rowScopeWriteGuard(agg);
  const needsClaimGuid = claimGuidHelperLines(
    collectFilterPrincipalRefs(
      [
        ...capabilityFilters,
        ...(writeGuard ? [writeGuard.predicate] : []),
        ...[...admissionScopes.values()].flatMap((s) => s.declaredExprs),
        ...(repo?.finds ?? []).flatMap((f) => (f.filter ? [f.filter] : [])),
        ...retrievals.flatMap((r) => (r.where ? [r.where] : [])),
      ],
      pool,
    ),
  );
  // Comma-prefixed suffix appended inside a `new { … }` that already has fields
  // (GetById / FindManyByIds).
  const princSuffix = princFields.length > 0 ? `, ${princFields.join(", ")}` : "";

  // Command-load path (authorization.md): the write-scope
  // existence pre-guard behind `GetByIdForWriteAsync`, the raw-SQL twin of the
  // EF `AnyAsync(x => x.Id == id && (<scope>))` in `emit/repository.ts`.  EF
  // gets the READ query-filter applied to that `Any` for free; Dapper has no
  // HasQueryFilter, so the read `filterSql` is spliced in explicitly here —
  // without it the write guard would be WIDER than the read scope on this
  // adapter, which is the whole invariant the seam exists to hold.  A row the
  // caller may READ but not WRITE reads as missing → 404 (no existence leak).
  // Principal claims bind from the ambient accessor (re-read per call), and the
  // param set is the UNION of the read filter's and the write scope's claims —
  // a scope claim the read filter never mentions must still be bound.
  const writeScopeSql = writeGuard
    ? (() => {
        try {
          return whereToSql(writeGuard.predicate, sqlCtx);
        } catch {
          throw new Error(
            `dapper: write-scope filter on '${agg.name}' is outside the Dapper SQL subset; ` +
              `use 'persistence: efcore' or simplify the policy.`,
          );
        }
      })()
    : null;
  const writePrincFields = principalFields(
    dedupPrincipalRefs([
      ...filterPrincipalRefs,
      ...collectFilterPrincipalRefs(writeGuard ? [writeGuard.predicate] : [], pool),
    ]),
    AMBIENT_CURRENT_USER,
  );
  const writePrincSuffix = writePrincFields.length > 0 ? `, ${writePrincFields.join(", ")}` : "";
  const writeScopeMethod: string[] = writeScopeSql
    ? [
        `    public async Task<${agg.name}?> GetByIdForWriteAsync(${idClass} id, CancellationToken cancellationToken = default)`,
        "    {",
        `        ${dapperOpenConn(ns)}`,
        `        var __inScope = await conn.ExecuteScalarAsync<bool>(new CommandDefinition(${csSqlLiteral(`SELECT EXISTS (SELECT 1 FROM ${table} WHERE id = @id AND (${writeScopeSql})${andFilter(true)})`)}, new { id = id.Value${writePrincSuffix} }, cancellationToken: cancellationToken));`,
        "        if (!__inScope) return null;",
        "        return await GetByIdAsync(id, cancellationToken);",
        "    }",
        "",
      ]
    : [];

  const mapBody = stateInits(cols, "            ");

  // Reference collections (`X id[]` → AssociationIR, one join table each).
  // `X id[]` is contractually a set (membership only, no order), so the join
  // row is just its composite (owner, target) PK — no payload column.
  // Loads: a private LoadRefsAsync bulk-fills every root's list (ordered by
  // the target FK id for deterministic read-back); GetById funnels its single
  // root through it too.  Saves: full-list replace — DELETE owner rows +
  // re-INSERT (delete+insert is semantically identical for a full-list
  // replace and keeps the SQL trivial).  Deletes: join rows go first (the
  // Dapper schema emits no FK cascade).
  const associations = agg.associations ?? [];
  const hasAssoc = associations.length > 0;
  const loadRefsMethod = hasAssoc
    ? lines(
        `    private static async ${bclTask} LoadRefsAsync(NpgsqlConnection conn, List<${agg.name}> roots, CancellationToken cancellationToken)`,
        "    {",
        "        if (roots.Count == 0) return;",
        "        var __ids = roots.Select(x => x.Id.Value).ToArray();",
        ...associations.flatMap((a) => {
          const ownerCs = idTypes().cs;
          const targetCs = idTypes().cs;
          const prop = N.prop(a.fieldName);
          return [
            `        var __${a.fieldName}Rows = (await conn.QueryAsync<(${ownerCs} owner, ${targetCs} target)>(new CommandDefinition("SELECT ${sqlIdent(a.ownerFk)}, ${sqlIdent(a.targetFk)} FROM ${sqlIdent(a.joinTable)} WHERE ${sqlIdent(a.ownerFk)} = ANY(@ids) ORDER BY ${sqlIdent(a.ownerFk)}, ${sqlIdent(a.targetFk)}", new { ids = __ids }, cancellationToken: cancellationToken))).ToList();`,
            `        var __${a.fieldName}ByOwner = __${a.fieldName}Rows.GroupBy(t => t.owner).ToDictionary(g => g.Key, g => g.Select(t => new ${a.targetAgg}Id(t.target)).ToList());`,
            `        foreach (var __root in roots)`,
            `        {`,
            `            __root.${prop} = __${a.fieldName}ByOwner.TryGetValue(__root.Id.Value, out var __${a.fieldName}List) ? __${a.fieldName}List : new List<${a.targetAgg}Id>();`,
            `        }`,
          ];
        }),
        "    }",
      )
    : "";
  const assocSaveLines = associations.flatMap((a) => {
    const prop = N.prop(a.fieldName);
    return [
      `        await conn.ExecuteAsync(new CommandDefinition("DELETE FROM ${sqlIdent(a.joinTable)} WHERE ${sqlIdent(a.ownerFk)} = @id", new { id = aggregate.Id.Value }, transaction: __tx, cancellationToken: cancellationToken));`,
      `        foreach (var __t in aggregate.${prop})`,
      "        {",
      `            await conn.ExecuteAsync(new CommandDefinition("INSERT INTO ${sqlIdent(a.joinTable)} (${sqlIdent(a.ownerFk)}, ${sqlIdent(a.targetFk)}) VALUES (@o, @t)", new { o = aggregate.Id.Value, t = __t.Value }, transaction: __tx, cancellationToken: cancellationToken));`,
      "        }",
    ];
  });
  // Nested entity parts (`contains lineItems: LineItem[]`).  Reads funnel every
  // root through `HydrateAsync` (loads each child table + reconstructs the root
  // with its children in State); saves full-list-replace each child table;
  // deletes cascade the children first.  `hasContains` and reference-collection
  // associations COMPOSE: when both are present a read hydrates the
  // child tables first, then `LoadRefsAsync` post-sets the writable
  // ref-collection list on the reconstructed roots (the two hydrate passes run
  // in sequence — columnsOf excludes the assoc field, so HydrateAsync's
  // `_Create(State)` leaves it defaulted for LoadRefsAsync to fill).
  // Relational: containments are child tables (partChildrenOf).  Embedded folds
  // each into a JSONB column instead (added to `cols` above), so no child
  // tables / HydrateAsync — the flat `Map` hydrates from the containment columns.
  // A TPH concrete's contained parts hang off the SHARED base row, so the
  // top-level FK targets the base table (`tph.baseName`) rather than the
  // concrete (which owns no table) — EF's TPT-via-contains.  Off the TPH path
  // this is `agg.name` (byte-identical).
  const partChildren = embedded ? [] : partChildrenOf(agg, vos, tph ? tph.baseName : agg.name);
  const hasContains = partChildren.length > 0;
  // Insert one part row + recurse into its own contained parts, FK'ing each
  // grandchild to THIS part's row (`ownerIdExpr` / `ownerAccessor` walk the
  // in-memory object graph).  A leaf part emits just the loop + INSERT — the
  // exact single-level shape the pre-recursion emitter produced.
  const saveInsert = (pc: PartChild, ownerIdExpr: string, ownerAccessor: string): string[] => {
    const partRowCols = rowColumns(pc.fieldCols);
    const insertCols = [
      "id",
      sqlIdent(pc.parentFk),
      ...partRowCols.map((c) => sqlIdent(c.col)),
    ].join(", ");
    const insertVals = [
      "@id",
      "@" + pc.parentFk,
      ...partRowCols.map((c) => `@${c.col}${c.cast}`),
    ].join(", ");
    const insertParams = [
      `id = ${pc.childVar}.Id.Value`,
      `${pc.parentFk} = ${ownerIdExpr}`,
      ...partRowCols.map((c) => `${N.field(c.col)} = ${c.save}`),
    ].join(", ");
    const iter = pc.cont.collection
      ? `        foreach (var ${pc.childVar} in ${ownerAccessor})`
      : `        if (${ownerAccessor} is { } ${pc.childVar})`;
    return [
      iter,
      "        {",
      `            await conn.ExecuteAsync(new CommandDefinition("INSERT INTO ${sqlIdent(pc.table)} (${insertCols}) VALUES (${insertVals})", new { ${insertParams} }, transaction: __tx, cancellationToken: cancellationToken));`,
      ...valueCollectionSync(pc.fieldCols, `${pc.childVar}.Id.Value`, "            "),
      ...pc.children.flatMap((gc) =>
        saveInsert(gc, `${pc.childVar}.Id.Value`, `${pc.childVar}.${N.prop(gc.cont.name)}`),
      ),
      "        }",
    ];
  };
  // Full-list replace per root containment: delete the owner's rows (ON DELETE
  // CASCADE clears any grandchildren) then re-insert the whole subtree.
  const containSaveLines = partChildren.flatMap((pc) => [
    `        await conn.ExecuteAsync(new CommandDefinition("DELETE FROM ${sqlIdent(pc.table)} WHERE ${sqlIdent(pc.parentFk)} = @id", new { id = aggregate.Id.Value }, transaction: __tx, cancellationToken: cancellationToken));`,
    ...saveInsert(pc, "aggregate.Id.Value", `aggregate.${N.prop(pc.cont.name)}`),
  ]);
  // DeleteAsync is TRANSACTIONAL whenever it issues more than one statement, or
  // when the aggregate is audited.
  //
  //   - multi-statement: a `contains`/`X id[]` aggregate deletes its child and
  //     join tables before the root.  Autocommitting those separately means a
  //     crash mid-delete leaves the root alive with its children already gone —
  //     the same data-loss class `SaveAsync` was made transactional for
  //     (https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/repo-code-review-2026-07.md T3), which fixed the save path
  //     and left the delete path behind.
  //   - audited: the handler stages the audit row before calling in, and it has
  //     to commit with the delete or roll back with it.
  //
  // A single-statement delete (no children, no associations, not audited) keeps
  // the transaction-free emit byte-identical.
  const delMultiStatement = associations.length > 0 || partChildren.length > 0;
  const delTx = aggHasAuditedTarget(agg) || delMultiStatement ? "transaction: __tx, " : "";
  const assocDeleteLines = associations.map(
    (a) =>
      `        await conn.ExecuteAsync(new CommandDefinition("DELETE FROM ${sqlIdent(a.joinTable)} WHERE ${sqlIdent(a.ownerFk)} = @id", new { id = aggregate.Id.Value }, ${delTx}cancellationToken: cancellationToken));`,
  );
  // Delete only the root-level child tables by owner id; their FK ON DELETE
  // CASCADE removes every nested grandchild row.
  const containDeleteLines = partChildren.map(
    (pc) =>
      `        await conn.ExecuteAsync(new CommandDefinition("DELETE FROM ${sqlIdent(pc.table)} WHERE ${sqlIdent(pc.parentFk)} = @id", new { id = aggregate.Id.Value }, ${delTx}cancellationToken: cancellationToken));`,
  );
  const containMembers = hasContains ? containmentMembers(agg, vos, partChildren, idClass) : [];

  // Provenance flush (provenance.md): drain the per-write lineage buffer and
  // append one `provenance_records` row per write, on the SAME connection as
  // the aggregate upsert (the .NET Dapper mirror of the EF repository's
  // transactional `DrainProv()` staging).  Empty when the aggregate has no
  // provenanced fields (byte-identical to the pre-provenance emit).
  const provFlushLines = agg.fields.some((f) => f.provenanced)
    ? [
        "        foreach (var __lin in aggregate.DrainProv())",
        "        {",
        `            await conn.ExecuteAsync(new CommandDefinition("INSERT INTO provenance_records (trace_id, snapshot_id, target_type, field, inputs, computed_value, at, correlation_id, scope_id, actor_id, parent_id) VALUES (@trace_id, @snapshot_id, @target_type, @field, CAST(@inputs AS jsonb), CAST(@computed_value AS jsonb), @at, @correlation_id, @scope_id, @actor_id, @parent_id)", new { trace_id = Guid.NewGuid().ToString(), snapshot_id = __lin.SnapshotId, target_type = __lin.Target.Type, field = __lin.Target.Field, inputs = System.Text.Json.JsonSerializer.Serialize(__lin.Inputs, ProvJson.Options), computed_value = System.Text.Json.JsonSerializer.Serialize(__lin.ComputedValue, ProvJson.Options), at = ${CS_NAME.DateTime}.UtcNow, correlation_id = ${CS_NAME.RequestContext}.Current?.CorrelationId, scope_id = ${CS_NAME.RequestContext}.Current?.ScopeId, actor_id = ${CS_NAME.RequestContext}.Current?.ActorId, parent_id = ${CS_NAME.RequestContext}.Current?.ParentId }, transaction: __tx, cancellationToken: cancellationToken));`,
        "        }",
      ]
    : [];

  const auditFlushLines = dapperAuditSeam(agg).flush;

  // A `currentUser`-referencing find takes a `User currentUser` param (named
  // type ⇒ needs `using <ns>.Auth`).  Principal stamps/filters use only the
  // ambient `RequestContext.Current!.CurrentUser!` member access (no type name),
  // so they don't.
  const anyFindUsesUser = (repo?.finds ?? []).some((raw) =>
    findUsesCurrentUser(domainFindShape(raw, agg.name)),
  );
  const findMethods = (repo?.finds ?? []).map((raw) => {
    const f = domainFindShape(raw, agg.name);
    const name = csFindMethodName(f.name);
    const ret = renderCsType(f.returnType);
    const isList = f.returnType.kind === "array";
    // The method's own locals step aside (`__`-prefixed) only when a declared
    // param is spelled the same — the param keeps its name, so the `@<name>`
    // SQL placeholder and the anon-object member still agree (CS0136 otherwise).
    const L = csLocalNamer(
      f.params.map((p) => p.name),
      DAPPER_FIND_LOCALS,
    );
    const { ct } = csReadOwnParams(f.params.map((p) => p.name));
    // Id-typed params bind their wrapped `.Value` (Dapper has no handler for
    // the strongly-typed id struct); ENUM-typed params bind `.ToString()`;
    // scalars bind directly.
    //
    // The enum arm is not symmetry for its own sake — without it the find 500s.
    // An enum column is `text` on every backend (`columnFor` above declares
    // `sql: "text"` and saves `${acc}.ToString()`), but Dapper's default handler
    // maps a C# enum PARAMETER to its integer ordinal, so the predicate reaches
    // Postgres as `WHERE status = 1` against a text column — `operator does not
    // exist: text = integer`, a 500 at the route.  The SAVE path in this same
    // file spells `.ToString()` for the same reason.
    const placeholder = sqlPlaceholders(f.params);
    const paramFields = f.params.map((p) => {
      const pt = p.type.kind === "optional" ? p.type.inner : p.type;
      // The anon-object member name stays the DECLARED name (Dapper binds it to
      // the `@<name>` SQL parameter); the verbatim `@` prefix is only the C#
      // identifier escape, so both halves take it (F2-ADP-7).
      const n = N.binding(p.name);
      if (pt.kind === "id")
        return p.type.kind === "optional" ? `${n} = ${n}?.Value` : `${n} = ${n}.Value`;
      if (pt.kind === "enum") {
        return p.type.kind === "optional" ? `${n} = ${n}?.ToString()` : `${n} = ${n}.ToString()`;
      }
      return n;
    });
    // Bind the find's own params + every `currentUser.<claim>` param the SELECT
    // references — both the capability-filter refs spliced into every WHERE AND
    // any the find's OWN predicate carries (`find mine(): … where this.owner ==
    // currentUser.id`) — deduped by param.  A `currentUser`-referencing find
    // gets a trailing `User currentUser` method parameter (the shared repository
    // interface adds it), so it binds its principal params from that parameter;
    // a non-`currentUser` find (only inheriting the capability filter) binds
    // from the ambient accessor.
    const usesUser = findUsesCurrentUser(f);
    const principalBase = usesUser ? "currentUser" : AMBIENT_CURRENT_USER;
    // Bypass-AWARE (F2-ADP-9): the same `f` that steers `andFilter` steers the
    // claim set, so the parameter object binds exactly what the SELECT names.
    const findPrincipalRefs = dedupPrincipalRefs([
      ...filterPrincipalRefsFor(f),
      ...collectFilterPrincipalRefs(f.filter ? [f.filter] : [], pool),
    ]);
    const findPrincFields = principalFields(findPrincipalRefs, principalBase);
    const allFindParams = [...paramFields, ...findPrincFields];
    const paramObj = allFindParams.length > 0 ? `, new { ${allFindParams.join(", ")} }` : "";
    // Comma-prefixed binding suffix for the find's own `where` params PLUS its
    // principal params — appended inside the paged rows query's `new { take,
    // skip, … }`.  The page query's SQL carries the same predicate as the
    // COUNT (via `fromClause`), so it MUST bind the same params, or a paged find
    // with a `where this.f == x` throws on an unbound `@x` at runtime.
    const allFindParamsSuffix = allFindParams.length > 0 ? `, ${allFindParams.join(", ")}` : "";
    // A clause-less find still filters — by its implicit key match.
    const own = f.filter;
    // Every predicate the IR gate admits (`firstNonQueryablePredicate`) renders
    // here; a refusal is a validator gap and surfaces as
    // `loom.query-emission-invalid`, never as a stub method that compiles and
    // throws on its first call.
    const where = own ? ` WHERE ${whereToSql(own, sqlCtx)}` : "";
    // An `ignoring` clause on the find (named-filter-bypass.md §11) is STATIC
    // here — it is part of the declaration, so the bypassed capability's
    // predicate is simply never spliced into this method's SQL.
    const sql = `SELECT ${colList} FROM ${table}${where}${andFilter(where !== "", f)}`;
    // Paged-by-default findAll (M-T2.6): a COUNT + a whitelisted ORDER BY / LIMIT
    // / OFFSET page query returning the domain `Paged<Agg>` envelope (1-based).
    // The sort column is resolved from a fixed whitelist server-side (an unknown
    // key falls to `id`) so the interpolated column can't inject SQL; `dir` maps
    // to a literal ASC/DESC.
    if (pagedReturn(f.returnType)) {
      const fromClause = `FROM ${table}${where}${andFilter(where !== "", f)}`;
      const codePoint = codePointSortFields(agg.fields);
      const sortArms = sortableFields(agg)
        .filter((wf) => wf !== "id")
        // The KEY is the wire sort name (matched against the request param, so
        // bare); the VALUE is spliced into `ORDER BY {sortColumn}` and is
        // therefore a SQL identifier — a reserved-word column sorted here
        // emitted `ORDER BY order` and failed at RUNTIME, invisible to the
        // compile tier because the whole thing is a string (M-T6.42).
        // A text or enum key sorts by code point (`src/ir/plan/sort-order.ts`).
        .map(
          (wf) =>
            `"${wf}" => "${sqlIdent(snake(wf))}${codePoint.has(wf) ? ' COLLATE \\"C\\"' : ""}"`,
        )
        .join(", ");
      const declaredTerms = defaultSortOrder(f.defaultSort);
      const declaredOrder = declaredTerms ? dapperOrderSql(declaredTerms, codePoint) : undefined;
      return lines(
        `    public async Task<${ret}> ${name}(${renderParams(f.params, ["int page", "int pageSize", "string sort", "string dir"], usesUser)})`,
        `    {`,
        `        ${dapperOpenConn(ns, L("conn"), ct)}`,
        `        var ${L("offset")} = (page - 1) * pageSize;`,
        `        var ${L("sortColumn")} = sort switch { ${sortArms}${sortArms ? ", " : ""}_ => ${declaredOrder ? "(string?)null" : '"id"'} };`,
        `        var ${L("sortDir")} = dir == "desc" ? "DESC" : "ASC";`,
        // An unwhitelisted `sort` (the route's `""` default) takes the read's
        // declared order (`defaultSortOrder`).
        ...(declaredOrder
          ? [
              `        var ${L("orderClause")} = ${L("sortColumn")} is null ? "${declaredOrder}" : $"{${L("sortColumn")}} {${L("sortDir")}}, ${dapperOrderSql(clientSortTieBreak())}";`,
            ]
          : []),
        `        var ${L("total")} = await ${L("conn")}.ExecuteScalarAsync<int>(new CommandDefinition(${csSqlLiteral(`SELECT COUNT(*) ${fromClause}`)}${paramObj}, cancellationToken: ${ct}));`,
        `        var ${L("totalPages")} = pageSize > 0 ? (int)System.Math.Ceiling((double)${L("total")} / pageSize) : 0;`,
        `        var ${L("rows")} = await ${L("conn")}.QueryAsync<${ROW}>(new CommandDefinition($"SELECT ${colList} ${csSqlInterpolated(fromClause)} ORDER BY ${declaredOrder ? `{${L("orderClause")}}` : `{${L("sortColumn")}} {${L("sortDir")}}, ${dapperOrderSql(clientSortTieBreak())}`} LIMIT @${placeholder("take")} OFFSET @${placeholder("skip")}", new { ${placeholder("take")} = pageSize, ${placeholder("skip")} = ${L("offset")}${allFindParamsSuffix} }, cancellationToken: ${ct}));`,
        ...(hasContains
          ? [
              `        var ${L("items")} = await HydrateAsync(${L("conn")}, ${L("rows")}.ToList(), ${ct});`,
              ...(hasAssoc
                ? [`        await LoadRefsAsync(${L("conn")}, ${L("items")}, ${ct});`]
                : []),
            ]
          : [
              `        var ${L("items")} = ${L("rows")}.Select(${DOTNET_RUNTIME.rowMapper}).ToList();`,
              ...(hasAssoc
                ? [`        await LoadRefsAsync(${L("conn")}, ${L("items")}, ${ct});`]
                : []),
            ]),
        `        return new Paged<${agg.name}>(${L("items")}, page, pageSize, ${L("total")}, ${L("totalPages")});`,
        `    }`,
      );
    }
    if (isList) {
      return lines(
        `    public async Task<${ret}> ${name}(${renderParams(f.params, [], usesUser)})`,
        `    {`,
        `        ${dapperOpenConn(ns, L("conn"), ct)}`,
        `        var ${L("rows")} = await ${L("conn")}.QueryAsync<${ROW}>(new CommandDefinition(${csSqlLiteral(sql)}${paramObj}, cancellationToken: ${ct}));`,
        ...(hasContains
          ? hasAssoc
            ? [
                `        var ${L("__roots")} = await HydrateAsync(${L("conn")}, ${L("rows")}.ToList(), ${ct});`,
                `        await LoadRefsAsync(${L("conn")}, ${L("__roots")}, ${ct});`,
                `        return ${L("__roots")};`,
              ]
            : [`        return await HydrateAsync(${L("conn")}, ${L("rows")}.ToList(), ${ct});`]
          : hasAssoc
            ? [
                `        var ${L("__roots")} = ${L("rows")}.Select(${DOTNET_RUNTIME.rowMapper}).ToList();`,
                `        await LoadRefsAsync(${L("conn")}, ${L("__roots")}, ${ct});`,
                `        return ${L("__roots")};`,
              ]
            : [`        return ${L("rows")}.Select(${DOTNET_RUNTIME.rowMapper}).ToList();`]),
        `    }`,
      );
    }
    // A single-row DECLARED find (`find byX(): T?`) — its predicate is not
    // required to be unique, so two matching rows are legal data.  `QuerySingle
    // OrDefaultAsync` throws `InvalidOperationException` on the second row → a
    // 500 where EF / node / java / python all return the first match, so take
    // the first row explicitly and let the database stop after one.  (GetById
    // is keyed on the PK and stays `QuerySingleOrDefaultAsync` — there a second
    // row would be a corrupt table, and the throw is the right answer.)
    //
    // The absent branch.  A NON-optional single find has no `null` to return —
    // its declared `Task<Agg>` says so — so an empty result set is the domain
    // not-found rung, exactly as it is on the EF adapter (find-emit.ts) and on
    // node / java / python.  This arm emitted a bare `null` for BOTH shapes,
    // which for the non-optional one did not even compile: `dotnet build
    // /warnaserror` rejects it with CS8603 ("Possible null reference return").
    // Nothing caught it because the `dotnet-build` fixture matrix has no
    // `persistence: dapper` case that declares a non-optional find.
    const firstMatch = singleReadOrder(f);
    const firstMatchSql = firstMatch ? ` ORDER BY ${dapperOrderSql(firstMatch)}` : "";
    const absent = f.returnType.kind === "optional" ? "null" : `throw ${csFindAbsentException()}`;
    const absentGuard =
      f.returnType.kind === "optional"
        ? `        if (${L("r")} is null) return null;`
        : `        if (${L("r")} is null) throw ${csFindAbsentException()};`;
    return lines(
      `    public async Task<${ret}> ${name}(${renderParams(f.params, [], usesUser)})`,
      `    {`,
      `        ${dapperOpenConn(ns, L("conn"), ct)}`,
      `        var ${L("r")} = await ${L("conn")}.QueryFirstOrDefaultAsync<${ROW}>(new CommandDefinition(${csSqlLiteral(`${sql}${firstMatchSql} LIMIT 1`)}${paramObj}, cancellationToken: ${ct}));`,
      ...(hasContains
        ? [
            absentGuard,
            `        var ${L("__one")} = await HydrateAsync(${L("conn")}, new List<${ROW}> { ${L("r")} }, ${ct});`,
            ...(hasAssoc
              ? [`        await LoadRefsAsync(${L("conn")}, ${L("__one")}, ${ct});`]
              : []),
            `        return ${L("__one")}[0];`,
          ]
        : hasAssoc
          ? [
              absentGuard,
              `        var ${L("__one")} = new List<${agg.name}> { ${DOTNET_RUNTIME.rowMapper}(${L("r")}) };`,
              `        await LoadRefsAsync(${L("conn")}, ${L("__one")}, ${ct});`,
              `        return ${L("__one")}[0];`,
            ]
          : [
              `        return ${L("r")} is null ? ${absent} : ${DOTNET_RUNTIME.rowMapper}(${L("r")});`,
            ]),
      `    }`,
    );
  });

  // Retrieval bundles → `<Query>Async`, parameterised SQL (where + sort +
  // call-site offset/limit paging).  The `where` is the inlined predicate
  // (criterion bodies included) rendered by `whereToSql`.
  const retrievalMethods = retrievals.map((r) => {
    const name = N.type(r.name);
    // Same collision rule as the find path: the method's own locals move, the
    // declared params (and so the DynamicParameters keys) never do.
    const L = csLocalNamer(
      r.params.map((p) => p.name),
      DAPPER_RETRIEVAL_LOCALS,
    );
    const own = csReadOwnParams(r.params.map((p) => p.name));
    const placeholder = sqlPlaceholders(r.params);
    // As on the find path: a refusal is `loom.query-emission-invalid`, not a stub.
    const whereSql = whereToSql(r.where, sqlCtx);
    // The declared terms with the `id` tie-break, or `id` alone (`readOrderFor`).
    const orderSql = ` ORDER BY ${dapperOrderSql(readOrderFor(r.sort), codePointSortFields(agg.fields))}`;
    // A retrieval's `ignoring` clause arrives at RUNTIME (the `FilterBypass
    // bypass` port param a workflow's inline `Repo.run(...) ignoring …` binds),
    // so unlike the find path the SQL cannot be decided at emit time: the
    // `<Agg>Scope.Runtime(bypass)` tail applies the `kind` scope and every
    // non-bypassable conjunct, and each capability predicate unless the caller's
    // `bypass` names its contributing capability — the raw-SQL twin of the
    // adapter-side `IgnoreQueryFilters` translation in `emit/repository.ts`.
    // Paging is concatenated after, so the ORDER BY is concatenated here too
    // rather than baked into the head.
    const headSql = `SELECT ${colList} FROM ${table} WHERE ${whereSql}`;
    const scopeTail =
      capabilityFilters.length > 0 ? scope.runtimeTail(own.bypass) : scope.andScope(true);
    const bypassLines = [
      `        var ${L("sql")} = ${csSqlLiteral(`${headSql}${scopeTail}${orderSql}`)};`,
    ];
    const paramAdds = [
      ...r.params.map((p) => {
        const pt = p.type.kind === "optional" ? p.type.inner : p.type;
        const n = N.binding(p.name);
        // Id → its wrapped `.Value`; enum → `.ToString()`, for the find path's
        // reason (Dapper binds a C# enum as its ordinal, and the column is
        // `text`: `operator does not exist: text = integer`, a 500).
        const access = p.type.kind === "optional" ? "?." : ".";
        const val =
          pt.kind === "id"
            ? `${n}${access}Value`
            : pt.kind === "enum"
              ? `${n}${access}ToString()`
              : n;
        // The DynamicParameters KEY stays the declared name (it is the `@<name>`
        // placeholder in the SQL); only the C# local holding the bag may move.
        return `        ${L("parameters")}.Add("${p.name}", ${val});`;
      }),
      // Principal params (`__cu_<claim>`) — the refs of the capability filters
      // the retrieval keeps plus any its own `where` carries — bound from the
      // ambient request principal (the retrieval method takes no `currentUser`
      // param).  A widened read's own retrieval drops the filters its stance
      // names, so it binds none of theirs: `ignoring *` must not dereference
      // the principal an unauthenticated call does not have.
      ...dedupPrincipalRefs([
        ...filterPrincipalRefsFor({ bypassAll: r.bypassAll, bypassCaps: r.bypassCaps }),
        ...collectFilterPrincipalRefs([r.where], pool),
      ]).map(
        (pr) =>
          `        ${L("parameters")}.Add("${pr.param}", ${principalValue(pr, AMBIENT_CURRENT_USER)});`,
      ),
    ];
    return lines(
      `    public async Task<IReadOnlyList<${agg.name}>> ${name}Async(${renderRetrievalParamsWithCt(r.params)})`,
      `    {`,
      `        ${dapperOpenConn(ns, L("conn"), own.ct)}`,
      ...bypassLines,
      `        var ${L("parameters")} = new DynamicParameters();`,
      ...paramAdds,
      `        if (${own.page} is { } ${L("window")})`,
      `        {`,
      `            if (${L("window")}.limit is { } ${L("take")}) { ${L("sql")} += " LIMIT @${placeholder("take")}"; ${L("parameters")}.Add("${placeholder("take")}", ${L("take")}); }`,
      `            if (${L("window")}.offset is { } ${L("skip")}) { ${L("sql")} += " OFFSET @${placeholder("skip")}"; ${L("parameters")}.Add("${placeholder("skip")}", ${L("skip")}); }`,
      `        }`,
      `        var ${L("rows")} = await ${L("conn")}.QueryAsync<${ROW}>(new CommandDefinition(${L("sql")}, ${L("parameters")}, cancellationToken: ${own.ct}));`,
      ...(hasContains
        ? hasAssoc
          ? [
              `        var ${L("__roots")} = await HydrateAsync(${L("conn")}, ${L("rows")}.ToList(), ${own.ct});`,
              `        await LoadRefsAsync(${L("conn")}, ${L("__roots")}, ${own.ct});`,
              `        return ${L("__roots")};`,
            ]
          : [`        return await HydrateAsync(${L("conn")}, ${L("rows")}.ToList(), ${own.ct});`]
        : hasAssoc
          ? [
              `        var ${L("__roots")} = ${L("rows")}.Select(${DOTNET_RUNTIME.rowMapper}).ToList();`,
              `        await LoadRefsAsync(${L("conn")}, ${L("__roots")}, ${own.ct});`,
              `        return ${L("__roots")};`,
            ]
          : [`        return ${L("rows")}.Select(${DOTNET_RUNTIME.rowMapper}).ToList();`]),
      `    }`,
    );
  });

  // The `onDelete` save-time preconditions ride the DELETE's own WHERE; a delete
  // that matches no row answers the declared error.  The child deletes above run
  // on the same transaction, so a refused delete leaves them rolled back.
  const deleteGuard = savePreconditionSql(agg, "delete", preconditionHost("aggregate"));
  const rootDeleteLines = deleteGuard
    ? [
        ...expectedLine("aggregate"),
        `        var __deleted = await conn.ExecuteAsync(new CommandDefinition(${csSqlLiteral(`DELETE FROM ${table} WHERE id = @id${tph ? scope.andWriteKind() : ""} AND (${guardSql(deleteGuard)})`)}, new { id = aggregate.Id.Value${guardParams(deleteGuard)} }, ${delTx}cancellationToken: cancellationToken));`,
        "        if (__deleted == 0)",
        "        {",
        ...failureLines(
          agg,
          "delete",
          "aggregate.Id.Value",
          "            ",
          preconditionHost("aggregate"),
          (g) =>
            `await conn.ExecuteScalarAsync<bool>(new CommandDefinition(${csSqlLiteral(`SELECT EXISTS (SELECT 1 FROM ${table} WHERE id = @id AND (${guardSql(g)}))`)}, new { id = aggregate.Id.Value${guardParams(g)} }, ${delTx}cancellationToken: cancellationToken))`,
        ),
        "        }",
      ]
    : [
        `        await conn.ExecuteAsync(new CommandDefinition(${csSqlLiteral(`DELETE FROM ${table} WHERE id = @id${tph ? scope.andWriteKind() : ""}`)}, new { id = aggregate.Id.Value }, ${delTx}cancellationToken: cancellationToken));`,
      ];
  const deleteMethod = canonicalDestroy(agg)
    ? lines(
        ...handleDeleteOverloadLines(agg, bclTask),
        `    public async ${bclTask} DeleteAsync(${agg.name} aggregate, ${deleteParamsCs(agg)})`,
        `    {`,
        `        ${dapperOpenConn(ns)}`,
        delTx ? `        ${DAPPER_BEGIN_TX}` : null,
        ...assocDeleteLines,
        ...containDeleteLines,
        ...rootDeleteLines,
        // Drain the staged `destroy audited` row onto the same transaction.
        // Gated on the AUDIT seam, not on `delTx` — `delTx` is now also set for
        // an un-audited multi-statement delete, which has nothing to drain.
        ...auditFlushLines,
        delTx ? `        ${DAPPER_COMMIT_TX}` : null,
        `    }`,
      )
    : "";

  return (
    lines(
      "// Auto-generated.  Dapper persistence (persistence: dapper).",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Linq;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      "using Dapper;",
      "using Npgsql;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      ...domainAliases,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      // `User currentUser` param on a `currentUser`-referencing find.
      anyFindUsesUser ? `using ${ns}.Auth;` : null,
      // IAuditWriter — the staging port drained by SaveAsync.
      auditFlushLines.length > 0 ? `using ${ns}.${ROLE_ROOT.Application}.Common;` : null,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${agg.name}Repository : I${agg.name}Repository`,
      "{",
      "    private readonly NpgsqlDataSource _db;",
      "    private readonly IDomainEventDispatcher _events;",
      // The request-scoped audit buffer the handler staged onto; drained inside
      // SaveAsync's transaction (see `auditFlushLines`).
      auditFlushLines.length > 0 ? "    private readonly IAuditWriter _audit;" : null,
      // shape: embedded: the STJ options the containment-column (de)serialisation
      // uses (Web defaults — matching the document path + the entity snapshots).
      embedded
        ? "    private static readonly System.Text.Json.JsonSerializerOptions __json =\n        new(System.Text.Json.JsonSerializerDefaults.Web);"
        : null,
      "",
      auditFlushLines.length > 0
        ? `    public ${agg.name}Repository(NpgsqlDataSource db, IDomainEventDispatcher events, IAuditWriter audit)`
        : `    public ${agg.name}Repository(NpgsqlDataSource db, IDomainEventDispatcher events)`,
      "    {",
      "        _db = db;",
      "        _events = events;",
      auditFlushLines.length > 0 ? "        _audit = audit;" : null,
      "    }",
      ...needsClaimGuid,
      "",
      `    private sealed class ${ROW}`,
      "    {",
      // Only a non-nullable reference type (string) needs the `= default!`
      // initializer to suppress CS8618; value types + nullable types default
      // on their own.  An auto-property block takes a trailing `;` ONLY when an
      // initializer follows (`{ get; set; } = default!;`) — a bare `{ get; set; };`
      // is a CS1597 error, so the no-initializer arm ends at `}`.
      ...cols.map(
        (c) =>
          `        public ${c.rowCs} ${N.field(c.col)} { get; set; }${c.rowCs === "string" ? " = default!;" : ""}`,
      ),
      "    }",
      "",
      ...elementRowClasses([...cols, ...flattenParts(partChildren).flatMap((pc) => pc.fieldCols)]),
      // When the aggregate has containments, every read reconstructs the root
      // through `HydrateAsync` (which builds the State inline with its children),
      // so the flat `Map` helper is unused — skip it to keep `/warnaserror`
      // clean.  Otherwise the flat root mapper stands.
      ...(hasContains
        ? []
        : [
            `    private static ${agg.name} ${DOTNET_RUNTIME.rowMapper}(${ROW} r) =>`,
            `        ${agg.name}._Create(new ${csStateHolderOf(agg.name)}`,
            "        {",
            ...mapBody,
            "        });",
            "",
          ]),
      `    public async Task<${agg.name}?> GetByIdAsync(${idClass} id, CancellationToken cancellationToken = default)`,
      "    {",
      `        ${dapperOpenConn(ns)}`,
      `        var r = await conn.QuerySingleOrDefaultAsync<${ROW}>(new CommandDefinition(${csSqlLiteral(`SELECT ${colList} FROM ${table} WHERE id = @id${andFilter(true)}`)}, new { id = id.Value${princSuffix} }, cancellationToken: cancellationToken));`,
      ...(hasContains
        ? [
            "        if (r is null) return null;",
            `        var __one = await HydrateAsync(conn, new List<${ROW}> { r }, cancellationToken);`,
            // contains + reference collections: hydrate the child tables first,
            // then post-set the ref-collection list on the reconstructed root.
            ...(hasAssoc ? ["        await LoadRefsAsync(conn, __one, cancellationToken);"] : []),
            "        return __one[0];",
          ]
        : hasAssoc
          ? [
              "        if (r is null) return null;",
              `        var __one = new List<${agg.name}> { ${DOTNET_RUNTIME.rowMapper}(r) };`,
              "        await LoadRefsAsync(conn, __one, cancellationToken);",
              "        return __one[0];",
            ]
          : [`        return r is null ? null : ${DOTNET_RUNTIME.rowMapper}(r);`]),
      "    }",
      "",
      ...writeScopeMethod,
      `    public async Task<IReadOnlyList<${agg.name}>> FindManyByIdsAsync(IReadOnlyList<${idClass}> ids, CancellationToken cancellationToken = default)`,
      "    {",
      `        if (ids.Count == 0) return ${CS_NAME.Array}.Empty<${agg.name}>();`,
      `        ${dapperOpenConn(ns)}`,
      `        var rows = await conn.QueryAsync<${ROW}>(new CommandDefinition(${csSqlLiteral(`SELECT ${colList} FROM ${table} WHERE id = ANY(@ids)${andFilter(true)}`)}, new { ids = ids.Select(x => x.Value).ToArray()${princSuffix} }, cancellationToken: cancellationToken));`,
      ...(hasContains
        ? hasAssoc
          ? [
              "        var __roots = await HydrateAsync(conn, rows.ToList(), cancellationToken);",
              "        await LoadRefsAsync(conn, __roots, cancellationToken);",
              "        return __roots;",
            ]
          : ["        return await HydrateAsync(conn, rows.ToList(), cancellationToken);"]
        : hasAssoc
          ? [
              `        var __roots = rows.Select(${DOTNET_RUNTIME.rowMapper}).ToList();`,
              "        await LoadRefsAsync(conn, __roots, cancellationToken);",
              "        return __roots;",
            ]
          : [`        return rows.Select(${DOTNET_RUNTIME.rowMapper}).ToList();`]),
      "    }",
      "",
      ...handleSaveOverloadLines(agg, bclTask),
      `    public async ${bclTask} SaveAsync(${agg.name} aggregate, ${saveParamsCs(agg)})`,
      "    {",
      ...stampLines,
      ...saveUpsertLines,
      ...assocSaveLines,
      ...containSaveLines,
      ...provFlushLines,
      ...auditFlushLines,
      // Transactional outbox (docs/channels.md): the durable
      // events' _outbox rows are INSERTed on `__tx` — the same
      // transaction the write set rides — so the commit below records them
      // atomically with the state change.  Inserting from DispatchAsync AFTER
      // the commit, on its own pooled connection, loses an owed event to a
      // crash in between.  `__deferred` is what
      // still needs dispatching post-commit (everything, when no durable
      // channel is wired).
      "        var __pending = aggregate.PullEvents();",
      ...recordDurableLines(
        ns,
        eventsCarryRowTenant(agg),
        "_events.RecordDurableAsync(__pending, __tx, cancellationToken)",
        "        ",
      ),
      // Commit the write set atomically before events fire — a rolled-back save
      // (concurrency conflict throw, mid-replace crash) must not dispatch events.
      `        ${DAPPER_COMMIT_TX}`,
      ...rowDispatchLines(ns, eventsCarryRowTenant(agg), [
        "        foreach (var ev in __deferred)",
        "        {",
        "            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);",
        "        }",
      ]),
      "    }",
      deleteMethod ? "" : null,
      deleteMethod || null,
      loadRefsMethod ? "" : null,
      loadRefsMethod || null,
      ...(hasContains ? ["", ...containMembers] : []),
      ...findMethods.flatMap((m) => ["", m]),
      ...retrievalMethods.flatMap((m) => ["", m]),
      "}",
      ...scope.renderClass(),
    ) + "\n"
  );
}

// ---------------------------------------------------------------------------
// Document-shaped (`shape: document`) Dapper repository (D-DOCUMENT-AXIS,
// Dapper edition).  The whole aggregate read model persists as ONE JSONB
// `data` column keyed by `id` (plus a `version` concurrency column) — no
// normalised table-per-entity tree, no join tables: contained parts fold into
// the document (nested snapshots) and `X id[]` references ride along as id
// values in the JSON.  This is the raw-Npgsql mirror of the EF document
// repository (`renderDocumentRepositoryImpl`): the persistence-agnostic
// `ToSnapshot()` / `FromSnapshot(...)` round-trip on the domain entity (emitted
// under `isDoc`) is reused as-is; only the DbContext is swapped for direct
// Npgsql commands.  Finds run in-memory over the rehydrated documents (the same
// LINQ-over-objects fold the EF document path uses).
// ---------------------------------------------------------------------------
export function renderDapperDocumentRepository(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ns: string,
  findBodies: Array<{ name: string; filterClause: string; projectionClause: string }>,
  /** Namespaces a find body names beyond the fixed block (a criterion-backed
   *  filter's `Domain.Criteria`, a regex `where`'s `System.Text.RegularExpressions`). */
  extraUsings: readonly string[] = [],
  /** The aggregate's context pool — the read-scope fact resolves the `extends`
   *  chain through it.  Defaults to the aggregate alone. */
  pool: readonly EnrichedAggregateIR[] = [agg],
  /** Context retrievals over this aggregate — each a `<Query>Async`
   *  answered in memory (`inMemoryRunMethodLines`). */
  retrievals: readonly RetrievalIR[] = [],
): string {
  // BCL type-name collision (#3024) — the dapper adapter is a SECOND repository
  // emitter beside the EF one, with its own using block and its own non-generic
  // async returns, so it needs the same two halves: alias every colliding name
  // reached through `using <ns>.Domain.<Plural>;` (general), and qualify the
  // non-generic `Task` returns (only when a type named `Task` is in scope, since
  // that is the one colliding name used as a return type here). Both no-ops
  // without a collision, so dapper output stays byte-identical.
  const bclTask = csTaskType(taskInScopeOfAggregate(agg));
  const domainAliases = collidingNamesOfAggregate(agg).map(
    (n) => `using ${n} = ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}.${n};`,
  );
  const table = sqlIdent(aggregateTableName(agg, pool));
  const snap = `${agg.name}Snapshot`;
  const idCs = idTypes().cs;
  const versioned = rowVersionGuarded(agg);
  const finds = (repo?.finds ?? []).map((raw) => domainFindShape(raw, agg.name));
  const anyFindUsesUser = finds.some(findUsesCurrentUser);
  // Rehydrate from the JSONB snapshot, but the `version` COLUMN is the
  // authoritative concurrency version (INSERT stamps it `1`, ON CONFLICT bumps
  // it) — the snapshot's own `version` field is stale (serialized from the
  // pre-persist aggregate, so `0` on first write).  Overriding it with
  // `__d.version` on read mirrors the relational Dapper repo's `Version =
  // r.version` hydration; without it a loaded aggregate carries version `0`,
  // its next Save sends `ExpectedVersion = 0`, the CAS `WHERE version = 0`
  // misses the row (column is `1`), and every second write 409s.
  const deserSnap = versioned
    ? `System.Text.Json.JsonSerializer.Deserialize<${snap}>(__d.data, __json)! with { ${ROW_VERSION_PASCAL} = __d.${ROW_VERSION_COLUMN} }`
    : `System.Text.Json.JsonSerializer.Deserialize<${snap}>(__d.data, __json)!`;
  const deser = `${agg.name}.FromSnapshot(${deserSnap})`;

  // Audit staging seam — shared with the relational + event-sourced emitters.
  // An audited document aggregate opens a transaction here (the un-audited emit
  // is a single un-transacted upsert and stays byte-identical), so the drained
  // audit rows commit with the snapshot write.
  const audit = dapperAuditSeam(agg, ns);

  // Capability read filter + write-scope narrowing, the Dapper twins of the EF
  // document repository's (`renderDocumentRepositoryImpl`).  A document
  // aggregate is ONE opaque jsonb column, so the filtered fields (`tenantId`,
  // `isDeleted`) have no column for a WHERE fragment to name — the
  // predicate runs IN-APP over the rehydrated instance instead, exactly as the
  // EF document path (and node/java/python) do.  Both were simply MISSING here:
  // the read filter silently, so a `tenantOwned` document aggregate read across
  // tenants under `persistence: dapper`; the write-scope member loudly, as
  // CS0535 (the interface declares `GetByIdForWriteAsync` whenever the
  // aggregate carries a `writeScopeFilter`).  #2599 pinned the compile half.
  //
  // Hoisted into private statics rather than inlined for the same two reasons
  // the EF twin gives: the read paths must not drift, and a `deny` ladder
  // renders the constant `false` — inlined that makes the next statement
  // unreachable (CS0162 → an error under /warnaserror), while `=> false;` as a
  // method body is clean.
  const docFilterTerms = documentReadTerms(agg, pool);
  const docFilters = docFilterTerms.map((t) => t.predicate);
  const capPredicate =
    docFilters.length > 0
      ? docFilters
          .map(
            (p) =>
              `(${renderCsExpr(p, { thisName: "x", agg, currentUserExpr: AMBIENT_CURRENT_USER })})`,
          )
          .join(" && ")
      : null;
  const capFilter = capPredicate ? ".Where(_CapabilityVisible)" : "";
  const capMethod = capPredicate
    ? [
        "",
        "    /// <summary>Capability read filter (shape: document) — evaluated in-app over the",
        "    /// rehydrated aggregate, since the filtered fields live inside the jsonb blob.</summary>",
        `    private static bool _CapabilityVisible(${agg.name} x) => ${capPredicate};`,
      ]
    : [];
  const writeGuard = rowScopeWriteGuard(agg);
  const writeScopeMethod = writeGuard
    ? [
        "",
        `    public async Task<${agg.name}?> GetByIdForWriteAsync(${agg.name}Id id, CancellationToken cancellationToken = default)`,
        "    {",
        "        var __found = await GetByIdAsync(id, cancellationToken);",
        "        if (__found == null) return null;",
        "        return _WriteScopeAllows(__found) ? __found : null;",
        "    }",
        "",
        `    private static bool _WriteScopeAllows(${agg.name} x) => ${renderCsExpr(
          writeGuard.predicate,
          { thisName: "x", agg, currentUserExpr: AMBIENT_CURRENT_USER },
        )};`,
      ]
    : [];

  // SaveAsync upsert — CAS-guarded on `version` when the aggregate is
  // `versioned` (the same optimistic-concurrency shape the relational Dapper
  // repository uses), a blind version-bumping upsert otherwise.
  // Create-only claim stamps (`tenantOwned`'s tenantId) on the DOCUMENT
  // write path.  A jsonb aggregate is not EF-tracked, so the AuditableInterceptor
  // never sees it, and unlike the EF document repository this save is a single
  // `INSERT … ON CONFLICT DO UPDATE` with no insert branch to hang the stamp on.
  //
  // So when — and ONLY when — the aggregate carries such stamps, resolve
  // existence first and stamp a genuinely new row before serializing.  It costs
  // one extra round-trip on writes to stamped document aggregates; an unstamped
  // one keeps the single-statement upsert, in its original line order, emitting
  // byte-identically to before.
  //
  // Unconditional stamping is NOT safe: `csClaimStampsFor` returns create-event
  // claim stamps, and re-applying one on update would rewrite a field the model
  // says is set once.
  //
  // This adapter was the SEVENTH document write path of one bug (drizzle,
  // mikroorm, EF, dapper, java, python, elixir).  Four needed the fix; python
  // and elixir already stamped.
  const docCreateStamps = csClaimStampsFor(agg, "create").length > 0;
  const stampPrelude = [
    `        var __isNew = await conn.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT 1 FROM ${table} WHERE id = @id", new { id = aggregate.Id.Value }, ${audit.txArg}cancellationToken: cancellationToken)) is null;`,
    "        if (__isNew) aggregate._StampOnCreate();",
  ];
  const serializeLine =
    "        var __data = System.Text.Json.JsonSerializer.Serialize(aggregate.ToSnapshot(), __json);";
  const openLine = `        ${dapperOpenConn(ns)}`;
  // Stamped: open → begin → probe → stamp → serialize (the stamp must precede
  // the snapshot).  Unstamped: the original serialize → open → begin order.
  const savePrelude = docCreateStamps
    ? [openLine, audit.begin, ...stampPrelude, serializeLine]
    : [serializeLine, openLine, audit.begin];

  const saveLines = versioned
    ? [
        ...savePrelude,
        `        var __expected = expectedVersion ?? aggregate.${ROW_VERSION_PASCAL};`,
        `        var __affected = await conn.ExecuteAsync(new CommandDefinition("INSERT INTO ${table} (id, data, ${ROW_VERSION_COLUMN}) VALUES (@id, CAST(@data AS jsonb), 1) ON CONFLICT (id) DO UPDATE SET data = excluded.data, ${ROW_VERSION_COLUMN} = ${table}.${ROW_VERSION_COLUMN} + 1 WHERE ${table}.${ROW_VERSION_COLUMN} = @ExpectedVersion", new { id = aggregate.Id.Value, data = __data, ExpectedVersion = __expected }, ${audit.txArg}cancellationToken: cancellationToken));`,
        `        if (__affected == 0) throw new ConcurrencyConflictException("${agg.name}", aggregate.Id.Value);`,
        ...audit.flush,
        audit.commit,
      ].filter((l): l is string => l !== null)
    : [
        ...savePrelude,
        `        await conn.ExecuteAsync(new CommandDefinition("INSERT INTO ${table} (id, data, ${ROW_VERSION_COLUMN}) VALUES (@id, CAST(@data AS jsonb), 1) ON CONFLICT (id) DO UPDATE SET data = excluded.data, ${ROW_VERSION_COLUMN} = ${table}.${ROW_VERSION_COLUMN} + 1", new { id = aggregate.Id.Value, data = __data }, ${audit.txArg}cancellationToken: cancellationToken));`,
        ...audit.flush,
        audit.commit,
      ].filter((l): l is string => l !== null);

  const findMethods = finds.map((f) => {
    const body = findBodies.find((b) => b.name === f.name);
    // In-memory over the rehydrated documents: a criterion's query face compiles to a `Func`.
    const filter = inMemoryFilter(body?.filterClause ?? "");
    // De-async the EF terminal — finds run in-memory over the rehydrated
    // documents, so the async EF operators become their LINQ-to-objects twins.
    const { ct } = csReadOwnParams(f.params.map((p) => p.name));
    const projection = (body?.projectionClause ?? `.ToListAsync(${ct})`)
      .replace(`.ToListAsync(${ct})`, ".ToList()")
      .replace(`.FirstOrDefaultAsync(${ct})`, ".FirstOrDefault()");
    const usesUser = findUsesCurrentUser(f);
    // `conn` steps aside for a same-named find param (CS0136) — see csLocalNamer.
    const conn = csLocalNamer(f.params.map((p) => p.name))("conn");
    const loadAllLines = [
      `${dapperOpenConn(ns, conn, ct)}`,
      // ORDER BY id — the document carrier's whole-table read answers in
      // Postgres heap order without it, and an `update` rewrites the tuple, so
      // a row MOVES after an unrelated write.  The EF twin of this read (see
      // `emit/repository.ts`) gained its `OrderBy(__d => __d.Id)` when the
      // other four backends did; .NET has TWO persistence adapters and only
      // that one was reached, so dapper kept answering heap order while EF did
      // not.  It is the same read on the same table, so it gets the same
      // ordering.  Id is the primary key, so this is an index scan.
      `var __rows = await ${conn}.QueryAsync<${ROW}>(new CommandDefinition("SELECT id, data, ${ROW_VERSION_COLUMN} FROM ${table} ORDER BY id", cancellationToken: ${ct}));`,
      // The capability filter narrows the visible set BEFORE the find's own
      // predicate runs, so a find never returns a capability-hidden (foreign
      // tenant, soft-deleted) document.
      // A widened read (`ignoring …`) keeps only the filters its clause does
      // not name — the same selection the EF document path makes.
      `var __all = __rows.Select(__d => ${deser})${documentFindCapFilter(agg, docFilterTerms, f)};`,
    ];
    // `find … paged` over a document carrier (ledger row F2-CB-C1): the SAME
    // in-memory page the EF document path emits — the interface, controller and
    // handler declare the 5-argument `Paged<T>` contract, so the Dapper mirror
    // must offer it too (it did not: CS0535 + CS0029 on the corpus Dapper leg).
    if (pagedReturn(f.returnType)) {
      return inMemoryPagedFindLines(agg, f, {
        loadAll: loadAllLines.join("\n        "),
        filter,
        usesUser,
        log: false,
      }).join("\n");
    }
    return lines(
      `    public async Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParams(f.params, [], usesUser)})`,
      "    {",
      ...loadAllLines.map((l) => `        ${l}`),
      `        return __all${filter}${projection};`,
      "    }",
    );
  });

  const deleteMethod = canonicalDestroy(agg)
    ? lines(
        `    public async ${bclTask} DeleteAsync(${agg.name} aggregate, CancellationToken cancellationToken = default)`,
        "    {",
        `        ${dapperOpenConn(ns)}`,
        // A `destroy audited` stages its row before the delete, so both ride one
        // transaction; the un-audited emit stays a single un-transacted DELETE.
        audit.begin,
        `        await conn.ExecuteAsync(new CommandDefinition("DELETE FROM ${table} WHERE id = @id", new { id = aggregate.Id.Value }, ${audit.txArg}cancellationToken: cancellationToken));`,
        ...audit.flush,
        audit.commit,
        "    }",
      )
    : "";

  return (
    lines(
      "// Auto-generated.  Dapper document persistence (persistence: dapper, shape: document).",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Linq;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      "using Dapper;",
      "using Npgsql;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      ...domainAliases,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      ...extraUsings.map((n) => `using ${n};`),
      anyFindUsesUser ? `using ${ns}.Auth;` : null,
      audit.usingLine,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${agg.name}Repository : I${agg.name}Repository`,
      "{",
      "    private readonly NpgsqlDataSource _db;",
      "    private readonly IDomainEventDispatcher _events;",
      audit.field,
      "    private static readonly System.Text.Json.JsonSerializerOptions __json =",
      "        new(System.Text.Json.JsonSerializerDefaults.Web);",
      "",
      `    public ${agg.name}Repository(NpgsqlDataSource db, IDomainEventDispatcher events${audit.ctorParam})`,
      "    {",
      "        _db = db;",
      "        _events = events;",
      audit.ctorAssign,
      "    }",
      "",
      `    private sealed class ${ROW}`,
      "    {",
      `        public ${idCs} id { get; set; }${idCs === "string" ? " = default!;" : ""}`,
      "        public string data { get; set; } = default!;",
      `        public int ${ROW_VERSION_COLUMN} { get; set; }`,
      "    }",
      "",
      `    public async Task<${agg.name}?> GetByIdAsync(${agg.name}Id id, CancellationToken cancellationToken = default)`,
      "    {",
      `        ${dapperOpenConn(ns)}`,
      `        var __d = await conn.QuerySingleOrDefaultAsync<${ROW}>(new CommandDefinition("SELECT id, data, ${ROW_VERSION_COLUMN} FROM ${table} WHERE id = @id", new { id = id.Value }, cancellationToken: cancellationToken));`,
      // With a capability filter, a row OUTSIDE the caller's scope reads as
      // missing (→ 404), matching what the relational adapter's spliced WHERE
      // does to the same lookup.
      ...(capPredicate
        ? [
            "        if (__d is null) return null;",
            `        var __rec = ${deser};`,
            "        return _CapabilityVisible(__rec) ? __rec : null;",
          ]
        : [`        return __d is null ? null : ${deser};`]),
      "    }",
      ...writeScopeMethod,
      "",
      `    public async Task<IReadOnlyList<${agg.name}>> FindManyByIdsAsync(IReadOnlyList<${agg.name}Id> ids, CancellationToken cancellationToken = default)`,
      "    {",
      `        if (ids.Count == 0) return ${CS_NAME.Array}.Empty<${agg.name}>();`,
      `        ${dapperOpenConn(ns)}`,
      `        var __rows = await conn.QueryAsync<${ROW}>(new CommandDefinition("SELECT id, data, ${ROW_VERSION_COLUMN} FROM ${table} WHERE id = ANY(@ids)", new { ids = ids.Select(x => x.Value).ToArray() }, cancellationToken: cancellationToken));`,
      `        return __rows.Select(__d => ${deser})${capFilter}.ToList();`,
      "    }",
      ...capMethod,
      "",
      ...handleSaveOverloadLines(agg, bclTask),
      `    public async ${bclTask} SaveAsync(${agg.name} aggregate, ${saveParamsCs(agg)})`,
      "    {",
      ...saveLines,
      ...(eventsCarryRowTenant(agg) ? rowOriginDeclLines(ns, "        ") : []),
      ...rowDispatchLines(ns, eventsCarryRowTenant(agg), [
        "        foreach (var ev in aggregate.PullEvents())",
        "        {",
        "            await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);",
        "        }",
      ]),
      "    }",
      deleteMethod ? "" : null,
      deleteMethod || null,
      ...findMethods.flatMap((m) => ["", m]),
      // Criterion reads (`<Query>Async`): the port declares one per retrieval
      // whatever the saving shape, so the blob answers it in-app over a RAW
      // load, re-applying each restriction the call-site bypass keeps.
      ...inMemoryRunMethodLines(agg, retrievals, {
        loadAll: (ct, local) => [
          dapperOpenConn(ns, local("conn"), ct),
          `var __rows = await ${local("conn")}.QueryAsync<${ROW}>(new CommandDefinition("SELECT id, data, ${ROW_VERSION_COLUMN} FROM ${table} ORDER BY id", cancellationToken: ${ct}));`,
          `var __all = __rows.Select(__d => ${deser});`,
        ],
        capFilters: documentReadRestrictions(agg, pool),
        log: false,
      }),
      "}",
    ) + "\n"
  );
}

// ---------------------------------------------------------------------------
// Event-sourced (`persistedAs: eventLog`) Dapper repository (appliers, Dapper
// edition).  The .NET domain layer's fold (`_Apply` / `_FromEvents`) and the
// CQRS create chain are persistence-agnostic and reused as-is; this is the raw
// Npgsql/Dapper version of the event store — read the `<agg>_events` stream
// ordered by version and fold via `_FromEvents`; append `PullEvents()` with
// gap-free versions; finds load every stream + fold in-memory.  Event payloads
// round-trip through System.Text.Json (`RowToEvent` type-switch deserialiser).
// ---------------------------------------------------------------------------
export function renderDapperEventSourcedRepository(
  agg: EnrichedAggregateIR,
  repo: RepositoryIR | undefined,
  ns: string,
  findBodies: Array<{ name: string; filterClause: string; projectionClause: string }>,
  /** The owning bounded context's name — the per-context event log lives in
   *  `<ctx>_events` (event-log-architecture.md), shared by every stream in the
   *  context and discriminated by `stream_type`. */
  ctxName: string,
  /** As `renderDapperDocumentRepository`'s. */
  extraUsings: readonly string[] = [],
  /** The context's aggregates — the pool the stream-tenancy fact resolves in. */
  pool: AggPool = [],
  /** Context retrievals over this aggregate — each a `<Query>Async`
   *  answered in memory (`inMemoryRunMethodLines`). */
  retrievals: readonly RetrievalIR[] = [],
  /** The context routes events through the transactional outbox: the append
   *  and the durable events' outbox rows commit in one transaction. */
  durable = false,
): string {
  // BCL type-name collision (#3024) — the dapper adapter is a SECOND repository
  // emitter beside the EF one, with its own using block and its own non-generic
  // async returns, so it needs the same two halves: alias every colliding name
  // reached through `using <ns>.Domain.<Plural>;` (general), and qualify the
  // non-generic `Task` returns (only when a type named `Task` is in scope, since
  // that is the one colliding name used as a return type here). Both no-ops
  // without a collision, so dapper output stays byte-identical.
  const bclTask = csTaskType(taskInScopeOfAggregate(agg));
  const domainAliases = collidingNamesOfAggregate(agg).map(
    (n) => `using ${n} = ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)}.${n};`,
  );
  // Stream tenancy (stream-tenancy.ts): the tenant is metadata of the stored
  // events, adopted onto the folded instance; reads apply the fact's tenancy
  // restrictions in-app over it.
  const tenancy = streamTenancyFor(agg, pool);
  const defaultScope = streamScopePredicate(agg, pool);
  const metaCols = (tenancy?.metadata ?? []).map((m) => m.column);
  const metaSel = metaCols.map((c) => `, ${c}`).join("");
  // The single per-context event log (event-log-architecture.md): every load /
  // append / fold scopes to `stream_type = @st` (this aggregate's name) so a
  // sibling stream sharing the `<ctx>_events` table is never folded in.
  const table = eventLogTable(ctxName);
  const streamType = agg.name;
  // Audit staging seam — shared with the relational + document emitters.
  const audit = dapperAuditSeam(agg, ns);
  // The append runs in one transaction when it must commit with an audit row
  // or with the durable events' outbox rows.
  const txOn = audit.on || durable;
  const txArg = txOn ? "transaction: __tx, " : "";
  const eventNames = foldedEventNames(agg);
  const idValue = csValueTypeForId();
  const parseId =
    idValue === "Guid"
      ? "System.Guid.Parse(__stream.Key)"
      : idValue === "int"
        ? "int.Parse(__stream.Key)"
        : idValue === "long"
          ? "long.Parse(__stream.Key)"
          : "__stream.Key";
  const rowToEventArms = eventNames.map(
    (e) =>
      `            "${e}" => System.Text.Json.JsonSerializer.Deserialize<${e}>(__r.data, __json)!,`,
  );
  // A `currentUser`-referencing find takes the trailing `User currentUser`
  // param the INTERFACE declares (emit/repository.ts) — the relational and
  // document Dapper repos both thread it, and so must this one — dropping it
  // fails to implement the class's own interface (CS0535) and leaves the
  // body's `currentUser` bound to nothing (CS0103).  `User` is a named type, so
  // the
  // file also needs `using <ns>.Auth`.
  const anyFindUsesUser = (repo?.finds ?? []).some((raw) =>
    findUsesCurrentUser(domainFindShape(raw, agg.name)),
  );
  // Write-scope narrowing (authorization): the EVENT-SOURCED twin
  // of the document `writeScopeMethod` above — a stream has no queryable row to
  // pre-guard in SQL, so fold it through `GetByIdAsync` and apply the scope
  // predicate in-app.  Without it, a narrowed write ladder (or `policy { deny
  // write on X }`) on an event-sourced aggregate failed CS0535: the port
  // declares `GetByIdForWriteAsync` whenever `agg.writeScopeFilter` is set.
  const writeGuard = rowScopeWriteGuard(agg);
  const writeScopeMethod = writeGuard
    ? [
        "",
        `    public async Task<${agg.name}?> GetByIdForWriteAsync(${agg.name}Id id, CancellationToken cancellationToken = default)`,
        "    {",
        "        var __found = await GetByIdAsync(id, cancellationToken);",
        "        if (__found == null) return null;",
        "        return _WriteScopeAllows(__found) ? __found : null;",
        "    }",
        "",
        `    private static bool _WriteScopeAllows(${agg.name} x) => ${renderCsExpr(
          writeGuard.predicate,
          { thisName: "x", agg, currentUserExpr: AMBIENT_CURRENT_USER },
        )};`,
      ]
    : [];
  const findMethods = (repo?.finds ?? []).flatMap((raw) => {
    const f = domainFindShape(raw, agg.name);
    const body = findBodies.find((b) => b.name === f.name);
    // In-memory over the folded streams: a criterion's query face compiles to a `Func`.
    const filter = inMemoryFilter(body?.filterClause ?? "") + streamScopeWhere(agg, pool, f);
    // ES finds load every stream in-memory, so strip the async EF terminal
    // (the projection clause passes the method's own token, `ct`).
    const { ct } = csReadOwnParams(f.params.map((p) => p.name));
    const projection = (body?.projectionClause ?? `.ToListAsync(${ct})`)
      .replace(`.ToListAsync(${ct})`, ".ToList()")
      .replace(`.FirstOrDefaultAsync(${ct})`, ".FirstOrDefault()");
    // `find … paged` over an event-log carrier (ledger row F2-CB-C1) — the
    // same in-memory page the EF event-store path emits; see the document
    // repository above for why the Dapper mirror must offer the paged contract.
    if (pagedReturn(f.returnType)) {
      return inMemoryPagedFindLines(agg, f, {
        loadAll: `var __all = await _LoadAllAsync(${ct});`,
        filter,
        usesUser: findUsesCurrentUser(f),
        log: false,
      });
    }
    return [
      `    public async Task<${renderCsType(f.returnType)}> ${csFindMethodName(f.name)}(${renderParams(f.params, [], findUsesCurrentUser(f))})`,
      "    {",
      `        var __all = await _LoadAllAsync(${ct});`,
      `        return __all${filter}${projection};`,
      "    }",
    ];
  });
  return (
    lines(
      "// Auto-generated.  Dapper event-store (persistence: dapper, persistedAs: eventLog).",
      "using System;",
      "using System.Collections.Generic;",
      "using System.Linq;",
      "using System.Threading;",
      "using System.Threading.Tasks;",
      "using Dapper;",
      "using Npgsql;",
      `using ${ns}.${ROLE_ROOT.Domain}.${plural(agg.name)};`,
      ...domainAliases,
      `using ${ns}.${ROLE_ROOT.Domain}.Ids;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Enums;`,
      `using ${ns}.${ROLE_ROOT.Domain}.ValueObjects;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Common;`,
      `using ${ns}.${ROLE_ROOT.Domain}.Events;`,
      ...extraUsings.map((n) => `using ${n};`),
      anyFindUsesUser ? `using ${ns}.Auth;` : null,
      audit.usingLine,
      "",
      `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Repositories;`,
      "",
      `public sealed class ${agg.name}Repository : I${agg.name}Repository`,
      "{",
      "    private readonly NpgsqlDataSource _db;",
      "    private readonly IDomainEventDispatcher _events;",
      audit.field,
      "    private static readonly System.Text.Json.JsonSerializerOptions __json =",
      "        new(System.Text.Json.JsonSerializerDefaults.Web);",
      "",
      `    public ${agg.name}Repository(NpgsqlDataSource db, IDomainEventDispatcher events${audit.ctorParam})`,
      "    {",
      "        _db = db;",
      "        _events = events;",
      audit.ctorAssign,
      "    }",
      "",
      "    private sealed class EvRow",
      "    {",
      "        public string stream_id { get; set; } = default!;",
      "        public string type { get; set; } = default!;",
      "        public string data { get; set; } = default!;",
      ...metaCols.map((c) => `        public string? ${c} { get; set; }`),
      "    }",
      "",
      `    public async Task<${agg.name}?> GetByIdAsync(${agg.name}Id id, CancellationToken cancellationToken = default)`,
      "    {",
      "        var __sid = id.Value.ToString();",
      `        ${dapperOpenConn(ns)}`,
      `        var __rows = (await conn.QueryAsync<EvRow>(new CommandDefinition("SELECT stream_id, type, data${metaSel} FROM ${table} WHERE stream_type = @st AND stream_id = @sid ORDER BY version", new { st = "${streamType}", sid = __sid }, cancellationToken: cancellationToken))).ToList();`,
      "        if (__rows.Count == 0) return null;",
      ...(tenancy
        ? [
            // A foreign tenant's stream reads as absent (404): no existence leak.
            `        var __inst = ${agg.name}._FromEvents(id, __rows.Select(RowToEvent).ToList());`,
            `        __inst._AdoptStreamTenant(${metaCols.map((c) => `__rows[0].${c}`).join(", ")});`,
            ...(defaultScope
              ? [`        return _TenantVisible(__inst) ? __inst : null;`]
              : [`        return __inst;`]),
          ]
        : [`        return ${agg.name}._FromEvents(id, __rows.Select(RowToEvent).ToList());`]),
      "    }",
      ...(defaultScope
        ? ["", `    private static bool _TenantVisible(${agg.name} x) => ${defaultScope};`]
        : []),
      ...writeScopeMethod,
      "",
      `    public async Task<IReadOnlyList<${agg.name}>> FindManyByIdsAsync(IReadOnlyList<${agg.name}Id> ids, CancellationToken cancellationToken = default)`,
      "    {",
      `        if (ids.Count == 0) return ${CS_NAME.Array}.Empty<${agg.name}>();`,
      `        var __out = new List<${agg.name}>();`,
      "        foreach (var __id in ids)",
      "        {",
      "            var __loaded = await GetByIdAsync(__id, cancellationToken);",
      "            if (__loaded != null) __out.Add(__loaded);",
      "        }",
      "        return __out;",
      "    }",
      "",
      `    public async ${bclTask} SaveAsync(${agg.name} aggregate, CancellationToken cancellationToken = default)`,
      "    {",
      "        var __pending = aggregate.PullEvents();",
      ...(durable ? ["        IReadOnlyList<IDomainEvent> __afterCommit = __pending;"] : []),
      // In a transaction (audited, or with a durable channel) the connection
      // and transaction are hoisted out of the append block: a staged audit row
      // must be drained and committed even on a save that appends no events.
      // Otherwise `conn` stays scoped inside the block.
      txOn ? `        ${dapperOpenConn(ns)}` : null,
      txOn ? `        ${DAPPER_BEGIN_TX}` : null,
      "        if (__pending.Count > 0)",
      "        {",
      "            var __sid = aggregate.Id.Value.ToString();",
      txOn ? null : `            ${dapperOpenConn(ns)}`,
      // Expected-version append (M-T6.98): continue from the version THIS
      // handle was folded to, not from a `MAX(version)` re-read here — a
      // re-read lets a handle loaded before another append keep a decision
      // taken on its stale fold.  A stale handle's append re-inserts a version
      // that exists and loses on the (stream_type, stream_id, version) key
      // (SQLSTATE 23505) — the RS-40 409, the same exception the guarded
      // relational / document upserts raise.
      "            var __version = aggregate._StreamVersion;",
      // A NEW stream is stamped from the principal; later appends carry the
      // loaded stream's tenant forward.
      ...(tenancy ? ["            if (__version == 0) aggregate._StampOnCreate();"] : []),
      "            foreach (var __ev in __pending)",
      "            {",
      "                __version++;",
      "                var __data = System.Text.Json.JsonSerializer.Serialize((object)__ev, __json);",
      "                try",
      "                {",
      `                    await conn.ExecuteAsync(new CommandDefinition("INSERT INTO ${table} (stream_type, stream_id, version, type, data, occurred_at${metaSel}) VALUES (@st, @sid, @version, @type, CAST(@data AS jsonb), now()${metaCols.map((c) => `, @${c}`).join("")})", new { st = "${streamType}", sid = __sid, version = __version, type = __ev.GetType().Name, data = __data${(tenancy?.metadata ?? []).map((m) => `, ${m.column} = aggregate.${N.prop(m.field)}`).join("")} }, ${txArg}cancellationToken: cancellationToken));`,
      "                }",
      '                catch (Npgsql.PostgresException __ex) when (__ex.SqlState == "23505")',
      "                {",
      `                    throw new ConcurrencyConflictException("${agg.name}", aggregate.Id.Value);`,
      "                }",
      "            }",
      // Transactional outbox: the durable events' outbox rows are INSERTed on
      // `__tx`, so they commit with the stream rows; only the rest dispatch
      // after the commit.
      ...(durable
        ? streamCaptureLines(
            ns,
            "            ",
            "_events.RecordDurableAsync(__pending, __tx, cancellationToken)",
            !!tenancy,
          )
        : []),
      "            aggregate._StreamVersion = __version;",
      "        }",
      ...audit.flush,
      txOn ? `        ${DAPPER_COMMIT_TX}` : null,
      ...(tenancy ? streamOriginFrameLines(ns, "        ") : []),
      `        foreach (var ev in ${durable ? "__afterCommit" : "__pending"}) await DomainEventDeferral.DispatchAsync(_events, ev, cancellationToken);`,
      "    }",
      "",
      `    private async Task<List<${agg.name}>> _LoadAllAsync(CancellationToken cancellationToken)`,
      "    {",
      `        ${dapperOpenConn(ns)}`,
      `        var __rows = (await conn.QueryAsync<EvRow>(new CommandDefinition("SELECT stream_id, type, data${metaSel} FROM ${table} WHERE stream_type = @st ORDER BY stream_id, version", new { st = "${streamType}" }, cancellationToken: cancellationToken))).ToList();`,
      `        return __rows`,
      "            .GroupBy(__r => __r.stream_id)",
      ...(tenancy
        ? [
            "            .Select(__stream =>",
            "            {",
            `                var __inst = ${agg.name}._FromEvents(new ${agg.name}Id(${parseId}), __stream.Select(RowToEvent).ToList());`,
            `                __inst._AdoptStreamTenant(${metaCols.map((c) => `__stream.First().${c}`).join(", ")});`,
            "                return __inst;",
            "            })",
          ]
        : [
            `            .Select(__stream => ${agg.name}._FromEvents(new ${agg.name}Id(${parseId}), __stream.Select(RowToEvent).ToList()))`,
          ]),
      "            .ToList();",
      "    }",
      "",
      "    private static IDomainEvent RowToEvent(EvRow __r)",
      "    {",
      "        return __r.type switch",
      "        {",
      ...rowToEventArms,
      '            _ => throw new InvalidOperationException($"Unknown event type: {__r.type}"),',
      "        };",
      "    }",
      ...findMethods.flatMap((m) => ["", m]),
      // Criterion reads (`<Query>Async`): a stream has no state columns, so
      // the folded aggregates answer it in memory, like the declared finds.
      ...inMemoryRunMethodLines(agg, retrievals, {
        loadAll: (ct) => [`var __all = await _LoadAllAsync(${ct});`],
        log: false,
      }),
      "}",
    ) + "\n"
  );
}

/** Dapper `<PackageReference>` rows for the deployable's csproj (replaces the
 *  EF Core package set). */
export const DAPPER_PROJECT_DEPS: readonly string[] = [
  `    <PackageReference Include="Dapper" Version="2.1.79" />`,
  `    <PackageReference Include="Npgsql" Version="10.0.3" />`,
];

/** Program.cs persistence wiring for Dapper — registers the NpgsqlDataSource
 *  (replaces the `AddDbContext` block).  `searchPath` (`dapperSearchPath`) puts
 *  the context schemas the migrations create the tables in on the connection's
 *  `search_path`, because the repositories name every table UNQUALIFIED.
 *  Empty means the server default search path. */
export function renderDapperConnectionSetup(searchPath: readonly string[] = []): readonly string[] {
  if (searchPath.length === 0) {
    return [
      `builder.Services.AddSingleton(Npgsql.NpgsqlDataSource.Create(`,
      `    builder.Configuration.GetConnectionString("Default")!));`,
    ];
  }
  return [
    `builder.Services.AddSingleton(Npgsql.NpgsqlDataSource.Create(`,
    `    new Npgsql.NpgsqlConnectionStringBuilder(builder.Configuration.GetConnectionString("Default")!)`,
    `    {`,
    `        SearchPath = ${JSON.stringify(searchPath.join(","))},`,
    `    }.ConnectionString));`,
  ];
}

const DATE_ONLY_HANDLER_PATH = `${ROLE_ROOT.Infrastructure}/Persistence/DateOnlyTypeHandler.cs`;

/** Wire the `DateOnly` type handler into a finished Dapper project iff some
 *  emitted C# names `DateOnly` — derived from use over the file map, so a
 *  project with no `date` field is byte-identical.  Registered right after the
 *  data source in `Program.cs`, before any repository can run a query. */
export function wireDapperDateOnlyHandler(out: Map<string, string>, ns: string): void {
  const program = out.get("Program.cs");
  if (program === undefined) return;
  const uses = [...out].some(([p, c]) => p.endsWith(".cs") && /\bDateOnly\b/.test(c));
  if (!uses) return;
  // The data source registration ends one of two ways — `renderDapperConnectionSetup`
  // with and without a connection `search_path`.
  const anchor = [
    `    builder.Configuration.GetConnectionString("Default")!));`,
    `    }.ConnectionString));`,
  ].find((a) => program.includes(a));
  if (anchor === undefined) return;
  out.set(DATE_ONLY_HANDLER_PATH, renderDapperDateOnlyHandler(ns));
  rewrite(
    out,
    "Program.cs",
    program.replace(
      anchor,
      `${anchor}\nDapper.SqlMapper.AddTypeHandler(new ${ns}.${ROLE_ROOT.Infrastructure}.Persistence.DateOnlyTypeHandler());`,
    ),
  );
}

/** `Infrastructure/Persistence/DateOnlyTypeHandler.cs` — teaches Dapper the
 *  Loom `date` scalar (`DateOnly`), which it cannot bind as a parameter on its
 *  own ("type System.DateOnly cannot be used as a parameter value").  Npgsql
 *  binds a `DateOnly` to `date` natively; a `date` column READS back as a
 *  `DateTime` at midnight through Dapper's untyped `GetValue`, whose calendar
 *  day is the stored one — no zone is applied to a `date`. */
function renderDapperDateOnlyHandler(ns: string): string {
  return lines(
    `namespace ${ns}.${ROLE_ROOT.Infrastructure}.Persistence;`,
    "",
    '/// <summary>Binds and reads the Loom <c>date</c> scalar (<see cref="DateOnly"/>).</summary>',
    "public sealed class DateOnlyTypeHandler : Dapper.SqlMapper.TypeHandler<DateOnly>",
    "{",
    "    public override void SetValue(System.Data.IDbDataParameter parameter, DateOnly value)",
    "    {",
    "        parameter.DbType = System.Data.DbType.Date;",
    "        parameter.Value = value;",
    "    }",
    "",
    "    public override DateOnly Parse(object value) =>",
    `        value is DateOnly d ? d : DateOnly.FromDateTime((${CS_NAME.DateTime})value);`,
    "}",
  );
}

/** `col DIR, …` — a list of order terms over the candidate's own columns. */
/** ORDER BY text; a text or enum column sorts by code point (`COLLATE "C"`,
 *  the one sort order — `src/ir/plan/sort-order.ts`). */
function dapperOrderSql(
  terms: readonly ReadOrderTerm[],
  codePoint: ReadonlySet<string> = new Set(),
): string {
  return terms
    .map(
      (t) =>
        `${sqlIdent(snake(t.field))}${codePoint.has(t.field) ? ' COLLATE \\"C\\"' : ""} ${t.direction === "desc" ? "DESC" : "ASC"}`,
    )
    .join(", ");
}
