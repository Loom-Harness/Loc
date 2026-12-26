// The isolation level a write route declares.  A request with an `Idempotency-Key`
// runs in one transaction that also stores its answer.  The database takes a level
// for the outermost transaction only, so whoever opens it asks the route first.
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
