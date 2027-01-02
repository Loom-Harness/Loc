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
import { type RowSecurityManifest, rowSecuritySql } from "../../row-security-sql.js";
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

/** What a transaction of one caller opens with, for a server in another stack: the tenant,
 *  and the claims the policies of `plan` compare. */
export const callerSettings = (plan: RowSecurityPlan): string[] => [
  TENANT_SETTING,
  ...plan.claims.map(claimSetting),
];

/** What `platform/row-policies.ts` makes for the app's `login`, as a script the owner of the
 *  tables runs after each migrate. */
export const renderRowSecuritySql = (
  plan: RowSecurityPlan,
  login: string,
  schemas: readonly string[],
): string => rowSecuritySql(manifestOf(plan), login, schemas);

const manifestOf = (plan: RowSecurityPlan): RowSecurityManifest => ({
  secured: plan.secured.map(renderSecured),
  open: plan.open.map((t) => ({ schema: t.schema ?? "public", table: t.name })),
});

export const renderRowSecurity = (plan: RowSecurityPlan): string =>
  `${JSON.stringify(manifestOf(plan), null, 2)}\n`;
