// The script that puts the tables of migrations/row-security.json under row-level security:
// for the owner of a database whose server is no generated app, and for a database that runs
// in the process of its app (`app-login-sql.ts`).

import { qIdent } from "./sql-pg.js";

interface RowTable {
  readonly schema: string;
  readonly table: string;
}

/** migrations/row-security.json. */
export interface RowSecurityManifest {
  /** `using`: which rows are seen; `check`: which may be written.  Of the rows of another
   *  tenant, the caller sees `shownToOthers` and writes `changedByOthers`. */
  readonly secured: readonly (RowTable & {
    readonly using: string;
    readonly check: string;
    readonly shownToOthers?: string;
    readonly changedByOthers?: string;
  })[];
  readonly open: readonly RowTable[];
}

const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** The policies `platform/row-policies.ts` makes for the app's `login`, as a script the
 *  owner of the tables runs after each migrate.  `schemas`: every schema the chains keep
 *  tables in, which platform work may all need. */
export function rowSecuritySql(
  { secured: tables, open: others }: RowSecurityManifest,
  login: string,
  schemas: readonly string[],
): string {
  const app = qIdent(login);
  const role = `${login}_platform`;
  const platform = qIdent(role);
  const all = schemas.map(qIdent).join(", ");
  const named = (t: RowTable) => `${qIdent(t.schema)}.${qIdent(t.table)}`;
  const names = [
    "row_security_tenant",
    "row_security_shared",
    "row_security_shared_write",
    "row_security_platform",
  ];
  const drops = (t: RowTable) => names.map((n) => `DROP POLICY IF EXISTS "${n}" ON ${named(t)};`);
  const secured = tables.flatMap((t) => {
    const { using, check, shownToOthers, changedByOthers } = t;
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
  const open = others.flatMap((t) => [
    "",
    ...drops(t),
    "DO $$ BEGIN",
    `  IF NOT EXISTS (SELECT FROM pg_policy WHERE polrelid = ${literal(named(t))}::regclass) THEN`,
    `    ALTER TABLE ${named(t)} DISABLE ROW LEVEL SECURITY;`,
    "  END IF;",
    "END $$;",
  ]);
  const on = tables.length > 0;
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
