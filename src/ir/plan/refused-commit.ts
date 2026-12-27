// The answer to a request whose transaction the database refused because another
// one was changing the same rows: a serialization failure under
// `serializable` / `repeatableRead`, or a deadlock.
//
// The transaction is rolled back, so none of its changes is stored, and the same
// request can be sent again as it is.  It answers 409 under a code of its own:
//
//   - not `problem.version-conflict`: that one says the caller worked from a
//     stale row and has to reload; here there is nothing to reload;
//   - not 503 with `Retry-After`: clients and proxies repeat a 503 by themselves,
//     and there is no automatic retry of a refused commit.
//
// What cannot be rolled back is an effect outside the database.  A route whose
// body may have had one before the commit names it in the answer
// (`outsideEffects`), so nobody repeats a request that has sent a mail without
// knowing.

/** `serialization_failure` and `deadlock_detected`. */
export const REFUSED_COMMIT_SQLSTATES = ["40001", "40P01"] as const;

export const CONCURRENT_WRITE = {
  status: 409,
  title: "Conflict",
  code: "problem.concurrent-write",
  detail:
    "Another request was changing the same data at the same time, so this change was not stored. It can be sent again as it is.",
  /** The detail where an outside effect may have happened. */
  detailAfter: (effects: readonly string[]): string =>
    `Another request was changing the same data at the same time, so this change was not stored. Before that, this may have happened: ${effects.join(", ")}.`,
  /** What a form shows.  It does not say "try again": an effect may have happened. */
  text: "Someone else was saving at the same time, so your change was not saved.",
} as const;
