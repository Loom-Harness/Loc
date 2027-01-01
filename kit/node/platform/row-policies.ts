// Row-level security: the policies the model asks for (`rowSecurity: on`), kept in the
// database by the migrator, and what the app checks of them.
//
// migrations/row-security.json lists the tables.  After each migrate the owner brings
// the database in line with it, so the policies are no entries of a migration chain.
// Two roles are named in them:
//
//   the app's login     sees the rows its `row_security_tenant` policy lets through: those
//                       of the tenant set on the transaction (`app.tenant`).  A table with
//                       rows that are shared beyond their tenant, or held by a user in
//                       several, has `row_security_shared…` policies beside it
//   <login>_platform    sees every row.  Nobody signs in as it: the login may take it
//                       (`SET ROLE`), and has none of its rights until it does
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Runs one statement, on whichever connection the caller holds. */
export type Query = (statement: string) => Promise<readonly unknown[]>;

interface RowSecurity {
  /** Under policies.  `using`: which rows are seen; `check`: which may be written.  Of the
   *  rows of another tenant, the caller sees `shownToOthers` and writes `changedByOthers`. */
  secured: {
    schema: string;
    table: string;
    using: string;
    check: string;
    shownToOthers?: string;
    changedByOthers?: string;
  }[];
  /** Under none: `rowSecurity: off` takes away what was there. */
  open: { schema: string; table: string }[];
}

interface Found {
  schema: string;
  table: string;
  enabled: boolean;
  /** `said`: the clauses it was made with, which the migrator keeps as its comment:
   *  Postgres answers an expression in a spelling of its own. */
  policies: { name: string; said: string | null }[];
}

const id = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const text = (value: string): string => `'${value.replaceAll("'", "''")}'`;
const named = (t: { schema: string; table: string }): string => `${id(t.schema)}.${id(t.table)}`;

const readRowSecurity = (root: string): RowSecurity =>
  JSON.parse(readFileSync(join(root, "row-security.json"), "utf8")) as RowSecurity;

/** Every policy of the app is named so; the migrator leaves one of another name alone. */
const OURS = "row_security_";

/** The role `login` takes to see the rows of every tenant. */
export const platformRoleOf = (login: string): string => `${login}_platform`;

/** The policies `t` is to have, by name. */
const wanted = (t: RowSecurity["secured"][number], login: string): ReadonlyMap<string, string> =>
  new Map([
    ["row_security_tenant", `TO ${id(login)} USING (${t.using}) WITH CHECK (${t.check})`],
    ...(t.shownToOthers === undefined
      ? []
      : [["row_security_shared", `FOR SELECT TO ${id(login)} USING (${t.shownToOthers})`] as const]),
    ...(t.changedByOthers === undefined
      ? []
      : [["row_security_shared_write", `TO ${id(login)} USING (${t.changedByOthers}) WITH CHECK (${t.changedByOthers})`] as const]),
    ["row_security_platform", `TO ${id(platformRoleOf(login))} USING (true) WITH CHECK (true)`],
  ]);

async function found(query: Query): Promise<Map<string, Found>> {
  const rows = (await query(
    `select n.nspname as schema, c.relname as "table", c.relrowsecurity as enabled,
            coalesce(json_agg(json_build_object('name', p.polname, 'said', obj_description(p.oid, 'pg_policy')))
                       filter (where p.oid is not null), '[]') as policies
       from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       left join pg_catalog.pg_policy p on p.polrelid = c.oid
      where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema')
      group by n.nspname, c.relname, c.relrowsecurity`,
  )) as Found[];
  return new Map(rows.map((t) => [named(t), t]));
}

/** Whether `now` has exactly the policies `want`, beside any that are not ours. */
function inLine(now: Found, want: ReadonlyMap<string, string>): boolean {
  const ours = now.policies.filter((p) => p.name.startsWith(OURS));
  return ours.length === want.size && ours.every((p) => want.get(p.name) === p.said);
}

