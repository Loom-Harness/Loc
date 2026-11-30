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
// `raw()` fragment.

import { savePreconditionsOf, savePreconditionTokenField } from "../../ir/plan/index.js";
import { walkExprDeep } from "../../ir/util/walk.js";
import type { SaveWrite } from "../../ir/plan/save-preconditions.js";
import type {
  AggregateIR,
  ExprIR,
  FieldIR,
  SavePreconditionIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { snake } from "../../util/naming.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { renderSqlScalarExpr } from "../sql-pg-expr.js";
import { qIdent } from "../sql-pg.js";

const N = DOMAIN_NAMES.ts;

/** Marks one bound value in the rendered SQL until a spelling replaces it. */
const BIND = "\u0000";

/** A predicate rendered to SQL text with `BIND`-delimited bound values. */
export interface SavePreconditionSql {
  sql: string;
  /** The TypeScript expression of each bound value, in order of appearance. */
  binds: string[];
}

/** How the host names the pieces of a guarded write. */
export interface SavePreconditionHost {
  /** The SQL spelling of a stored column read of `field` (`persisted.<field>`). */
  stored(field: FieldIR): string;
  /** The expression naming the writer's instance (`aggregate`, `writer`). */
  writer: string;
  /** The local holding the token field's writer value (`expected`). */
  token: string;
}

/** The scalar a field's writer value binds as: money / decimal columns are
 *  `numeric`, which the drivers take as text; a datetime binds as its ISO text. */
function writerBind(f: FieldIR, access: string): string {
  const t: TypeIR = f.type.kind === "optional" ? f.type.inner : f.type;
  const optional = f.type.kind === "optional" || f.optional === true;
  if (t.kind === "primitive" && (t.name === "money" || t.name === "decimal")) {
    return optional ? `(${access} == null ? null : String(${access}))` : `String(${access})`;
  }
  if (t.kind === "primitive" && t.name === "datetime") {
    return optional ? `(${access} == null ? null : ${access}.toISOString())` : `${access}.toISOString()`;
  }
  return access;
}

/** The distinct errors the preconditions of `write` answer, in declaration order. */
export function savePreconditionErrors(agg: Pick<AggregateIR, "savePreconditions">, write: SaveWrite): string[] {
  return [...new Set(savePreconditionsOf(agg, write).map((p) => p.error))];
}

/** The `snake_case` column of a root scalar field (relational and embedded
 *  saving shapes). */
export function storedColumn(field: FieldIR): string {
  return qIdent(snake(field.name));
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

/** Render one precondition's predicate against `host`. */
function renderPredicate(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  predicate: ExprIR,
  host: SavePreconditionHost,
  binds: string[],
): string {
  const tokenName = savePreconditionTokenField(agg)?.name;
  const bind = (expr: string): string => {
    binds.push(expr);
    return `${BIND}${binds.length - 1}${BIND}`;
  };
  const writerOf = (name: string): string => {
    const field = agg.fields.find((f) => f.name === name);
    if (!field) return refusal(name);
    const access = name === tokenName ? host.token : `${host.writer}.${N.prop(name)}`;
    return bind(writerBind(field, access));
  };
  const storedOf = (name: string): string => {
    const field = agg.fields.find((f) => f.name === name);
    return field ? host.stored(field) : refusal(name);
  };
  return renderSqlScalarExpr(predicate, {
    columnFor: (name) => snake(name),
    read(e) {
      if (e.kind === "literal" && e.lit === "string") return bind(JSON.stringify(e.value));
      if (e.kind === "member" && e.receiver.kind === "ref" && e.receiver.refKind === "persisted") {
        return storedOf(e.member);
      }
      if (e.kind === "member" && e.receiver.kind === "this") return writerOf(e.member);
      if (e.kind === "ref" && e.refKind === "this-prop") return writerOf(e.name);
      return undefined;
    },
  });
}

function refusal(name: string): never {
  throw new Error(`save-time precondition reads '${name}', which is not a field of the aggregate`);
}

/** The predicate guarding `write` on `agg`: every precondition AND-ed, or null
 *  when the write is unguarded.  `only` renders one precondition alone. */
export function savePreconditionSql(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
  write: SaveWrite,
  host: SavePreconditionHost,
  only?: SavePreconditionIR,
): SavePreconditionSql | null {
  const preconditions = only ? [only] : savePreconditionsOf(agg, write);
  if (preconditions.length === 0) return null;
  const binds: string[] = [];
  const parts = preconditions.map((p) => renderPredicate(agg, p.predicate, host, binds));
  return { sql: parts.length === 1 ? parts[0]! : `(${parts.join(" AND ")})`, binds };
}

/** Escape SQL text for the inside of a JavaScript template literal. */
function templateText(text: string): string {
  return text.replace(/[\\`]|\$\{/g, (m) => `\\${m}`);
}

/** The Drizzle spelling: a `sql` template, each bound value interpolated. */
export function drizzlePrecondition(g: SavePreconditionSql): string {
  const body = g.sql
    .split(BIND)
    .map((piece, i) => (i % 2 === 1 ? `\${${g.binds[Number(piece)]}}` : templateText(piece)))
    .join("");
  return `sql\`${body}\``;
}

/** The MikroORM spelling: a `raw()` FilterQuery key with `?` placeholders. */
export function mikroPrecondition(g: SavePreconditionSql): string {
  const order: string[] = [];
  const text = g.sql
    .split(BIND)
    .map((piece, i) => {
      if (i % 2 === 0) return piece;
      order.push(g.binds[Number(piece)]!);
      return "?";
    })
    .join("");
  return `[raw(${JSON.stringify(text)}, [${order.join(", ")}])]: []`;
}

/** The fields whose WRITER value the preconditions of `write` read (a bare
 *  field or `this.<field>`), in first-read order. */
export function savePreconditionWriterFields(
  agg: Pick<AggregateIR, "savePreconditions">,
  write: SaveWrite,
): string[] {
  const out: string[] = [];
  for (const p of savePreconditionsOf(agg, write)) {
    walkExprDeep(p.predicate, (e) => {
      const name =
        e.kind === "member" && e.receiver.kind === "this"
          ? e.member
          : e.kind === "ref" && e.refKind === "this-prop"
            ? e.name
            : undefined;
      if (name !== undefined && !out.includes(name)) out.push(name);
    });
  }
  return out;
}
