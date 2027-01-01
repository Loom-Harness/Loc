// migrations/row-security.json: the tables under row-level security and what each lets
// through (`src/ir/plan/row-security.ts`).  `platform/row-policies.ts` makes the policies.

import type { RowColumn, RowTest, RowValue } from "../../../ir/plan/row-openings.js";
import {
  claimSetting,
  type RowSecurityPlan,
  type SecuredTable,
  TENANT_SETTING,
} from "../../../ir/plan/row-security.js";
import type { ColumnType } from "../../../ir/types/migrations-ir.js";
import { TENANT_COLUMN } from "../../../util/tenant-names.js";
import { qIdent, renderPgType } from "../../sql-pg.js";

export const ROW_SECURITY_MANIFEST = "row-security.json";

/** A setting of the transaction.  One nobody made on a connection is null, and one that
 *  ended with its transaction the empty text, which is no value either. */
const setting = (name: string, type: ColumnType): string => {
  const text = `nullif(current_setting('${name}', true), '')`;
  return type.kind === "text" ? text : `${text}::${renderPgType(type).toLowerCase()}`;
};

const column = (c: RowColumn): string => `${qIdent(c.row)}.${qIdent(c.column)}`;

const value = (v: RowValue): string =>
  "column" in v
    ? column(v)
    : setting("claim" in v ? claimSetting(v.claim) : TENANT_SETTING, v.type);

function renderRowTest(test: RowTest): string {
  switch (test.kind) {
    case "equal":
      return `${column(test.column)} = ${value(test.to)}`;
    case "flag":
      return test.is ? column(test.column) : `not ${column(test.column)}`;
    case "exists":
      return `exists (select from ${qIdent(test.schema ?? "public")}.${qIdent(test.table)} ${qIdent(test.alias)} where ${renderRowTest(test.where)})`;
    case "all":
    case "any": {
      if (test.tests.length === 0) return String(test.kind === "all");
      const parts = test.tests.map(renderRowTest);
      return parts.length === 1
        ? parts[0]!
        : `(${parts.join(test.kind === "all" ? " and " : " or ")})`;
    }
  }
}

function renderSecured(t: SecuredTable) {
  const own = `"${TENANT_COLUMN}" = ${setting(TENANT_SETTING, t.tenantType)}`;
  const using = t.class === "mixed" ? `"${TENANT_COLUMN}" is null or ${own}` : own;
  const { read, write } = t.openings ?? {};
  return {
    schema: t.schema ?? "public",
    table: t.name,
    using,
    check: t.anyTenantWrites ? "true" : using,
    ...(read ? { shownToOthers: renderRowTest(read) } : {}),
    ...(write ? { changedByOthers: renderRowTest(write) } : {}),
  };
}

const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** What a transaction of one caller opens with, for a server in another stack: the tenant,
 *  and the claims the policies of `plan` compare. */
export const callerSettings = (plan: RowSecurityPlan): string[] => [
  TENANT_SETTING,
  ...plan.claims.map(claimSetting),
];

/** The policies `platform/row-policies.ts` makes for the app's `login`, as a script the
 *  owner of the tables runs after each migrate.  `schemas`: every schema the chains keep
 *  tables in, which platform work may all need. */
export function renderRowSecuritySql(
  plan: RowSecurityPlan,
  login: string,
  schemas: readonly string[],
): string {
  const app = qIdent(login);
  const role = `${login}_platform`;
  const platform = qIdent(role);
  const all = schemas.map(qIdent).join(", ");
  const named = (t: { schema?: string; name: string }) =>
    `${qIdent(t.schema ?? "public")}.${qIdent(t.name)}`;
  const names = [
    "row_security_tenant",
    "row_security_shared",
    "row_security_shared_write",
    "row_security_platform",
  ];
  const drops = (t: { schema?: string; name: string }) =>
    names.map((n) => `DROP POLICY IF EXISTS "${n}" ON ${named(t)};`);
  const secured = plan.secured.flatMap((t) => {
    const { using, check, shownToOthers, changedByOthers } = renderSecured(t);
    const policy = (name: string, clauses: string) =>
      `CREATE POLICY "${name}" ON ${named(t)} ${clauses};`;
    return [
      "",
      ...drops(t),
      policy("row_security_tenant", `TO ${app} USING (${using}) WITH CHECK (${check})`),
      ...(shownToOthers
        ? [policy("row_security_shared", `FOR SELECT TO ${app} USING (${shownToOthers})`)]
        : []),
      ...(changedByOthers
        ? [
            policy(
              "row_security_shared_write",
              `TO ${app} USING (${changedByOthers}) WITH CHECK (${changedByOthers})`,
            ),
          ]
        : []),
      policy("row_security_platform", `TO ${platform} USING (true) WITH CHECK (true)`),
      `ALTER TABLE ${named(t)} ENABLE ROW LEVEL SECURITY;`,
    ];
  });
  // A policy of another name stays, and goes on holding.
  const open = plan.open.flatMap((t) => [
    "",
    ...drops(t),
    "DO $$ BEGIN",
    `  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = ${literal(named(t))}::regclass) THEN`,
    `    ALTER TABLE ${named(t)} DISABLE ROW LEVEL SECURITY;`,
    "  END IF;",
    "END $$;",
  ]);
  const on = plan.secured.length > 0;
  const about = [
    `--   ${login}`,
    "--     what your server signs in as.  It exists already, owns nothing, is no superuser",
    "--     and has no BYPASSRLS.  Replace the name if yours is another.",
    `--   ${role}`,
    "--     sees the rows of every tenant.  Made here; the login may take it, and nobody",
    "--     signs in as it.",
    "--",
  ];
  const roles = [
    "",
    "DO $$ BEGIN",
    `  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = ${literal(role)}) THEN`,
    `    CREATE ROLE ${platform} NOLOGIN;`,
    "  END IF;",
    "END $$;",
    `GRANT ${platform} TO ${app} WITH INHERIT FALSE, SET TRUE;`,
    `GRANT USAGE ON SCHEMA ${all} TO ${platform};`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${all} TO ${platform};`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${all} TO ${platform};`,
  ];
  return `${[
    "-- Row-level security of the model.  Run it as the owner of the tables after each",
    "-- run of the chains.  It may run again at any time.  PostgreSQL 16 or later.",
    "--",
    ...(on ? about : []),
    "-- A migration that drops a column a policy reads, or changes its type, has to drop the",
    "-- policy first.",
    "BEGIN;",
    ...(on ? roles : []),
    ...secured,
    ...open,
    "",
    "COMMIT;",
  ].join("\n")}\n`;
}

export function renderRowSecurity(plan: RowSecurityPlan): string {
  const secured = plan.secured.map(renderSecured);
  const open = plan.open.map((t) => ({ schema: t.schema ?? "public", table: t.name }));
  return `${JSON.stringify({ secured, open }, null, 2)}\n`;
}
