// The kit half of the evidence: `work.ts` against a fake handle that writes down
// what reaches the database.  Run by run.sh (`node --test`); step 1 moves these
// cases to test/kit/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Db, principalScope, systemScope } from "./store";
import { type Delivery, type Raised, withWork, type Work } from "./work";

const tick = () => new Promise((r) => setTimeout(r, 1));
/** A database that logs `begin`, `commit`, `rollback` and each statement, with the
 *  depth it ran at: 0 is outside every transaction. */
function fake(log: string[], name = "") {
  const at = (depth: number): Db & { sql(text: string): Promise<void> } => ({
    async sql(text: string) {
      await tick();
      log.push(`${name}${depth}:${text}`);
    },
    async transaction(body: (tx: Db) => Promise<unknown>) {
      log.push(`${name}${depth + 1}:begin`);
      try {
        const answer = await body(at(depth + 1));
        log.push(`${name}${depth + 1}:commit`);
        return answer;
      } catch (err) {
        log.push(`${name}${depth + 1}:rollback`);
        throw err;
      }
    },
  });
  return at(0);
}
const sql = (work: Work<unknown>, text: string) => work.run((db) => (db as unknown as { sql(t: string): Promise<void> }).sql(text));
const ann = principalScope({ id: "ann" }, "acme");
const bob = principalScope({ id: "bob" }, "globex");
const event = (type: string): Raised => ({ event: { type }, origin: null });
function delivery(log: string[], over: Partial<Delivery> = {}): Delivery {
  return {
    record: async (raised) => raised,
    deliver: async ({ event: { type } }) => void log.push(`deliver ${type}`),
    failed: ({ event: { type } }, error) => void log.push(`failed ${type}: ${(error as Error).message}`),
    ...over,
  };
}
const quiet = delivery([]);

test("a body's own error survives a call that is still running", async () => {
  const log: string[] = [];
  const refusal = new Error("422");
  await assert.rejects(
    withWork(fake(log), ann, quiet, (work) => work.transaction((work) => Promise.all([sql(work, "slow"), Promise.reject(refusal)]))),
    refusal,
  );
  assert.deepEqual(log, ["1:begin", "1:slow", "1:rollback"], "the call settled inside the transaction");
});

test("a call that was not awaited rolls the transaction back", async () => {
  const log: string[] = [];
  await assert.rejects(
    withWork(fake(log), ann, quiet, (work) => work.transaction(async (work) => void sql(work, "forgotten"))),
    /not awaited/,
  );
  assert.deepEqual(log, ["1:begin", "1:forgotten", "1:rollback"]);
});

test("a forgotten call of several steps finishes before the rollback", async () => {
  const log: string[] = [];
  await assert.rejects(
    withWork(fake(log), ann, quiet, (work) =>
      work.transaction(async (work) => void work.transaction(async (work) => { await sql(work, "a"); await sql(work, "b"); }))),
    /not awaited/,
  );
  assert.deepEqual(log, ["1:begin", "2:begin", "2:a", "2:b", "2:commit", "1:rollback"]);
});

for (const [where, open] of [
  ["a transaction", <T>(work: Work<unknown>, body: (w: Work<unknown>) => Promise<T>) => body(work)],
  ["a savepoint", <T>(work: Work<unknown>, body: (w: Work<unknown>) => Promise<T>) => work.transaction(body)],
] as const)
  test(`the outer work is refused inside ${where}`, async () => {
    const log: string[] = [];
    await withWork(fake(log), ann, quiet, (work) =>
      open(work, async (outer) => {
        await outer.transaction(async () => {
          await assert.rejects(sql(outer, "outer"), /use the `work` it hands its body/);
          await assert.rejects(outer.transaction(async () => {}), /use the `work` it hands its body/);
        });
        await sql(outer, "after");
      }));
    assert.equal(log.filter((l) => l.endsWith("outer")).length, 0);
    assert.equal(log.filter((l) => l.endsWith("after")).length, 1);
  });

