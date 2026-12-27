// A reference fill of skeleton form C's `src/routes.ts` for `shop.ddd`: every
// body written by hand, as an agent would, against the shell's `pool`,
// `problem` and `reply`.  test/conformance/skeleton-form-c.test.ts copies it
// over the stubs and expects the gate to pass, then plants one wrong body at a
// time and expects the gate to fail naming the promise it breaks.  Not
// compiled here: it imports the shell's modules.
import type { Context, Hono } from "hono";
import { operations } from "./contract.js";
import { pool } from "./db.js";
import { mount, problem, type Refused, reply } from "./http.js";

type Row = { id: string; title: string; amount_due: number; row_version: number };
const wire = (r: Row) => ({ id: r.id, title: r.title, amountDue: r.amount_due, rowVersion: r.row_version });

/** The version an If-Match names: undefined when absent or `*`, null when malformed. */
function ifMatch(c: Context): number | undefined | null {
  const h = c.req.header("if-match");
  if (h === undefined || h.trim() === "*") return undefined;
  const m = /^(?:W\/)?"(\d+)"$|^(\d+)$/.exec(h.trim());
  return m ? Number(m[1] ?? m[2]) : null;
}

async function load(id: string): Promise<Row | undefined> {
  const r = await pool.query<Row>(`SELECT * FROM desk.invoices WHERE id = $1`, [id]);
  return r.rows[0];
}

export function routes(app: Hono): void {
  mount(app, operations.listInvoices, async ({ query }) => {
    const cols: Record<string, string> = { id: "id", title: "title", amountDue: "amount_due", "": "id" };
    const dir = query.dir === "desc" ? "DESC" : "ASC";
    const total = Number((await pool.query(`SELECT count(*) FROM desk.invoices`)).rows[0].count);
    const rows = await pool.query<Row>(
      `SELECT * FROM desk.invoices ORDER BY ${cols[query.sort] ?? "id"} ${dir}, id LIMIT $1 OFFSET $2`,
      [query.pageSize, (query.page - 1) * query.pageSize],
    );
    return reply(200, { items: rows.rows.map(wire), page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) });
  });

  mount(app, operations.createInvoice, async ({ c, body }) => {
    if (body.amountDue < 0) return negative(c);
    const id = crypto.randomUUID();
    await pool.query(`INSERT INTO desk.invoices (id, title, amount_due) VALUES ($1, $2, $3)`, [id, body.title, body.amountDue]);
    return reply(201, { id });
  });

  mount(app, operations.getInvoiceById, async ({ c, params }) => {
    const row = await load(params.id);
    if (!row) return problem(c, "not-found", `Invoice ${params.id} not found`);
    return reply(200, wire(row), { ETag: `"${row.row_version}"` });
  });

  mount(app, operations.destroyInvoice, async ({ c, params }) => {
    const row = await load(params.id);
    if (!row) return problem(c, "not-found", `Invoice ${params.id} not found`);
    const v = ifMatch(c);
    if (v === null) return problem(c, "malformed-if-match", "malformed If-Match");
    if (v !== undefined && v !== row.row_version) return problem(c, "version-conflict", "stale");
    await pool.query(`DELETE FROM desk.invoices WHERE id = $1`, [params.id]);
    return reply(204);
  });

  mount(app, operations.updateInvoice, async ({ c, params, body }) => {
    const row = await load(params.id);
    if (!row) return problem(c, "not-found", `Invoice ${params.id} not found`);
    const v = ifMatch(c);
    if (v === null) return problem(c, "malformed-if-match", "malformed If-Match");
    if (v !== undefined && v !== row.row_version) return problem(c, "version-conflict", "stale");
    const r = await pool.query(
      `UPDATE desk.invoices SET title = $2, row_version = row_version + 1 WHERE id = $1 AND row_version = $3`,
      [params.id, body.title ?? row.title, row.row_version],
    );
    if (r.rowCount === 0) return problem(c, "version-conflict", "stale");
    return reply(204);
  });

  mount(app, operations.writeOff, async ({ c, user, params }) => {
    if (user.role !== "agent") return problem(c, "forbidden", "forbidden");
    const row = await load(params.id);
    if (!row) return problem(c, "not-found", `Invoice ${params.id} not found`);
    const v = ifMatch(c);
    if (v === null) return problem(c, "malformed-if-match", "malformed If-Match");
    if (v !== undefined && v !== row.row_version) return problem(c, "version-conflict", "stale");
    const r = await pool.query(
      `UPDATE desk.invoices SET amount_due = 0, row_version = row_version + 1 WHERE id = $1 AND row_version = $2`,
      [params.id, row.row_version],
    );
    if (r.rowCount === 0) return problem(c, "version-conflict", "stale");
    return reply(204);
  });
}

function negative(c: Context): Refused {
  return problem(c, "field-invalid", "One or more fields are invalid.", {
    errors: [{ pointer: "/amountDue", message: "amountDue >= 0", code: "Desk.Invoice.rule.amountNotNegative" }],
  });
}
