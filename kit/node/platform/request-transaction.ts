// One transaction around a keyed request, so the stored answer commits with the
// effect it answers for.  The routes and repositories keep the `db` and the
// event dispatcher they were built with; both are wrapped here, and this module
// is the only reader of what a running request set.  While a transaction is
// open, the wrapped `db` is that transaction and the wrapped dispatcher holds
// each event until it has committed.
//
// Interim: it stands until route stores are opened per request with an explicit
// handle, which replaces the wrapping.
import { AsyncLocalStorage } from "node:async_hooks";

/** The part of an event dispatcher that is held back.  Everything else on it,
 *  the durable capture included, runs inside the transaction. */
interface Dispatcher<E> {
  dispatch(event: E): Promise<void>;
}

interface Open {
  readonly tx: object;
  /** Held dispatches, each in the async context that raised it. */
  readonly held: (() => Promise<void>)[];
}

export interface RequestTransaction {
  /** `base`, or the open transaction while one is running. */
  db<D extends object>(base: D): D;
  /** `base`, holding each dispatch until the open transaction commits. */
  events<E, D extends Dispatcher<E>>(base: D): D;
  /** Run `work` with `tx` as the request's handle.  The returned `flush`
   *  dispatches what `work` raised: call it after the commit, never on a
   *  rollback. */
  run<T>(tx: object, work: () => Promise<T>): Promise<{ value: T; flush: () => Promise<void> }>;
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

  return {
    db: (base) => view(base, () => storage.getStore()?.tx ?? base),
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
    async run(tx, work) {
      const open: Open = { tx, held: [] };
      const value = await storage.run(open, work);
      return {
        value,
        flush: async () => {
          for (const send of open.held.splice(0)) await send();
        },
      };
    },
  };
}
