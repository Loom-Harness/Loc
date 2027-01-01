// Row-level security on a transaction (`rowSecurity: on`): which tenant's rows the database
// lets its statements touch.  `Work` is the only module that uses this, so a statement
// reaches the database as its `work.caller` and as nobody else.
//
//   a caller's work    the app's own login, with the caller's tenant set, and the claims
//                      the policies of shared rows ask for
//   the system's work  the role `<login>_platform`, which sees every tenant's rows
//
// Both are set for one transaction only (`set_config(…, true)`), so a connection goes back
// to the pool as it came.
import { AsyncLocalStorage } from "node:async_hooks";
import { baseLogger } from "~/platform/obs/log";
import { ROW_CLAIMS } from "~/platform/obs/service";
import type { Db } from "~/platform/store";

/** What a statement runs as: the platform role, or the login with what is set of its caller:
 *  the tenant, then each of `ROW_CLAIMS`, as text.  The empty text is none. */
export type Seat = { readonly platform: true } | { readonly says: readonly string[] };

export const PLATFORM: Seat = { platform: true };

const SETTINGS = ["loom.tenant", ...ROW_CLAIMS.map((claim) => `loom.claim.${claim}`)];

/** The seat of a `work.caller`.  A caller of no known kind sees the rows of no tenant. */
export function seatOf(caller: unknown): Seat {
  const { kind, tenant, user } = (caller ?? {}) as {
    kind?: unknown;
    tenant?: unknown;
    user?: Readonly<Record<string, unknown>>;
  };
  if (kind === "system") return PLATFORM;
  const claims = ROW_CLAIMS.map((claim) => user?.[claim]);
  return { says: [typeof tenant === "string" ? tenant : "", ...claims.map((value) => String(value ?? ""))] };
}

const same = (a: Seat | undefined, b: Seat): boolean =>
  a !== undefined &&
  ("platform" in a ? "platform" in b : "says" in b && a.says.every((value, i) => value === b.says[i]));

const text = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/** One statement, so it costs one round trip.  The platform role is named after the login
 *  that may take it (platform/row-policies.ts). */
const sitting = (seat: Seat): string =>
  `select set_config('role', ${"platform" in seat ? "session_user || '_platform'" : "'none'"}, true), ${SETTINGS.map(
    (name, i) => `set_config('${name}', ${text("platform" in seat ? "" : seat.says[i]!)}, true)`,
  ).join(", ")}`;

/** Both adapters' handles take a statement as text.  MikroORM writes what it holds back at
 *  a flush, which has to happen in the seat it was changed in. */
type Handle = {
  execute(statement: string): Promise<unknown>;
  flush?: () => Promise<void>;
};

/** One store call that runs, and what ends with it. */
interface Call {
  readonly seat: Seat;
  readonly of: Seating;
  /** The calls made inside it that run.  It is not at work meanwhile: it waits for them. */
  inside: number;
  ended: boolean;
  over: Promise<void>;
  end: () => void;
}

/** The call a statement is made in. */
const within = new AsyncLocalStorage<Call>();

/** The seat of one transaction, its savepoints included. */
export class Seating {
  /** Undefined where the database may say something else: before the first statement, and
   *  after a savepoint was rolled back. */
  #now: Seat | undefined;
  /** The calls whose statements run in it. */
  readonly #running = new Set<Call>();
  #turn: Promise<void> = Promise.resolve();

  /** Runs `body` on `db` in `seat`.  Calls of one seat run side by side; one of another
   *  waits for them.  A call made inside another does not wait for that one: it takes the
   *  seat over while the other waits for its answer, and gives it back. */
  async take<T>(seat: Seat, db: Db, body: () => Promise<T>): Promise<T> {
    const store = within.getStore();
    const around = store?.of === this && !store.ended ? store : undefined;
    if (around !== undefined && around.inside++ === 0) this.#leave(around);
    const call: Call = { seat, of: this, inside: 0, ended: false, over: Promise.resolve(), end: () => undefined };
    /** The seat goes back to the call around, once the last one made inside it is over. */
    const giveBack = async (): Promise<void> => {
      if (around !== undefined && --around.inside === 0) await this.#sit(around, db);
    };
    let answer: T;
    try {
      await this.#sit(call, db);
      try {
        answer = await within.run(call, body);
      } finally {
        call.ended = true;
        this.#leave(call);
      }
    } catch (error) {
      // The transaction may be over, and then takes no seat either: the first error is the answer.
      await giveBack().catch(() => undefined);
      throw error;
    }
    await giveBack();
    return answer;
  }

  /** `call` may send its statements once this is over. */
  #sit(call: Call, db: Db): Promise<void> {
    const turn = this.#turn.then(async () => {
      // By its turn it may have made another call, which gives the seat back again.
      if (call.ended || call.inside > 0) return;
      if (!same(this.#now, call.seat)) {
        await Promise.all([...this.#running].map(({ over }) => over));
        const handle = db as unknown as Handle;
        if (this.#now !== undefined) await handle.flush?.();
        this.#now = undefined;
        await handle.execute(sitting(call.seat));
        this.#now = call.seat;
      }
      call.over = new Promise((resolve) => {
        call.end = resolve;
      });
      this.#running.add(call);
    });
    this.#turn = turn.catch(() => undefined);
    return turn;
  }

  #leave(call: Call): void {
    this.#running.delete(call);
    call.end();
  }

  /** A savepoint was rolled back, and the database went back to what it had before. */
  forget(): void {
    this.#now = undefined;
  }
}

/** Logs what the policies refused.  Generated code asks only for rows its caller may have,
 *  so this is a statement without its tenant filter, or a fault in the policies. */
export function rowRefused(error: unknown): void {
  baseLogger.error({ event: "row_security_refused", error: String((error as { cause?: unknown })?.cause ?? error) });
}
