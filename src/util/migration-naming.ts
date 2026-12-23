// The migration chain's directory name and version clock.  A leaf of its own:
// the playground's page reads both, and reaching them through
// `system/migration-chain` would put the whole migrations builder in the page's
// eager JavaScript.

/** The chains' directory, beside the entry `.ddd`. */
export const MIGRATIONS_DIR = "migrations";

/** The current UTC instant as `YYYYMMDDHHMMSS` — the clock `migrate add`
 *  numbers a generation from. */
export function utcVersionNow(date: Date = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    p(date.getUTCFullYear(), 4) +
    p(date.getUTCMonth() + 1) +
    p(date.getUTCDate()) +
    p(date.getUTCHours()) +
    p(date.getUTCMinutes()) +
    p(date.getUTCSeconds())
  );
}
