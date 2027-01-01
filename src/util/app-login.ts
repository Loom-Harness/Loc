// The login of an app whose database runs in its own process, under `rowSecurity: on`: the
// fast test run and the behaviour tier on PGlite.  Such a database signs its user in as a
// superuser, which no policy holds, so the app goes on as a role that owns nothing.

import { TEST_RESET_PATH } from "./test-reset.js";

export const APP_LOGIN = "loom_app";

/** What PGlite has of an open database. */
interface OpenDatabase {
  exec(sql: string): Promise<unknown>;
}

interface App {
  fetch(request: Request): Response | Promise<Response>;
}

/** Runs `sql` (`src/generator/app-login-sql.ts`) and answers `app` on the login it makes.
 *  For an app that has started: what a server's migrator does, the seeds included, is the
 *  owner's, and so is the reset between two tests. */
export async function onAppLogin(database: OpenDatabase, sql: string, app: App): Promise<App> {
  const signInAs = (role: string) => database.exec(`set session authorization ${role}`);
  await database.exec(sql);
  await signInAs(APP_LOGIN);
  return {
    async fetch(request) {
      if (new URL(request.url).pathname !== TEST_RESET_PATH) return app.fetch(request);
      await signInAs("postgres");
      try {
        return await app.fetch(request);
      } finally {
        await signInAs(APP_LOGIN);
      }
    },
  };
}
