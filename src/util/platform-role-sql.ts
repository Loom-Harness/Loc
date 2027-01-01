// The role that platform work takes under `rowSecurity: on` (D-ROW-SECURITY), on a database
// that runs in the process of its app and as the superuser: the playground, and the fast test
// run while the app starts.  The generated migrator makes it on a server, with the policies.
// A superuser is held by no policy, so there the row filters alone keep tenants apart.

/** Makes the role, once. */
export const PLATFORM_ROLE_SQL = `do $$
declare platform text := session_user || '_platform';
begin
  if not exists (select from pg_catalog.pg_roles where rolname = platform) then
    execute format('create role %I nologin', platform);
    execute format('grant pg_read_all_data, pg_write_all_data to %I', platform);
  end if;
end $$`;