test("two transactions side by side on one work are refused", async () => {
  await assert.rejects(
    withWork(fake([]), ann, quiet, (work) => work.transaction((work) => Promise.all([work.transaction((w) => sql(w, "a")), work.transaction((w) => sql(w, "b"))]))),
    /use the `work` it hands its body/,
  );
});

test("a store kept past its work writes for nobody", async () => {
  const log: string[] = [];
  let kept: Work<unknown> | undefined;
  await withWork(fake(log), ann, quiet, (work) => work.transaction(async (work) => void (kept = work)));
  await withWork(fake(log), bob, quiet, async () => assert.rejects(sql(kept!, "acme's row"), /after the work it was opened for ended/));
  assert.equal(log.some((l) => l.includes("acme's row")), false);
});

test("after the commit one failing listener stops neither the answer nor the rest", async () => {
  const log: string[] = [];
  const d = delivery(log, { deliver: async ({ event: { type } }) => { if (type === "A") throw new Error("boom"); log.push(`deliver ${type}`); } });
  const answer = await withWork(fake(log), ann, d, (work) => work.transaction(async (work) => { await work.raise([event("A"), event("B")]); return "stored"; }));
  assert.equal(answer, "stored");
  assert.deepEqual(log, ["1:begin", "1:commit", "failed A: boom", "deliver B"]);
});

test("events wait for the outermost commit, and a rolled-back savepoint's are dropped", async () => {
  const log: string[] = [];
  await withWork(fake(log), ann, delivery(log), (work) =>
    work.transaction(async (work) => {
      await work.transaction((work) => work.raise([event("kept")]));
      await work.transaction(async (work) => { await work.raise([event("dropped")]); throw new Error("no"); }).catch(() => {});
    }));
  assert.deepEqual(log.slice(-2), ["1:commit", "deliver kept"]);
  assert.equal(log.some((l) => l.includes("dropped")), false);
});

test("what is written apart stays when the transaction rolls back", async () => {
  const log: string[] = [];
  await assert.rejects(withWork(fake(log), ann, quiet, (work) =>
    work.transaction(async (work) => {
      await sql(work, "row");
      await work.apart(systemScope("access record")).transaction((apart) => sql(apart, "record"));
      throw new Error("no");
    })), /no/);
  assert.deepEqual(log, ["1:begin", "1:row", "1:begin", "1:record", "1:commit", "1:rollback"]);
  // Only a system caller may write apart.
  // @ts-expect-error
  void ((work: Work<unknown>) => work.apart(ann));
});

test("a store on a second database commits there by itself", async () => {
  const log: string[] = [];
  const databases = new Map([["shop", fake(log, "shop ")], ["ledger", fake(log, "ledger ")]]);
  const d = delivery(log);
  await assert.rejects(withWork(databases, ann, d, (work) =>
    work.on("shop").transaction(async (work) => {
      await sql(work.on("shop"), "order");
      await work.on("ledger").transaction(async (work) => { await sql(work, "bill"); await work.raise([event("Billed")]); });
      await work.raise([event("Ordered")]);
      throw new Error("no");
    })), /no/);
  assert.deepEqual(log, ["shop 1:begin", "shop 1:order", "ledger 1:begin", "ledger 1:bill", "ledger 1:commit", "deliver Billed", "shop 1:rollback"]);
});

test("with several databases a store has to say which one it is on", async () => {
  const databases = new Map([["shop", fake([])], ["ledger", fake([])]]);
  await withWork(databases, ann, quiet, (work) => assert.rejects(sql(work, "where?"), /which database/));
  await withWork(databases, ann, quiet, async (work) => assert.throws(() => work.on("typo"), /no database 'typo'/));
});

test("a transaction waits for a forgotten call on the other database", async () => {
  const log: string[] = [];
  const databases = new Map([["shop", fake(log, "shop ")], ["ledger", fake(log, "ledger ")]]);
  await assert.rejects(withWork(databases, ann, quiet, (work) => work.on("shop").transaction(async (work) => void sql(work.on("ledger"), "bill"))), /not awaited/);
  assert.deepEqual(log, ["shop 1:begin", "ledger 0:bill", "shop 1:rollback"]);
});
