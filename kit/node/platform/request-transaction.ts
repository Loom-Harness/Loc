// One transaction around a keyed request, so the stored answer commits with the
// effect it answers for.  The routes and repositories keep the `db` and the
// event dispatcher they were built with; both are wrapped here, and this module
// is the only reader of what a running request set.  While a transaction is
// open, the wrapped `db` is that transaction and the wrapped dispatcher holds
// each event until it has committed.
//
// A nested transaction cannot set an isolation level: the database takes it as
// a savepoint and drops the option.  So the outer transaction opens at the level
// the route declares (`atIsolation`), and the wrapped `db` refuses any nested
// level but that one.
//
// A `rateLimited` route counts its caller ahead of the transaction
// (`countsFirst`, `counted`): the transaction opens once the count is taken.  A
// count inside it would be lost on a rollback and would lock the counter row
// for the whole request, and one on a second connection beside it can exhaust
// the pool.
//
// Interim: it stands until route stores are opened per request with an explicit
// handle, which replaces the wrapping.
import { AsyncLocalStorage } from "node:async_hooks";

/** The part of an event dispatcher that is held back.  Everything else on it,
 *  the durable capture included, runs inside the transaction. */
interface Dispatcher<E> {
  dispatch(event: E): Promise<void>;
}

const LEVEL = Symbol("isolationLevel");

/** The route middleware that declares the level a route's transaction runs at.
 *  It does nothing itself: whoever opens the transaction reads it. */
export function atIsolation(
  level: string,
): (context: unknown, next: () => Promise<void>) => Promise<void> {
  const declares = (_context: unknown, next: () => Promise<void>): Promise<void> => next();
  return Object.assign(declares, { [LEVEL]: level });
}

/** The level a route declares, among the handlers registered for it. */
export function declaredIsolation(handlers: readonly unknown[]): string | undefined {
  for (const handler of handlers) {
    const level = (handler as { [LEVEL]?: string })[LEVEL];
    if (level !== undefined) return level;
  }
  return undefined;
}

const COUNTS = Symbol("countsFirst");
const COUNTED = Symbol("counted");

/** The route middleware that declares that a route counts its caller before it
 *  writes.  It does nothing itself: whoever opens the transaction reads it. */
export const countsFirst: (context: unknown, next: () => Promise<void>) => Promise<void> =
  Object.assign((_context: unknown, next: () => Promise<void>): Promise<void> => next(), {
    [COUNTS]: true,
  });

/** Whether one of a route's handlers declares that it counts first. */
export function declaresCount(handlers: readonly unknown[]): boolean {
  return handlers.some((handler) => (handler as { [COUNTS]?: boolean })[COUNTS] === true);
}

type Turn = (count: () => Promise<void>) => Promise<void>;

/** Take a route's count on `db`: ahead of the request's transaction when one is
 *  waiting for it, and as it stands otherwise. */
export function counted(db: object, count: () => Promise<void>): Promise<void> {
  const turn = (db as { [COUNTED]?: Turn })[COUNTED];
  return turn ? turn(count) : count();
}

interface Open {
  /** The transaction, once it is open. */
  tx: object | undefined;
  /** Opens the transaction of a route that is still to count. */
  begin?: () => Promise<void>;
  /** The level the outer transaction was opened at, when it has one. */
  readonly level: string | undefined;
  /** Held dispatches, each in the async context that raised it. */
  readonly held: (() => Promise<void>)[];
}

export interface RequestTransaction {
  /** `base`, or the open transaction while one is running. */
  db<D extends object>(base: D): D;
  /** `base`, holding each dispatch until the open transaction commits. */
  events<E, D extends Dispatcher<E>>(base: D): D;
  /** Run the route `work` in the request's transaction.  `transact` opens it
   *  and calls `route` with its handle.  With `countsFirst` the route starts on
   *  the base handle and `transact` runs when the route has counted, or after
   *  it ends if it never did.  The returned `flush` dispatches what the route
   *  raised: call it after the commit, never on a rollback. */
  run(
    transact: (route: (tx: object) => Promise<void>) => Promise<void>,
    work: () => Promise<void>,
    options?: { level?: string | undefined; countsFirst?: boolean },
  ): Promise<{ flush: () => Promise<void> }>;
}

export function requestTransaction(): RequestTransaction {
  const storage = new AsyncLocalStorage<Open>();

  /** A view of `base` that reads each member off `current()`. */
  const view = <O extends object>(base: O, current: () => object): O =>
    new Proxy(base, {
      get(_target, property) {
        const on = current();
        const value = Reflect.get(on, property, on);
        return typeof value === "function" ? value.bind(on) : value;
      },
    });

  /** `nest`, the open handle's own transaction call, without a level of its
   *  own: the outer transaction already runs at it. */
  const nested =
    (nest: (...args: unknown[]) => unknown, level: string | undefined) =>
    (body: unknown, options?: { isolationLevel?: unknown }): unknown => {
      const asked = options?.isolationLevel;
      if (asked !== undefined && asked !== level)
        throw new Error(
          `a transaction at ${String(asked)} cannot open inside the request's transaction (${level ?? "default level"})`,
        );
      return nest(body);
    };

  return {
    db: <D extends object>(base: D): D => {
      const open = view(base, () => storage.getStore()?.tx ?? base);
      return new Proxy(open, {
        get(target, property) {
          const held = storage.getStore();
          if (property === COUNTED)
            return held?.begin && !held.tx
              ? async (count: () => Promise<void>): Promise<void> => {
                  await count();
                  await held.begin?.();
                }
              : undefined;
          const value = Reflect.get(target, property);
          return held && (property === "transaction" || property === "transactional")
            ? nested(value as (...args: unknown[]) => unknown, held.level)
            : value;
        },
      });
    },
    events<E, D extends Dispatcher<E>>(base: D): D {
      const holding = {
        dispatch(event: E): Promise<void> {
          const open = storage.getStore();
          if (!open) return base.dispatch(event);
          const inContext = AsyncLocalStorage.snapshot();
          // Outside the storage: a flushed dispatch sees the base handle.
          open.held.push(() => inContext(() => storage.exit(() => base.dispatch(event))));
          return Promise.resolve();
        },
      };
      return new Proxy(base, {
        get(target, property) {
          if (property === "dispatch") return holding.dispatch;
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    async run(transact, work, options = {}) {
      const open: Open = { tx: undefined, level: options.level, held: [] };
      let working: Promise<void> | undefined;
      const start = (): Promise<void> => (working ??= storage.run(open, work));
      const route = (tx: object): Promise<void> => {
        open.tx = tx;
        return start();
      };
      if (!options.countsFirst) await transact(route);
      else {
        let done: Promise<void> | undefined;
        let opened: Promise<void> | undefined;
        open.begin = () =>
          (opened ??= new Promise<void>((ready, failed) => {
            done = transact((tx) => {
              const routed = route(tx);
              ready();
              return routed;
            });
            done.catch(failed);
          }));
        // The route's failure is the transaction's to report.
        await start().catch(() => {});
        done ??= transact(route);
        await done;
      }
      return {
        flush: async () => {
          for (const send of open.held.splice(0)) await send();
        },
      };
    },
  };
}
