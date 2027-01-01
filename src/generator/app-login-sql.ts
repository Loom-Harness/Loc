import { APP_LOGIN as LOGIN } from "../util/app-login.js";
import { type RowSecurityManifest, rowSecuritySql } from "./row-security-sql.js";

/** Makes the login, its rights and the policies of `manifest`
 *  (migrations/row-security.json), after the migrations; `undefined` where no table is
 *  under one. */
export function appLoginSql(manifest: string | undefined): string | undefined {
  const security = manifest && (JSON.parse(manifest) as RowSecurityManifest);
  if (!security || security.secured.length === 0) return undefined;
  const schemas = [...new Set(security.secured.map((t) => t.schema))];
  return `create role ${LOGIN};
${rowSecuritySql(security, LOGIN, schemas)}
do $$ declare s text; begin
  for s in select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' loop
    execute format('grant usage on schema %I to ${LOGIN}, ${LOGIN}_platform', s);
    execute format('grant select, insert, update, delete on all tables in schema %I to ${LOGIN}, ${LOGIN}_platform', s);
    execute format('grant usage, select on all sequences in schema %I to ${LOGIN}, ${LOGIN}_platform', s);
  end loop;
end $$;`;
}
