// A write that survives a rollback.  Some records say that something happened
// whether or not its writes were kept: code entered another tenant, and then
// failed.  Such a write cannot run inside the open transaction, which would undo
// it, nor beside it on a second connection: a single-connection database (PGlite)
// waits for itself, and a pool runs dry when each request holds one connection
// and waits for another.
//
// So the write is queued on the unit of work, and runs on the root handle once
// the outermost transaction has settled, committed or rolled back, before the
// answer goes out.
//
//   app.use("*", settledWrites(db))                 // one request
//   settling(db, () => db.transaction(deliver))     // one relay delivery
//   afterSettled((db) => entries(db).save(entry))   // anywhere below them
//
// Two limits.  A process that dies between the two loses the write.  And a unit
// whose work was stored but whose queued write fails is refused (500): the caller
// learns that the record is missing, and may retry safely only with a request key.
import { AsyncLocalStorage } from "node:async_hooks";
import type { MiddlewareHandler } from "hono";
import { baseLogger } from "~/platform/obs/log";
import type { Db } from "~/platform/store";

type Write = (db: Db) => Promise<void>;

const units = new AsyncLocalStorage<Write[]>();

/** Queue `write` for when the running unit of work has settled. */
export function afterSettled(write: Write): void {
  const queued = units.getStore();
  if (queued === undefined) throw new Error("no unit of work to write after");
  queued.push(write);
}

/** Run `work` as one unit, then the writes it queued, on `db`: the root handle,
 *  never a transaction.  Inside another unit it only joins that one.  `refused`
 *  tells whether work that did not throw answered an error. */
export async function settling<T>(
  db: Db,
  work: () => Promise<T>,
  refused: () => boolean = () => false,
): Promise<T> {
  if (units.getStore() !== undefined) return work();
  const queued: Write[] = [];
  let result: T;
  try {
    result = await units.run(queued, work);
  } catch (err) {
    await writeAll(db, queued);
    throw err;
  }
  const lost = await writeAll(db, queued);
  if (lost !== undefined && !refused()) throw lost.error;
  return result;
}

/** Runs every write, one failing or not, and logs each it could not make.
 *  Answers the first failure. */
async function writeAll(
  db: Db,
  writes: readonly Write[],
): Promise<{ readonly error: unknown } | undefined> {
  let first: { readonly error: unknown } | undefined;
  for (const write of writes) {
    try {
      await write(db);
    } catch (error) {
      first ??= { error };
      baseLogger.error({
        event: "settled_write_lost",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return first;
}

/** Each request is one unit.  Mounted ahead of anything that opens a
 *  transaction; a handler's error reaches it as `c.error`, not as a throw. */
export function settledWrites(db: Db): MiddlewareHandler {
  return (c, next) => settling(db, next, () => c.error !== undefined);
}
