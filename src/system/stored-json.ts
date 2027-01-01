// ---------------------------------------------------------------------------
// Stored JSON — what the JSON columns of a context's tables hold, and what a
// model change means for the rows already there.
//
// A `shape: document` aggregate is one JSONB value, and `shape: embedded` folds
// its parts and value objects into JSONB columns, so a field inside them has no
// column of its own and a change to it derives no schema step.  The chain
// records the shape of each such column, and a change is treated as the same
// change to a relational column is: an optional field is just recorded, a new
// field with a constant default is filled into the stored rows, and a change
// the stored rows do not fit is refused with the statement to complete.
// ---------------------------------------------------------------------------

import { isConstantDefault, storedTypeShape } from "../ir/plan/stored-events.js";
import type {
  AggregateIR,
  ContainmentIR,
  EnrichedBoundedContextIR,
  FieldIR,
} from "../ir/types/loom-ir.js";
import type {
  StoredFieldShape,
  StoredJsonShape,
  StoredTypeShape,
  TableShape,
} from "../ir/types/migrations-ir.js";
import { columnNamingInForce, columnOf, valueColumn } from "../ir/util/column-name.js";
import { ROW_VERSION_FIELD } from "../util/row-version.js";

/** A field's constant default as the JSON the document writer stores: numbers
 *  and booleans as themselves, `money` / `decimal` / `long` and everything else as text.
 *  Undefined when it has none, or not a constant one. */
function defaultJson(f: FieldIR): string | undefined {
  const type = f.type.kind === "optional" ? f.type.inner : f.type;
  const e = f.default;
  if (!e || !isConstantDefault(e)) return undefined;
  if (e.kind === "ref") return JSON.stringify(e.name);
  if (e.kind === "list") return "[]";
  const literal = e.kind === "unary" ? e.operand : e;
  if (literal.kind !== "literal") return undefined;
  const text = `${e.kind === "unary" ? e.op : ""}${literal.value}`;
  const name = type.kind === "primitive" ? type.name : undefined;
  return name === "int" || name === "bool" ? text : JSON.stringify(text);
}

/** The shape of an aggregate's (or part's) JSON object. */
function objectShape(
  name: string,
  node: { fields: readonly FieldIR[]; contains: readonly ContainmentIR[] },
  agg: AggregateIR,
  ctx: EnrichedBoundedContextIR,
): StoredTypeShape {
  return {
    kind: "record",
    name,
    fields: [
      ...node.fields.map((f): StoredFieldShape => {
        const optional = f.optional || f.type.kind === "optional";
        const json = defaultJson(f);
        return {
          name: f.name,
          type: storedTypeShape(f.type, ctx),
          ...(optional ? { optional: true as const } : {}),
          ...(json !== undefined ? { default: json } : {}),
        };
      }),
      ...node.contains.map(
        (c): StoredFieldShape => ({
          name: c.name,
          type: containmentShape(c, agg, ctx),
          ...(c.optional ? { optional: true as const } : {}),
        }),
      ),
    ],
  };
}

function containmentShape(
  c: ContainmentIR,
  agg: AggregateIR,
  ctx: EnrichedBoundedContextIR,
): StoredTypeShape {
  const part = agg.parts.find((p) => p.name === c.partName);
  const one: StoredTypeShape = part
    ? objectShape(part.name, part, agg, ctx)
    : { kind: "scalar", name: c.partName };
  return c.collection ? { kind: "array", element: one } : one;
}

/** The JSON columns of `agg`'s own table: a document's `data`, or the parts
 *  and value-object lists an embedded aggregate folds in (a single value object
 *  is leaf columns there, so the table has no column of the field's name). */
export function storedJsonOf(
  agg: AggregateIR,
  ctx: EnrichedBoundedContextIR,
  table: TableShape,
  shape: "embedded" | "document",
): StoredJsonShape[] {
  const at = { table: table.name, ...(table.schema !== undefined ? { schema: table.schema } : {}) };
  if (shape === "document") {
    return [{ ...at, column: "data", type: objectShape(agg.name, agg, agg, ctx) }];
  }
  const columns = agg.fields.flatMap((f): StoredJsonShape[] => {
    const type = storedTypeShape(f.type, ctx);
    const leaf = type.kind === "array" ? type.element : type;
    if (leaf.kind !== "record") return [];
    const stored = table.columns.find((c) => c.name === columnOf(f));
    if (!stored) return [];
    const sqlArray = stored.type.kind === "array" ? { sqlArray: true as const } : {};
    return [{ ...at, column: columnOf(f), type, ...sqlArray }];
  });
  const parts = agg.contains.map(
    (c): StoredJsonShape => ({
      ...at,
      column: valueColumn(c.name),
      type: containmentShape(c, agg, ctx),
    }),
  );
  return [...columns, ...parts];
}

