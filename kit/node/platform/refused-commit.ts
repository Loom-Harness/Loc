// The database refused a transaction because another one was changing the same rows:
// a serialization failure (40001) or a deadlock (40P01).  Nothing of it is stored, so
// the request answers 409 under its own code and can be sent again as it is.  The app
// never sends it again by itself.
//
//   middleware: [mayHaveEffects("a mail was sent")] as const   // on a route
//
// names what the route's body may have done outside the database before that, which no
// rollback undoes; the answer then says so instead.
import type { Context } from "hono";
import { requestLog } from "~/platform/obs/als";
import { recordDomainFault } from "~/platform/obs/metrics";
import { answerProblem } from "~/platform/wire";

const EFFECTS = "outsideEffects";
const REFUSED = "refusedCommit";

/** The route middleware that names a route's effects outside the database. */
export function mayHaveEffects(
  ...effects: string[]
): (c: Context, next: () => Promise<void>) => Promise<void> {
  return (c, next) => {
    c.set(EFFECTS, effects);
    return next();
  };
}

/** The SQLSTATE of a refusal, on `err` or on what it wraps. */
function refusal(err: unknown): string | undefined {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    const { code } = e as { code?: unknown };
    if (code === "40001" || code === "40P01") return code;
  }
  return undefined;
}

/** The 409 for a refused transaction, or undefined when `err` is something else. */
export function refusedCommit(err: unknown, c: Context): Response | undefined {
  const sqlstate = refusal(err);
  if (sqlstate === undefined) return undefined;
  c.set(REFUSED, true);
  const effects = c.get(EFFECTS) as readonly string[] | undefined;
  requestLog().warn({ event: "conflict", message: `the database refused the transaction (${sqlstate})`, status: 409 });
  recordDomainFault("conflict");
  const rest = effects
    ? `Before that, this may have happened: ${effects.join(", ")}.`
    : "It can be sent again as it is.";
  return answerProblem(c, 409, {
    title: "Conflict",
    detail: `Another request was changing the same data at the same time, so this change was not stored. ${rest}`,
    code: "problem.concurrent-write",
  });
}

/** Whether `refusedCommit` answered this request.  This 409 is not stored under the
 *  request's key, as every other one is: nothing was stored, so the same request has to
 *  run when it is sent again. */
export const wasRefused = (c: Context): boolean => c.get(REFUSED) === true;
