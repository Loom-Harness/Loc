// The Java spelling of an aggregate's guarded write (save-time preconditions,
// `src/ir/plan/save-preconditions.ts`; shared decisions in
// `src/generator/_persistence/save-precondition-sql.ts`).
//
// JPA writes a managed entity at flush with its own `UPDATE … WHERE id = ?`,
// which carries no caller-supplied predicate.  The guard is therefore a native
// statement of its own, in the SAME transaction as the write: a no-op
// `UPDATE … SET id = id WHERE id = ?1 AND <predicate>` that locks the row it
// matches until the transaction ends.  Zero affected rows on a row that exists
// means the stored row no longer satisfies the predicate, and the declared
// error is raised before anything is written; one row means the predicate held
// and the row stays locked, so the flush that follows is atomic with the check.
// A delete takes the same lock-and-check ahead of `jpa.delete`, which keeps the
// part rows' cascade.
//
// The statements run with `FlushModeType.COMMIT`: the entity already carries
// the writer's mutation, and a flush ahead of the guard would write it and
// fire the `@PreUpdate` stamps before `persisted.<field>` is read.  So the
// writer's value of a field is read off the entity BEFORE any stamp runs, and
// the stored row is the one the load saw.

import { aggregateTableName } from "../../../ir/enrich/storage-names.js";
import { savePreconditionTokenField } from "../../../ir/plan/index.js";
import type { SaveWrite } from "../../../ir/plan/save-preconditions.js";
import type { AggregateIR, FieldIR } from "../../../ir/types/loom-ir.js";
import { type AggPool, discriminatorValue } from "../../../ir/util/inheritance.js";
import { snake } from "../../../util/naming.js";
import { javaProjectRef } from "../../_imports/java.js";
import {
  type SavePreconditionHost,
  type SavePreconditionLeaves,
  type SavePreconditionSql,
  saveFailureSteps,
  savePreconditionSql,
  spellBinds,
} from "../../_persistence/save-precondition-sql.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { sqlRestrictionIdent } from "../sql-ident.js";

const N = DOMAIN_NAMES.java;

/** The local holding the token field's writer value. */
const EXPECTED_LOCAL = "__expectedVersion";

/** The Java value a field's writer value binds as: an enum is stored as its
 *  constant name (its codec's wire spelling when a constant had to be mangled)
 *  and an id as its raw value; every other root scalar binds as itself.  An
 *  optional field is read null-safely. */
function leavesFor(mangledEnums: ReadonlySet<string>): SavePreconditionLeaves {
  return {
    prop: (name) => `${N.prop(name)}()`,
    stringBind: (value) => JSON.stringify(value),
    writerBind(f: FieldIR, access: string): string {
      const optional = f.type.kind === "optional" || f.optional === true;
      const t = f.type.kind === "optional" ? f.type.inner : f.type;
      const convert = (v: string): string | undefined => {
        if (t.kind === "enum") {
          return mangledEnums.has(t.name)
            ? `new ${javaProjectRef(t.name, "enum")}.Codec().convertToDatabaseColumn(${v})`
            : `${v}.name()`;
        }
        if (t.kind === "id") return `${v}.value()`;
        return undefined;
      };
      const converted = convert(access);
      if (converted === undefined) return access;
      return optional ? `(${access} == null ? null : ${converted})` : converted;
    },
  };
}

/** What the guard reads off the repository's context. */
export interface JpaGuardCtx {
  /** The schema the aggregate's table lives in; absent for the default schema. */
  schema?: string;
  /** The aggregate pool, to resolve a TPH concrete's shared table + `kind`. */
  pool?: AggPool;
  /** Enums whose Java constants are mangled (stored through their codec). */
  mangledEnums?: ReadonlySet<string>;
}

function hostFor(): SavePreconditionHost {
  return {
    stored: (field) => sqlRestrictionIdent(snake(field.name)),
    writer: "aggregate",
    token: EXPECTED_LOCAL,
  };
}

/** The `String` literal of `sql` with its bound values spelled `?<n>` (`?1` is
 *  the row id), and the argument list that follows it. */
