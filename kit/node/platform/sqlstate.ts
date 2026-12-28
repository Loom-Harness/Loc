// What a database error says about itself.  drizzle wraps the driver's error, so each
// fact is on the error or on its `cause`.
type DatabaseError = { code?: string; constraint?: string };

function read(err: unknown, fact: keyof DatabaseError): string | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const { [fact]: own, cause } = err as DatabaseError & { cause?: DatabaseError | null };
  return own ?? cause?.[fact];
}

/** The SQLSTATE of a database error, e.g. "23505" for a unique violation. */
export const sqlState = (err: unknown): string | undefined => read(err, "code");

/** The constraint a database error names. */
export const violatedConstraint = (err: unknown): string | undefined => read(err, "constraint");
