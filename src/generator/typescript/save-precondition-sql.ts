// The save-time preconditions of an aggregate's UPDATE / DELETE, rendered as a
// SQL predicate for the two node persistence adapters.
//
// The decision — which preconditions guard which write, and which `token`
// field the write compares — is the plan fact
// (`src/ir/plan/save-preconditions.ts`).  This module only spells it: it
// renders the predicate through the shared Postgres scalar renderer
// (`renderSqlScalarExpr`), binding the two kinds of leaf itself:
//
//   - `persisted.<field>` is the stored column of the row being written;
//   - a bare field / `this.<field>` is the WRITER's value, bound as a
//     statement parameter.  It is read off the instance being saved, which a
//     persist-time `stamp` never mutates (the stamp overlays the row it
//     writes), so it is the value BEFORE the stamp runs.  The `token` field is
//     the client's `If-Match` echo, falling back to the loaded value.
//
// One predicate, two spellings: a Drizzle `sql` template and a MikroORM
// `raw()` fragment.  The shared decisions are
// `src/generator/_persistence/save-precondition-sql.ts`; this module is the
// TypeScript leaf of them.

import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import type { AggregateIR, FieldIR, SavePreconditionIR, TypeIR } from "../../ir/types/loom-ir.js";
import { columnOf } from "../../ir/util/column-name.js";
import {
  type SavePreconditionHost,
  type SavePreconditionLeaves,
  type SavePreconditionSql,
  savePreconditionSql as sharedSql,
  spellBinds,
  spellBindsWithText,
} from "../_persistence/save-precondition-sql.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { qIdent } from "../sql-pg.js";

export {
  type SavePreconditionHost,
  type SavePreconditionSql,
  savePreconditionErrors,
  savePreconditionWriterFields,
} from "../_persistence/save-precondition-sql.js";

import { T } from "./ts-symbols.js";

const N = DOMAIN_NAMES.ts;

/** The scalar a field's writer value binds as: money / decimal columns are
 *  `numeric`, which the drivers take as text; every other scalar (a datetime
 *  included, a `Date` the driver serialises) binds as itself. */
const LEAVES: SavePreconditionLeaves = {
  prop: (name) => N.prop(name),
  stringBind: (value) => JSON.stringify(value),
  writerBind(f: FieldIR, access: string): string {
    const t: TypeIR = f.type.kind === "optional" ? f.type.inner : f.type;
    const optional = f.type.kind === "optional" || f.optional === true;
    if (t.kind === "primitive" && (t.name === "money" || t.name === "decimal")) {
      return optional ? `(${access} == null ? null : String(${access}))` : `String(${access})`;
    }
    return access;
  },
};

/** The `snake_case` column of a root scalar field (relational and embedded
 *  saving shapes). */
export function storedColumn(field: FieldIR): string {
  return qIdent(columnOf(field));
}

/** The JSON read of a field of a document-shaped aggregate's `data` column,
 *  cast to the field's SQL scalar so it compares like a column. */
export function storedDocumentField(field: FieldIR): string {
  const t: TypeIR = field.type.kind === "optional" ? field.type.inner : field.type;
  const read = `("data" ->> '${field.name.replace(/'/g, "''")}')`;
  if (t.kind === "primitive") {
    switch (t.name) {
      case "int":
        return `${read}::integer`;
      case "long":
        return `${read}::bigint`;
      case "bool":
        return `${read}::boolean`;
      case "decimal":
      case "money":
        return `${read}::numeric`;
      case "datetime":
        return `${read}::timestamptz`;
      default:
        return read;
    }
  }
  return read;
}

/** The predicate guarding `write` on `agg`: every precondition AND-ed, or null
 *  when the write is unguarded.  `only` renders one precondition alone. */
export function savePreconditionSql(
  agg: AggregateIR,
  write: SaveWrite,
  host: SavePreconditionHost,
  only?: SavePreconditionIR,
): SavePreconditionSql | null {
  return sharedSql(agg, write, host, LEAVES, only);
}

/** Escape SQL text for the inside of a JavaScript template literal. */
function templateText(text: string): string {
  return text.replace(/[\\`]|\$\{/g, (m) => `\\${m}`);
}

/** The Drizzle spelling: a `sql` template, each bound value interpolated. */
export function drizzlePrecondition(g: SavePreconditionSql): string {
  const body = spellBindsWithText(g, (i) => `\${${g.binds[i]}}`, templateText);
  return `${T.sql}\`${body}\``;
}

/** The MikroORM spelling: a `raw()` FilterQuery key with `?` placeholders. */
export function mikroPrecondition(g: SavePreconditionSql): string {
  const order: string[] = [];
  const text = spellBinds(g, (i) => {
    order.push(g.binds[i]!);
    return "?";
  });
  return `[${T.raw}(${JSON.stringify(text)}, [${order.join(", ")}])]: []`;
}