/** Makes the platform role of `login` and lets `login` take it.  As the owner. */
export async function preparePlatformRole(query: Query, login: string): Promise<void> {
  const role = platformRoleOf(login);
  if (Buffer.byteLength(role) > 63)
    throw new Error(`the role "${role}" is longer than the 63 bytes Postgres keeps of a name: give the app's login a shorter one`);
  const [now] = (await query(
    `select current_setting('server_version_num')::int >= 160000 as grants_inherit,
            exists (select from pg_catalog.pg_roles where rolname = ${text(role)}) as made,
            exists (select from pg_catalog.pg_auth_members m
                      join pg_catalog.pg_roles r on r.oid = m.roleid and r.rolname = ${text(role)}
                      join pg_catalog.pg_roles l on l.oid = m.member and l.rolname = ${text(login)}) as granted`,
  )) as { grants_inherit: boolean; made: boolean; granted: boolean }[];
  const { grants_inherit: grantsInherit, made, granted } = now!;
  const make = [
    ...(made ? [] : [`CREATE ROLE ${id(role)} NOLOGIN`]),
    // Before 16 the login itself has to be made NOINHERIT (`requireBoundLogin`).
    ...(granted ? [] : [`GRANT ${id(role)} TO ${id(login)}${grantsInherit ? " WITH INHERIT FALSE, SET TRUE" : ""}`]),
  ];
  try {
    for (const statement of make) await query(statement);
  } catch (cause) {
    throw new Error(
      `row-level security needs the role "${role}", and the migrator may not make it.  Run as an administrator, then start again: ${make.join("; ")};`,
      { cause },
    );
  }
}

const NAME = '(?:"(?:[^"]|"")+"\\.)?"(?:[^"]|"")+"';
const COLUMN = '"(?:[^"]|"")+"';
const DROPS_TABLE = new RegExp(`\\bdrop\\s+table\\s+(?:if\\s+exists\\s+)?(${NAME})`, "gi");
const CHANGES_COLUMN = new RegExp(
  `\\balter\\s+table\\s+(${NAME})\\s+(?:drop\\s+column\\s+(?:if\\s+exists\\s+)?(${COLUMN})|alter\\s+column\\s+(${COLUMN})\\s+(?:set\\s+data\\s+)?type\\b)`,
  "gi",
);

/** Ahead of a statement of a migration, in its transaction: drops the policies of the app
 *  that read a column the statement drops or gives another type, which Postgres refuses.
 *  The rest stand, and a migration that fails leaves every one in force for the version
 *  that still runs.  `applyRowPolicies` makes the new ones.  As the owner. */
export async function freeColumns(query: Query, statement: string): Promise<void> {
  const changed = [
    ...[...statement.matchAll(DROPS_TABLE)].map(([, table]) => ({ table: table!, column: undefined })),
    ...[...statement.matchAll(CHANGES_COLUMN)].map(([, table, drops, retypes]) => ({ table: table!, column: (drops ?? retypes)! })),
  ];
  for (const { table, column } of changed) {
    const reading = (await query(
      `select distinct p.polname as name, n.nspname as schema, c.relname as "table"
         from pg_catalog.pg_depend d
         join pg_catalog.pg_policy p on d.classid = 'pg_catalog.pg_policy'::regclass and d.objid = p.oid
         join pg_catalog.pg_class c on c.oid = p.polrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
         left join pg_catalog.pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
        where d.refclassid = 'pg_catalog.pg_class'::regclass and d.refobjid = to_regclass(${text(table)})
          ${column === undefined ? "" : `and a.attname = ${text(column.slice(1, -1).replaceAll('""', '"'))}`}`,
    )) as { name: string; schema: string; table: string }[];
    for (const p of reading) if (p.name.startsWith(OURS)) await query(`DROP POLICY ${id(p.name)} ON ${named(p)}`);
  }
}

/** Brings the policies in line with the model, on the tables of `schemas`.  As the owner.
 *  A table that is in line is left alone: each of these statements locks its table.
 *  Answers the tables that were open until now. */
