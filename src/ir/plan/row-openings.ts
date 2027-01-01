// Which rows of another tenant a caller may reach, as the database is told it under
// `rowSecurity: on` (docs/tenancy.md, "Row-level security").
//
//   a shared row       a share rule of it holds (`allow [write] on X as x where …`)
//   a share record     its own rule holds: it is addressed to the caller
//   a membership       its user is the caller.  The registry's read rule looks there
//   a child row        its owner is reached so
//
// A test here is coarser than the rule it comes from, and never stricter: the filters in
// the queries decide, and a row they let through must not be held back below them.  What
// this module does not understand is left out of a conjunction, and makes a disjunction
// say nothing.  A share rule always keeps its tie to the row's tenant and its address
// (`shareProof`).
//
// A record is read inside a test under its own policies, which is what `exists` means in
// the model too.  The rules cannot go round in a circle (`loom.policy-row-cycle`), so
// neither can the policies, which Postgres would refuse.

import { PRINCIPAL_OPERATING_TENANT } from "../../util/principal.js";
import { tableNameFor } from "../../util/storage-names.js";
import type { AggregateIR, EnrichedBoundedContextIR, ExprIR, SystemIR } from "../types/loom-ir.js";
import type { ColumnShape, ColumnType, TableShape } from "../types/migrations-ir.js";
import { columnNamed } from "../util/column-name.js";
import { tableOwnerName } from "../util/inheritance.js";
import { membershipAggregateOf } from "../util/membership-aggregate.js";

/** A column of the row tested (`row` is its table's name) or of one a test looks up
 *  (`row` is its alias). */
export interface RowColumn {
  readonly row: string;
  readonly column: string;
}

/** What a column is compared with: another column, the tenant the caller works in, or a
 *  claim of theirs. */
export type RowValue =
  | RowColumn
  | { readonly tenant: true; readonly type: ColumnType }
  | { readonly claim: string; readonly type: ColumnType };

export type RowTest =
  | { readonly kind: "all" | "any"; readonly tests: readonly RowTest[] }
  | { readonly kind: "equal"; readonly column: RowColumn; readonly to: RowValue }
  | { readonly kind: "flag"; readonly column: RowColumn; readonly is: boolean }
  | {
      readonly kind: "exists";
      readonly schema?: string;
      readonly table: string;
      readonly alias: string;
      readonly where: RowTest;
    };

/** The rows of a table that are open to a caller of another tenant. */
export interface RowOpenings {
  readonly read?: RowTest;
  /** To change, and to add: a row that is added has to pass it. */
  readonly write?: RowTest;
}

type Access = keyof RowOpenings;

/** The principal's own id, which a membership is held under. */
const USER_ID = "id";

/** The types whose values read the same as a setting's text, a claim's and a column's. */
const COMPARED: ReadonlySet<ColumnType["kind"]> = new Set([
  "uuid",
  "int",
  "bigint",
  "text",
  "bool",
]);

/** A row a name in a rule stands for. */
interface Bound {
  readonly agg: AggregateIR;
  readonly row: string;
}