/** What a change to one JSON column asks of its stored rows. */
export interface StoredJsonChange {
  shape: StoredJsonShape;
  /** What the stored rows do not fit, one line each; empty when `fill` alone
   *  (or nothing) brings them along. */
  violations: string[];
  /** The value that brings a stored one along, over the column.  With a
   *  violation it holds a placeholder to complete. */
  value?: string;
}

/** `before` without the version counter of a document that no longer shows it.  A live
 *  backend reads the counter from the row's column, so the copy inside the stored document
 *  can stay where it is. */
function withoutHiddenCounter(before: StoredTypeShape, after: StoredTypeShape): StoredTypeShape {
  if (before.kind !== "record" || after.kind !== "record") return before;
  const counter = before.fields.find((f) => f.name === ROW_VERSION_FIELD && f.default === "1");
  if (counter === undefined || after.fields.some((f) => f.name === ROW_VERSION_FIELD))
    return before;
  if (columnNamingInForce() === "field-name") return before;
  return { ...before, fields: before.fields.filter((f) => f !== counter) };
}

/** Judge every JSON column both snapshots hold.  A column gone or new is the
 *  table diff's concern. */
export function storedJsonChanges(
  before: readonly StoredJsonShape[],
  after: readonly StoredJsonShape[],
): StoredJsonChange[] {
  return after.flatMap((shape): StoredJsonChange[] => {
    const held = before.find(
      (b) => b.table === shape.table && b.schema === shape.schema && b.column === shape.column,
    );
    if (!held) return [];
    const old =
      shape.column === "data"
        ? { ...held, type: withoutHiddenCounter(held.type, shape.type) }
        : held;
    const violations: string[] = [];
    const column = shape.column;
    const value =
      shape.sqlArray && old.type.kind === "array" && shape.type.kind === "array"
        ? sqlArrayValue(column, old.type.element, shape.type.element, violations)
        : typeValue(column, old.type, shape.type, shape.column, violations, 0);
    if (violations.length === 0 && value === undefined) return [];
    return [{ shape, violations, ...(value !== undefined ? { value } : {}) }];
  });
}

const PLACEHOLDER = "to_jsonb('…'::text)";
const sqlText = (text: string): string => `'${text.replaceAll("'", "''")}'`;

function sqlArrayValue(
  column: string,
  before: StoredTypeShape,
  after: StoredTypeShape,
  violations: string[],
): string | undefined {
  const element = typeValue("e0.v", before, after, `${column}[]`, violations, 1);
  return element === undefined
    ? undefined
    : `ARRAY(SELECT ${element} FROM unnest(${column}) WITH ORDINALITY AS e0(v, n) ORDER BY e0.n)`;
}

/** The expression that brings the JSON value `value` from `before` to `after`,
 *  or undefined when it already fits. */
function typeValue(
  value: string,
  before: StoredTypeShape,
  after: StoredTypeShape,
  path: string,
  violations: string[],
  depth: number,
): string | undefined {
  if (before.kind === "record" && after.kind === "record") {
    return recordValue(value, before.fields, after.fields, path, violations, depth);
  }
  if (before.kind === "array" && after.kind === "array") {
    const e = `e${depth}`;
    const element = typeValue(
      `${e}.v`,
      before.element,
      after.element,
      `${path}[]`,
      violations,
      depth + 1,
    );
    if (element === undefined) return undefined;
    return (
      `(SELECT coalesce(jsonb_agg(${element} ORDER BY ${e}.n), '[]'::jsonb) ` +
      `FROM jsonb_array_elements(${value}) WITH ORDINALITY AS ${e}(v, n))`
    );
  }
  if (before.kind === "enum" && after.kind === "enum" && before.name === after.name) {
    const gone = before.values.filter((v) => !after.values.includes(v));
    violations.push(...gone.map((v) => `${path}: enum value ${v} removed`));
    return undefined;
  }
  if (spell(before) !== spell(after)) {
    violations.push(`${path}: retyped from ${spell(before)} to ${spell(after)}`);
    return PLACEHOLDER;
  }
  return undefined;
}