export async function applyRowPolicies(
  query: Query,
  root: string,
  schemas: readonly string[],
  login: string,
): Promise<string[]> {
  const { secured, open } = readRowSecurity(root);
  const closed: string[] = [];
  const now = await found(query);
  const clear = async (t: { schema: string; table: string }): Promise<void> => {
    for (const { name } of now.get(named(t))?.policies ?? [])
      if (name.startsWith(OURS)) await query(`DROP POLICY ${id(name)} ON ${named(t)}`);
  };
  for (const t of secured.filter((t) => schemas.includes(t.schema))) {
    const table = now.get(named(t));
    const want = wanted(t, login);
    if (table?.enabled && inLine(table, want)) continue;
    await clear(t);
    for (const [name, clauses] of want) {
      await query(`CREATE POLICY ${id(name)} ON ${named(t)} ${clauses}`);
      await query(`COMMENT ON POLICY ${id(name)} ON ${named(t)} IS ${text(clauses)}`);
    }
    await query(`ALTER TABLE ${named(t)} ENABLE ROW LEVEL SECURITY`);
    if (!table?.enabled) closed.push(`${t.schema}.${t.table}`);
  }
  for (const t of open.filter((t) => schemas.includes(t.schema))) {
    const table = now.get(named(t));
    if (!table?.policies.some((p) => p.name.startsWith(OURS))) continue;
    await clear(t);
    // Somebody else's policies go on holding.
    if (table.policies.every((p) => p.name.startsWith(OURS)))
      await query(`ALTER TABLE ${named(t)} DISABLE ROW LEVEL SECURITY`);
  }
  return closed;
}

/** Refuses a login the policies do not hold.  `url` and `migratorUrl` are the variables
 *  that name the app's login and the owner's. */
export async function requireBoundLogin(
  query: Query,
  root: string,
  { url = "DATABASE_URL", migratorUrl = "MIGRATOR_DATABASE_URL" }: { url?: string; migratorUrl?: string } = {},
): Promise<void> {
  const tables = readRowSecurity(root).secured.map((t) => text(`${t.schema}.${t.table}`));
  if (tables.length === 0) return;
  const [login] = (await query(
    `select l.rolname as name, l.rolsuper or l.rolbypassrls as exempt,
            exists (select from pg_catalog.pg_class c
                      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
                     where n.nspname || '.' || c.relname in (${tables.join(", ")})
                       and pg_has_role(l.oid, c.relowner, 'USAGE')) as owns,
            coalesce((select pg_has_role(l.oid, p.oid, 'USAGE') from pg_catalog.pg_roles p
                       where p.rolname = l.rolname || '_platform'), false) as inherits,
            coalesce((select pg_has_role(l.oid, p.oid, 'MEMBER') from pg_catalog.pg_roles p
                       where p.rolname = l.rolname || '_platform'), false) as may_take
       from pg_catalog.pg_roles l where l.rolname = session_user`,
  )) as { name: string; exempt: boolean; owns: boolean; inherits: boolean; may_take: boolean }[];
  const { name, exempt, owns, inherits, may_take: mayTake } = login!;
  const role = platformRoleOf(name);
  const why = exempt
    ? "is a superuser or has BYPASSRLS"
    : owns
      ? "owns tables under row-level security, or has the rights of their owner"
      : inherits
        ? `has the rights of "${role}" without taking it (ALTER ROLE ${id(name)} NOINHERIT, or from Postgres 16 GRANT ${id(role)} TO ${id(name)} WITH INHERIT FALSE)`
        : undefined;
  if (why !== undefined)
    throw new Error(
      `${url} signs in as "${name}", which ${why}, so the policies of \`rowSecurity: on\` do not hold it.  ` +
        `Give the app a login of its own that owns nothing, name it in ${url}, and name the owner of the tables in ${migratorUrl}.`,
    );
  if (!mayTake)
    throw new Error(
      `${url} signs in as "${name}", which may not take the role "${role}" that platform work runs as.  ` +
        `The owner named in ${migratorUrl} makes it at every start, for the login in RUNTIME_DB_ROLE, or else in ${url}.`,
    );
}

/** The tables whose policies are not the model's, and the policies somebody else added:
 *  each of those lets through more rows, or fewer.  Each table is looked for in every
 *  database of `queries`. */
export async function rowPolicyGaps(
  queries: readonly Query[],
  root: string,
): Promise<{ gaps: string[]; foreign: string[] }> {
  const { secured } = readRowSecurity(root);
  const now = new Map<string, Found & { login: string }>();
  for (const query of queries) {
    const [{ login }] = (await query("select session_user as login")) as [{ login: string }];
    for (const [name, table] of await found(query)) now.set(name, { ...table, login });
  }
  const gaps: string[] = [];
  const foreign: string[] = [];
  for (const t of secured) {
    const table = now.get(named(t));
    const name = `${t.schema}.${t.table}`;
    if (!table?.enabled || !inLine(table, wanted(t, table.login))) gaps.push(name);
    for (const p of table?.policies ?? []) if (!p.name.startsWith(OURS)) foreign.push(`${p.name} on ${name}`);
  }
  return { gaps, foreign };
}