/** The openings of the tables of `ctx`, by table name.  `tables` are its chain's. */
export function contextRowOpenings(
  ctx: EnrichedBoundedContextIR,
  sys: Pick<SystemIR, "subdomains" | "tenancy">,
  tables: readonly TableShape[],
): ReadonlyMap<string, RowOpenings> {
  const shapes = new Map(tables.map((t) => [t.name, t]));
  const tableOf = (agg: AggregateIR): TableShape | undefined =>
    shapes.get(tableNameFor(tableOwnerName(agg, ctx.aggregates)));
  const member = membershipAggregateOf(sys);
  let aliases = 0;

  /** The openings of the row `bound`. */
  const ofAggregate = (bound: Bound, access: Access): RowTest | undefined => {
    const rules = ctx.policyRowRules.filter(
      (r) => r.aggregate === bound.agg.name && r.access === access,
    );
    const tests = rules.map((r) => testOf(r.where, new Map([["this", bound]])) ?? EVERY_ROW);
    if (
      access === "read" &&
      member?.context.name === ctx.name &&
      member.aggregate.name === bound.agg.name
    ) {
      const user = columnOf(bound, "user");
      if (user)
        tests.push({
          kind: "equal",
          column: user.at,
          to: { claim: USER_ID, type: user.shape.type },
        });
    }
    return tests.length === 0 ? undefined : { kind: "any", tests };
  };

  const columnOf = (
    { agg, row }: Bound,
    field: string,
  ): { at: RowColumn; shape: ColumnShape } | undefined => {
    const known = field === "id" || agg.fields.some((f) => f.name === field);
    const column = field === "id" ? "id" : known ? columnNamed(agg.fields, field) : undefined;
    const shape = tableOf(agg)?.columns.find((c) => c.name === column);
    return shape && COMPARED.has(shape.type.kind)
      ? { at: { row, column: shape.name }, shape }
      : undefined;
  };

  const fieldOf = (e: ExprIR, rows: ReadonlyMap<string, Bound>) => {
    if (e.kind !== "member") return undefined;
    const { receiver } = e;
    const bound =
      receiver.kind === "this"
        ? rows.get("this")
        : receiver.kind === "ref" && receiver.refKind === "row"
          ? rows.get(receiver.name)
          : undefined;
    return bound && columnOf(bound, e.member);
  };

  const callerValue = (e: ExprIR, type: ColumnType): RowValue | undefined => {
    if (e.kind !== "member" || e.receiver.kind !== "ref" || e.receiver.refKind !== "current-user")
      return undefined;
    return e.member === PRINCIPAL_OPERATING_TENANT || e.member === sys.tenancy?.claimField
      ? { tenant: true, type }
      : { claim: e.member, type };
  };

  const equalOf = (
    left: ExprIR,
    right: ExprIR,
    rows: ReadonlyMap<string, Bound>,
  ): RowTest | undefined => {
    const column = fieldOf(left, rows);
    if (!column) return undefined;
    const other = fieldOf(right, rows);
    if (other) {
      // Two absent values are equal in the model and not in SQL.
      const comparable =
        column.shape.type.kind === other.shape.type.kind &&
        !(column.shape.nullable && other.shape.nullable);
      return comparable ? { kind: "equal", column: column.at, to: other.at } : undefined;
    }
    const to = callerValue(right, column.shape.type);
    return to && { kind: "equal", column: column.at, to };
  };

  /** What `e` says that a policy can ask too; undefined when that is nothing. */
  const testOf = (e: ExprIR, rows: ReadonlyMap<string, Bound>): RowTest | undefined => {
    if (e.kind === "paren") return testOf(e.inner, rows);
    if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
      const tests = [testOf(e.left, rows), testOf(e.right, rows)].filter((t) => t !== undefined);
      if (e.op === "||") return tests.length === 2 ? { kind: "any", tests } : undefined;
      return tests.length === 0 ? undefined : { kind: "all", tests };
    }
    if (e.kind === "binary" && e.op === "==")
      return equalOf(e.left, e.right, rows) ?? equalOf(e.right, e.left, rows);
    const negated = e.kind === "unary" && e.op === "!";
    const flag = fieldOf(negated ? e.operand : e, rows);
    if (flag?.shape.type.kind === "bool" && !flag.shape.nullable)
      return { kind: "flag", column: flag.at, is: !negated };
    return e.kind === "exists" ? existsOf(e, rows) : undefined;
  };

  const existsOf = (
    e: Extract<ExprIR, { kind: "exists" }>,
    rows: ReadonlyMap<string, Bound>,
  ): RowTest | undefined => {
    // A record another context holds, or one read past its filters, is not asked for here.
    const agg = e.context === undefined && ctx.aggregates.find((a) => a.name === e.aggregate);
    const table = agg && tableOf(agg);
    if (!agg || !table || e.ignoring !== undefined) return undefined;
    const alias = `row_${++aliases}`;
    const where = testOf(e.where, new Map([...rows, [e.binding, { agg, row: alias }]]));
    return where && { kind: "exists", schema: table.schema, table: table.name, alias, where };
  };

  const out = new Map<string, RowOpenings>();
  const put = (table: TableShape, of: (access: Access) => RowTest | undefined): void => {
    const ask = (access: Access): RowTest | undefined => {
      aliases = 0;
      return of(access);
    };
    const [read, write] = [ask("read"), ask("write")];
    if (read || write)
      out.set(table.name, { ...(read ? { read } : {}), ...(write ? { write } : {}) });
  };
  for (const agg of ctx.aggregates) {
    const table = tableOf(agg);
    if (table) put(table, (access) => ofAggregate({ agg, row: table.name }, access));
  }
  // A child table's key to its owner names the tenant as well (`FKShape.tenantColumn`).
  // An owner may itself be a child, so the test climbs to the aggregate.
  const roots = new Map(
    ctx.aggregates.flatMap((agg) => {
      const table = tableOf(agg);
      return table && out.has(table.name) ? [[table.name, agg] as const] : [];
    }),
  );
  const climb = (table: TableShape, row: string, access: Access): RowTest | undefined => {
    const agg = roots.get(table.name);
    if (agg) return ofAggregate({ agg, row }, access);
    const owners = table.foreignKeys.flatMap((key): RowTest[] => {
      const owner = key.tenantColumn === undefined ? undefined : shapes.get(key.refTable);
      if (!owner) return [];
      const alias = `row_${++aliases}`;
      const held = climb(owner, alias, access);
      if (!held) return [];
      const link: RowTest = {
        kind: "equal",
        column: { row: alias, column: "id" },
        to: { row, column: key.column },
      };
      return [
        {
          kind: "exists",
          schema: owner.schema,
          table: owner.name,
          alias,
          where: { kind: "all", tests: [link, held] },
        },
      ];
    });
    return owners.length === 0 ? undefined : { kind: "any", tests: owners };
  };
  for (const table of tables) {
    if (!roots.has(table.name)) put(table, (access) => climb(table, table.name, access));
  }
  return out;
}

/** A rule none of which a policy can ask.  The filters alone hold its rows. */
const EVERY_ROW: RowTest = { kind: "all", tests: [] };

/** The claims of the caller that `openings` ask for, each once. */
export function claimsAsked(openings: Iterable<RowOpenings>): string[] {
  const claims = new Set<string>();
  const visit = (test: RowTest): void => {
    if (test.kind === "all" || test.kind === "any") test.tests.forEach(visit);
    else if (test.kind === "exists") visit(test.where);
    else if (test.kind === "equal" && "claim" in test.to) claims.add(test.to.claim);
  };
  for (const { read, write } of openings) for (const t of [read, write]) if (t) visit(t);
  return [...claims].sort();
}
