// What a write route declares about its transaction: the isolation level, and whether
// it counts its caller first.  A request with an `Idempotency-Key` runs in one
// transaction that also stores its answer.  The database takes a level for the
// outermost transaction only, and a count is taken before it opens (`countsBefore`), so
// whoever opens it asks the route first.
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

/** The route middleware that declares that a route counts its caller before it
 *  writes.  It does nothing itself: whoever opens the transaction reads it. */
export const countsFirst: (context: unknown, next: () => Promise<void>) => Promise<void> =
  Object.assign((_context: unknown, next: () => Promise<void>): Promise<void> => next(), {
    [COUNTS]: true,
  });

const APART = Symbol("callsOutside");

/** The route middleware that declares that a route calls another service.  Its store calls
 *  are transactions of their own, so that no database connection waits for that service.
 *  It does nothing itself: whoever opens the transaction reads it. */
export const callsOutside: (context: unknown, next: () => Promise<void>) => Promise<void> =
  Object.assign((_context: unknown, next: () => Promise<void>): Promise<void> => next(), {
    [APART]: true,
  });

/** Whether one of a route's handlers declares that it calls another service. */
export function declaresOutsideCall(handlers: readonly unknown[]): boolean {
  return handlers.some((handler) => (handler as { [APART]?: boolean })[APART] === true);
}

/** Whether one of a route's handlers declares that it counts first. */
export function declaresCount(handlers: readonly unknown[]): boolean {
  return handlers.some((handler) => (handler as { [COUNTS]?: boolean })[COUNTS] === true);
}
