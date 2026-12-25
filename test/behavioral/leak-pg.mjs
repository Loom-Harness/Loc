// A Postgres database behind the three PGlite calls the sweep host makes
// (`leak-host.mjs`), for an app whose driver cannot run on PGlite.

import pg from "pg";

export function overPg(url) {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  // Dropping the database ends the idle connections; that is not a failure.
  pool.on("error", () => {});
  const on = (c) => ({ query: (sql, params) => c.query(sql, params), exec: (sql) => c.query(sql) });
  return {
    ...on(pool),
    async transaction(body) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const out = await body(on(client));
        await client.query("commit");
        return out;
      } catch (e) {
        await client.query("rollback");
        throw e;
      } finally {
        client.release();
      }
    },
  };
}
