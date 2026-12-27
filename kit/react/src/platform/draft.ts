// Every write of the app goes out through a draft (D-WRITE-DRAFT).
//
// A draft is opened once (`src/lib/write.ts`), when a form opens or a button is pressed, and fixes
// what the write is about: the record, the version it was filled from, and the
// `Idempotency-Key` of the attempt.  The page may load a newer record, or show
// another one, before the draft is sent; none of the three follows it.
//
// A write whose answer was lost may have been done.  The server cannot be asked
// whether a key arrived: a repeat of the request under its key gets the stored
// answer, or runs the request if it never arrived.  So the next submit
//
//   - with the same values repeats the request;
//   - with other values first repeats the OLD request.  If that succeeds, the
//     old values are saved, and the new ones are not sent: `EarlierSave` says so
//     and the form keeps them.  If the server refuses it, nothing was saved, and
//     the new values go out.
import { ApiError } from "../api/client";
import { ATTEMPT_KEY, attemptKey } from "./attempt-key";

/** How long an unanswered key is repeated.  The server keeps a key for 24 hours
 *  (`IDEMPOTENCY_KEY_TTL_HOURS`); past that a repeat would run the request again. */
export const REPEATS_FOR_MS = 12 * 60 * 60 * 1000;

/** What a write is about: nothing for a create, else the record, and the version
 *  its values come from where the server checks one. */
export interface WriteTarget {
  readonly id?: string;
  readonly version?: number;
}

/** Sends one request about `to`; `headers` go with it. */
export type SendWrite<I, O> = (
  to: { readonly id: string },
  input: I,
  headers: Record<string, string>,
) => Promise<O>;

/** Why a submit was not sent: an earlier one of the same draft, whose answer was
 *  lost, has been saved (`"saved"`), or may have been (`"unknown"`). */
export class EarlierSave extends Error {
  readonly outcome: "saved" | "unknown";
  constructor(outcome: "saved" | "unknown") {
    super(outcome === "saved" ? "an earlier save went through" : "an earlier save may have gone through");
    this.outcome = outcome;
    this.name = "EarlierSave";
  }
}

export interface Draft<I, O> {
  /** Send `input`.  While a send runs, a second one is the same send. */
  send(input: I): Promise<O>;
  /** No send runs, and none is unanswered. */
  readonly settled: boolean;
  /** Set when the last send ended in `EarlierSave`: what the earlier save
   *  answered, or `"unknown"`. */
  readonly earlier: { readonly saved: O } | "unknown" | undefined;
}

interface Unanswered<I> {
  readonly input: I;
  readonly key: string;
  readonly since: number;
}

/** What the server's key store says of a repeat: `src/ir/plan/effect-key.ts` holds
 *  the same two sentences. */
export const STILL_RUNNING = "a request with this idempotency-key is still running";
export const ANOTHER_CALLER = "the idempotency-key belongs to another caller";

const says = (err: unknown, status: number, detail: string): boolean =>
  err instanceof ApiError &&
  err.status === status &&
  (err.body as { detail?: unknown } | null | undefined)?.detail === detail;

const isStillRunning = (err: unknown): boolean => says(err, 409, STILL_RUNNING);

/** Does the failure leave open whether the write was done?  No answer, a 5xx
 *  (a proxy's says nothing about the server behind it), or the server's word that
 *  the first request still runs. */
const leavesOpen = (err: unknown): boolean =>
  !(err instanceof ApiError) ||
  err.status >= 500 ||
  isStillRunning(err);

/** Is a repeat refused for who sends it?  The caller has signed in again as
 *  someone else, or with other claims. */
const isAnotherCaller = (err: unknown): boolean => says(err, 403, ANOTHER_CALLER);

const isSignedOut = (err: unknown): boolean => err instanceof ApiError && err.status === 401;

/** A draft over `send`. */
export function openDraft<I, O>(
  send: SendWrite<I, O>,
  target: WriteTarget,
  /** The version of the record on screen, for a target that names none. */
  loadedVersion: (to: { readonly id: string }, input: I) => number | undefined = () => undefined,
  now: () => number = Date.now,
): Draft<I, O> {
  const to = { id: target.id ?? "" };
  let version = target.version;
  let sentOnce = false;
  let running: Promise<O> | undefined;
  let unanswered: Unanswered<I> | undefined;
  let earlier: Draft<I, O>["earlier"];

  /** One request under one key; keeps the attempt while its answer is open. */
  const request = async (attempt: Unanswered<I>): Promise<O> => {
    const repeats = unanswered !== undefined;
    try {
      const answer = await send(to, attempt.input, {
        [ATTEMPT_KEY]: attempt.key,
        ...(version === undefined ? {} : { "If-Match": `"${version}"` }),
      });
      unanswered = undefined;
      return answer;
    } catch (err) {
      if (repeats && isAnotherCaller(err)) return unknown();
      unanswered = leavesOpen(err) || (repeats && isSignedOut(err)) ? attempt : undefined;
      // Still running is no answer yet, and reads like one that never came.
      throw isStillRunning(err) ? new Error(STILL_RUNNING) : err;
    }
  };

  /** Give the attempt up: whether it was done cannot be learned any more. */
  const unknown = (): never => {
    unanswered = undefined;
    earlier = "unknown";
    throw new EarlierSave("unknown");
  };

  const submit = async (input: I): Promise<O> => {
    earlier = undefined;
    if (!sentOnce) version ??= loadedVersion(to, input);
    sentOnce = true;
    const open = unanswered;
    if (open !== undefined) {
      if (now() - open.since >= REPEATS_FOR_MS) return unknown();
      if (JSON.stringify(open.input) === JSON.stringify(input)) return request(open);
      let saved: O | undefined;
      let refused = false;
      try {
        saved = await request(open);
      } catch (err) {
        if (err instanceof EarlierSave || unanswered !== undefined) throw err;
        refused = true;
      }
      if (!refused) {
        // The save moved the record one version on.  Anyone else's change since
        // then moved it further, and the server still refuses to overwrite it.
        if (version !== undefined) version += 1;
        earlier = { saved: saved as O };
        throw new EarlierSave("saved");
      }
    }
    return request({ input, key: attemptKey(), since: now() });
  };

  return {
    send(input) {
      running ??= submit(input).finally(() => {
        running = undefined;
      });
      return running;
    },
    get settled() {
      return running === undefined && unanswered === undefined;
    },
    get earlier() {
      return earlier;
    },
  };
}
