// Auto-generated.
// drizzle builds a failed query's message out of its bound values
// (`Failed query: <sql>\nparams: a,b`), so every value of the row, hidden or
// not, would reach whatever prints the error: a log line, the stored error of a
// dead letter, an error that wraps it.  The message becomes the statement and
// the database's own error instead, which quotes no value either
// (`withoutValue`), and the values are not kept on the error.
//
// drizzle's constructor assigns `params` and then `cause`, and captures the
// stack after that, so accessors on the prototype rewrite the error as it is
// built.
import { DrizzleQueryError } from "drizzle-orm";
import { standsFor, withoutValue } from "~/platform/obs/database-text";

const reason = (cause: unknown): string => {
  if (!(cause instanceof Error)) return "";
  const { code } = cause as { code?: unknown };
  return `: ${cause.message}${typeof code === "string" ? ` [${code}]` : ""}`;
};

Object.defineProperty(DrizzleQueryError.prototype, "params", {
  configurable: true,
  set() {},
});

Object.defineProperty(DrizzleQueryError.prototype, "cause", {
  configurable: true,
  set(this: DrizzleQueryError, cause: unknown) {
    if (cause instanceof Error) {
      withoutValue(cause);
      standsFor(this, cause);
    }
    Object.defineProperty(this, "cause", { configurable: true, writable: true, value: cause });
    this.message = `Failed query: ${this.query}${reason(cause)}`;
  },
});