function statement(sql: string, g: SavePreconditionSql | null): string {
  const tail = g ? ` AND (${spellBinds(g, (i) => `?${i + 2}`)})` : "";
  return JSON.stringify(`${sql}${tail}`);
}

function args(g: SavePreconditionSql | null): string {
  return ["__id", ...(g?.binds ?? [])].join(", ");
}

/** True when the repository's writes take the version the client named: some
 *  precondition compares a `token` field against the stored row. */
export function takesExpectedVersion(
  agg: Pick<AggregateIR, "fields" | "savePreconditions">,
): boolean {
  return savePreconditionTokenField(agg) !== undefined;
}

/** The helper methods the guarded writes call: one runs a lock-and-check
 *  statement, one counts the rows a probe matches. */
export function guardHelperLines(): string[] {
  return [
    `    private int _runGuard(String sql, Object... args) {`,
    `        var q = em.createNativeQuery(sql).setFlushMode(jakarta.persistence.FlushModeType.COMMIT);`,
    `        for (int i = 0; i < args.length; i++) q.setParameter(i + 1, args[i]);`,
    `        return q.executeUpdate();`,
    `    }`,
    ``,
    `    private boolean _guardHolds(String sql, Object... args) {`,
    `        var q = em.createNativeQuery(sql).setFlushMode(jakarta.persistence.FlushModeType.COMMIT);`,
    `        for (int i = 0; i < args.length; i++) q.setParameter(i + 1, args[i]);`,
    `        return ((Number) q.getSingleResult()).longValue() > 0;`,
    `    }`,
    ``,
  ];
}

/** The `_guard<Write>` method of `agg`, or none when `write` is unguarded.  It
 *  raises the declared error when the stored row exists and no longer
 *  satisfies the preconditions; a row not stored yet (an insert) is never
 *  guarded. */
export function guardMethodLines(agg: AggregateIR, write: SaveWrite, ctx: JpaGuardCtx): string[] {
  const leaves = leavesFor(ctx.mangledEnums ?? new Set());
  const host = hostFor();
  const guard = savePreconditionSql(agg, write, host, leaves);
  if (!guard) return [];
  const pool = ctx.pool ?? [agg];
  const table = sqlRestrictionIdent(aggregateTableName(agg, pool));
  const qualified = ctx.schema ? `${sqlRestrictionIdent(ctx.schema)}.${table}` : table;
  const kind = discriminatorValue(agg, pool);
  const kindGuard = kind ? ` AND kind = '${kind}'` : "";
  const where = `WHERE id = ?1${kindGuard}`;
  const token = savePreconditionTokenField(agg);
  const name = write === "update" ? "_guardUpdate" : "_guardDelete";
  const raise = (error: string): string =>
    `throw new SavePreconditionException(${JSON.stringify(error)}, ${JSON.stringify(agg.name)}, __id);`;
  const steps = saveFailureSteps(agg, write).map((step) => {
    if (!step.probe) return `        ${raise(step.error)}`;
    const probe = savePreconditionSql(agg, write, host, leaves, step.probe)!;
    return `        if (!_guardHolds(${statement(`SELECT count(*) FROM ${qualified} ${where}`, probe)}, ${args(probe)})) ${raise(step.error)}`;
  });
  return [
    `    private void ${name}(${javaProjectRef(agg.name)} aggregate, Integer expectedVersion) {`,
    `        var __id = aggregate.id().value();`,
    ...(token
      ? [
          `        var ${EXPECTED_LOCAL} = expectedVersion != null ? expectedVersion : aggregate.${N.prop(token.name)}();`,
        ]
      : []),
    `        if (_runGuard(${statement(`UPDATE ${qualified} SET id = id ${where}`, guard)}, ${args(guard)}) > 0) return;`,
    `        if (!_guardHolds(${JSON.stringify(`SELECT count(*) FROM ${qualified} ${where}`)}, __id)) return;`,
    ...steps,
    `    }`,
    ``,
  ];
}
