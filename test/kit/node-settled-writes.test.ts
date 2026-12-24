// A write that survives a rollback (`kit/node/platform/settled-writes`), over a
// fake one-connection database: a write made while a transaction is open would
// wait for itself, which the fake reports as an error.
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { afterSettled, settledWrites, settling } from "~/platform/settled-writes";
import type { Db } from "~/platform/store";

function oneConnection() {
  const rows: string[] = [];
  let open = false;
  const db = {
    async write(row: string) {
      if (open) throw new Error("waits for itself");
      rows.push(row);
    },
    async transaction<T>(body: (tx: { write(row: string): void }) => Promise<T>): Promise<T> {
      const staged: string[] = [];
      open = true;
      try {
        const answer = await body({ write: (row) => void staged.push(row) });
        rows.push(...staged);
        return answer;
      } finally {
        open = false;
      }
    },
  };
  type Real = typeof db;
  const record = (row: string) => (given: Db) => (given as unknown as Real).write(row);
  return { db: db as Real & Db, rows, record };
}
const fails = async () => {
  throw new Error("record refused");
};

describe("a queued write", () => {
  it("runs after the transaction committed", async () => {
    const { db, rows, record } = oneConnection();
    const answer = await settling(db, () =>
      db.transaction(async (tx) => {
        afterSettled(record("entry"));
        tx.write("order");
        return 7;
      }),
    );
    expect(answer).toBe(7);
    expect(rows).toEqual(["order", "entry"]);
  });

  it("survives a rollback, and the work's own error is the answer", async () => {
    const { db, rows, record } = oneConnection();
    const run = settling(db, () =>
      db.transaction(async (tx) => {
        afterSettled(record("entry"));
        tx.write("order");
        throw new Error("precondition");
      }),
    );
    await expect(run).rejects.toThrow("precondition");
    expect(rows).toEqual(["entry"]);
  });

  it("waits for the outermost unit", async () => {
    const { db, rows, record } = oneConnection();
    await settling(db, () =>
      db.transaction(async (tx) => {
        await settling(db, async () => afterSettled(record("entry")));
        expect(rows).toEqual([]);
        tx.write("delivery");
      }),
    );
    expect(rows).toEqual(["delivery", "entry"]);
  });

  it("refuses the unit when it fails after the work was stored, and still runs the others", async () => {
    const { db, rows, record } = oneConnection();
    const run = settling(db, async () => {
      afterSettled(fails);
      afterSettled(record("second"));
    });
    await expect(run).rejects.toThrow("record refused");
    expect(rows).toEqual(["second"]);
  });

  it("keeps the work's error when both fail", async () => {
    const { db } = oneConnection();
    const run = settling(db, async () => {
      afterSettled(fails);
      throw new Error("precondition");
    });
    await expect(run).rejects.toThrow("precondition");
  });

  it("is refused outside a unit", () => {
    expect(() => afterSettled(async () => {})).toThrow("no unit of work");
  });

  it("keeps two units apart", async () => {
    const { db, rows, record } = oneConnection();
    const one = (row: string) => settling(db, async () => afterSettled(record(row)));
    await Promise.all([one("a"), one("b")]);
    expect([...rows].sort()).toEqual(["a", "b"]);
  });
});

describe("a request", () => {
  const app = (handler: () => void) => {
    const made = oneConnection();
    const hono = new Hono();
    hono.onError((err, c) => c.text(err.message, err.message === "precondition" ? 422 : 500));
    hono.use("*", settledWrites(made.db));
    hono.get("/", (c) => {
      afterSettled(made.record("entry"));
      handler();
      return c.text("ok");
    });
    return { ...made, hono };
  };

  it("writes before it answers", async () => {
    const { hono, rows } = app(() => {});
    expect((await hono.request("/")).status).toBe(200);
    expect(rows).toEqual(["entry"]);
  });

  it("writes for a refused request, which keeps its answer even when the write fails", async () => {
    const { hono, rows } = app(() => {
      afterSettled(fails);
      throw new Error("precondition");
    });
    expect((await hono.request("/")).status).toBe(422);
    expect(rows).toEqual(["entry"]);
  });

  it("answers 500 when the work was stored and the write failed", async () => {
    const { hono } = app(() => afterSettled(fails));
    expect((await hono.request("/")).status).toBe(500);
  });
});
