import { execFileSync } from "node:child_process";

/** The role a booted node app works as; the harness's own user stays the owner. */
const APP_ROLE = "loom_app";

/** The two database settings of a generated node backend in `appDir`, for the database
 *  `ownerUrl` names.  An app with append-only tables or access records does not start as
 *  their owner, so the role is made here as the compose stack makes it.  Goes through
 *  the app's own `pg`: not every host has `psql`. */
export function nodeDatabaseEnv(
  appDir: string,
  ownerUrl: string,
): { DATABASE_URL: string; MIGRATOR_DATABASE_URL: string } {
  const app = new URL(ownerUrl);
  app.username = APP_ROLE;
  app.password = APP_ROLE;
  const sql = `DO $$ BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
      CREATE ROLE ${APP_ROLE} LOGIN PASSWORD '${APP_ROLE}';
    END IF;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN
    NULL; -- another suite on this server made it in between
  END $$`;
  const script = `const { Client } = require("pg");
    const c = new Client({ connectionString: process.argv[1] });
    c.connect().then(() => c.query(process.argv[2])).then(() => c.end());`;
  execFileSync("node", ["-e", script, ownerUrl, sql], { cwd: appDir, stdio: "pipe" });
  return { DATABASE_URL: app.href, MIGRATOR_DATABASE_URL: ownerUrl };
}