function recordValue(
  value: string,
  before: readonly StoredFieldShape[],
  after: readonly StoredFieldShape[],
  path: string,
  violations: string[],
  depth: number,
): string | undefined {
  /** Fields a stored object may lack: laid down under it, so one it has wins. */
  const missing: string[] = [];
  /** Fields rebuilt from their stored value. */
  const changed: string[] = [];
  const gone = before.filter((b) => !after.some((a) => a.name === b.name));
  const added = after.filter((a) => !before.some((b) => b.name === a.name));
  // One field gone and one of the same type added reads as a rename.
  const renamed =
    gone.length === 1 &&
    added.length === 1 &&
    JSON.stringify(gone[0]!.type) === JSON.stringify(added[0]!.type)
      ? { from: gone[0]!.name, to: added[0]!.name }
      : undefined;
  for (const f of gone) violations.push(`${path}.${f.name}: removed or renamed`);
  if (renamed) {
    violations.push(`${path}.${renamed.to}: added in its place`);
    changed.push(`${sqlText(renamed.to)}, ${value}->${sqlText(renamed.from)}`);
  } else {
    for (const f of added) {
      if (f.optional) continue;
      const fill = f.default ?? (f.type.kind === "array" ? "[]" : undefined);
      if (fill === undefined) {
        violations.push(`${path}.${f.name}: added, and neither optional nor defaulted`);
      }
      missing.push(
        `${sqlText(f.name)}, ${fill === undefined ? PLACEHOLDER : `${sqlText(fill)}::jsonb`}`,
      );
    }
  }
  const nested: string[] = [];
  for (const f of after) {
    const old = before.find((b) => b.name === f.name);
    if (!old) continue;
    const at = `${value}->${sqlText(f.name)}`;
    if (old.optional && !f.optional) {
      violations.push(`${path}.${f.name}: optional became required`);
      nested.push(
        `CASE WHEN coalesce(${at}, 'null') = 'null' THEN jsonb_build_object(${sqlText(f.name)}, ${PLACEHOLDER}) ELSE '{}' END`,
      );
    }
    const inner = typeValue(at, old.type, f.type, `${path}.${f.name}`, violations, depth);
    if (inner === undefined) continue;
    // Absent and null stay as they are.
    nested.push(
      `CASE WHEN coalesce(${at}, 'null') = 'null' THEN '{}' ELSE jsonb_build_object(${sqlText(f.name)}, ${inner}) END`,
    );
  }
  // `->` binds like `||`, so a nested value keeps its own parentheses.
  const bare = gone.length === 0 && !value.includes("->");
  const kept = bare ? value : `(${value}${gone.map((f) => ` - ${sqlText(f.name)}`).join("")})`;
  const parts = [
    ...(missing.length > 0 ? [`jsonb_build_object(${missing.join(", ")})`] : []),
    kept,
    ...(changed.length > 0 ? [`jsonb_build_object(${changed.join(", ")})`] : []),
    ...nested,
  ];
  return parts.length === 1 && gone.length === 0 ? undefined : parts.join(" || ");
}

function spell(t: StoredTypeShape): string {
  return t.kind === "array" ? `${spell(t.element)}[]` : t.name;
}

/** What a declared `Agg.<from> -> <to>` does to a document's own field: the
 *  shape with the field renamed and the value that moves its key.  Undefined
 *  when the step is not one for this column (or was made before). */
export function withRenamedField(
  before: StoredJsonShape,
  after: StoredJsonShape,
  from: string,
  to: string,
): { shape: StoredJsonShape; value: string } | undefined {
  if (before.type.kind !== "record" || after.type.kind !== "record") return undefined;
  const has = (t: { fields: readonly StoredFieldShape[] }, name: string): boolean =>
    t.fields.some((f) => f.name === name);
  if (!has(before.type, from) || has(before.type, to) || !has(after.type, to)) return undefined;
  if (before.column !== "data") return undefined;
  const fields = before.type.fields.map((f) => (f.name === from ? { ...f, name: to } : f));
  return {
    shape: { ...before, type: { ...before.type, fields } },
    value:
      `(${before.column} - ${sqlText(from)}) || ` +
      `jsonb_build_object(${sqlText(to)}, ${before.column}->${sqlText(from)})`,
  };
}
