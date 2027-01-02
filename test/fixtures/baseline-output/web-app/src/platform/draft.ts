// Every write of the app goes out through a draft.
//
// A draft is opened once (`src/lib/write.ts`), when a form opens or a button is
// pressed, and fixes what the write is about: the record, the version it was filled
// from, and the `Idempotency-Key` of the attempt.  The page may load a newer record, or show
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
//     the new values go out.  If it fails with a 5xx again, it may do so for ever,
//     and nobody can tell whether the first one was saved: the submit says so, and
//     the one after it is a new write.
//
// A server that keeps no keys would run a repeat again, so nothing is repeated
// there (`REPEATS_FOR_MS` is 0): the next submit says that the write may have been
// saved, and the one after it is a new write.
import { ApiError } from "../api/client";
import { ATTEMPT_KEY, attemptKey } from "./attempt-key";
import { REPEATS_FOR_MS, REQUEST_KEY_TAKEN, REQUEST_RUNNING } from "./draft.params";

/** What a write is about: nothing for a create, else the record, and the version
 *  its values come from where the server checks one. */
export interface WriteTarget {
  readonly id?: string;
  readonly rowVersion?: number;
}

/** Sends one request about `to`, which has no `id` for a create; `headers` go with
 *  it. */
export type SendWrite<I, O> = (
  to: { readonly id?: string },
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

/** The problem code of a refusal, when it carries one. */
const codeOf = (err: ApiError): string | undefined => {
  const code = (err.body as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : undefined;
};

const isStillRunning = (err: unknown): boolean =>
  err instanceof ApiError && codeOf(err) === REQUEST_RUNNING;

/** The write answered an `error` the model declares, whatever its status: it was
 *  run and nothing was saved. */
const isDeclaredError = (err: ApiError): boolean => {
  const type = (err.body as { type?: unknown } | null | undefined)?.type;
  return typeof type === "string" && type.startsWith("/errors/");
};

/** Does the failure leave open whether the write was done?  No answer, a 5xx
 *  that names no declared error (a proxy's says nothing about the server behind
 *  it), or the server's word that the first request still runs. */
const leavesOpen = (err: unknown): boolean =>
  !(err instanceof ApiError) || isFault(err) || isStillRunning(err);

/** Something answered, and all it says is that the request failed. */
const isFault = (err: unknown): boolean =>
  err instanceof ApiError && err.status >= 500 && !isDeclaredError(err);

/** Does the refusal of a repeat say nothing about the first request?  The key
 *  belongs to another caller (the user has signed in again, as someone else or
 *  with other claims), or a 403 or 409 comes from something that does not name its
 *  reason. */
const isUnclear = (err: unknown): boolean =>
  err instanceof ApiError &&
  !isDeclaredError(err) &&
  (err.status === 403 || err.status === 409) &&
  (codeOf(err) ?? REQUEST_KEY_TAKEN) === REQUEST_KEY_TAKEN;

const isSignedOut = (err: unknown): boolean =>
  err instanceof ApiError && err.status === 401 && !isDeclaredError(err);

/** The version a save of the record at `from` made: the answer's, when it is the
 *  record.  Most writes answer nothing.  Then it is one more, since a request
 *  saves the record once, its parts included, and each save adds one. */
function versionMade(answer: unknown, from: number): number {
  const made = (answer as { rowVersion?: unknown } | null | undefined)?.rowVersion;
  return typeof made === "number" ? made : from + 1;
}

/** A draft over `send`. */
export function openDraft<I, O>(
  send: SendWrite<I, O>,
  target: WriteTarget,
  /** The version of the record on screen, for a target that names none. */
  loadedVersion: (to: { readonly id?: string }, input: I) => number | undefined = () => undefined,
  { now = Date.now, repeatsForMs = REPEATS_FOR_MS } = {},
): Draft<I, O> {
  const to = target.id === undefined ? {} : { id: target.id };
  let rowVersion = target.rowVersion;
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
        ...(rowVersion === undefined ? {} : { "If-Match": `"${rowVersion}"` }),
      });
      unanswered = undefined;
      return answer;
    } catch (err) {
      if (repeats && isUnclear(err)) return unknown();
      unanswered = leavesOpen(err) || (repeats && isSignedOut(err)) ? attempt : undefined;
      // Still running is no answer yet, and reads like one that never came.
      throw isStillRunning(err) ? new Error("no answer yet") : err;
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
    if (!sentOnce) rowVersion ??= loadedVersion(to, input);
    sentOnce = true;
    const open = unanswered;
    if (open !== undefined) {
      if (now() - open.since >= repeatsForMs) return unknown();
      if (JSON.stringify(open.input) === JSON.stringify(input)) return request(open);
      let saved: O | undefined;
      let refused = false;
      try {
        saved = await request(open);
      } catch (err) {
        if (isFault(err)) return unknown();
        if (err instanceof EarlierSave || unanswered !== undefined) throw err;
        refused = true;
      }
      if (!refused) {
        // Whatever anyone else has changed since is still refused: the version is
        // the one this save made, never the one on screen.
        if (rowVersion !== undefined) rowVersion = versionMade(saved, rowVersion);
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
