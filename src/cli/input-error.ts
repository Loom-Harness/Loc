/** A mistake in what the command was given (a file that is not there), as
 *  opposed to a fault of the CLI: `ddd` prints its message alone. */
export class InputError extends Error {}

/** True when `err` is the user's to fix: an {@link InputError}, or the file
 *  system refusing a path (a node errno). */
export function isInputError(err: unknown): err is Error {
  if (err instanceof InputError) return true;
  return err instanceof Error && /^E[A-Z]+$/.test((err as NodeJS.ErrnoException).code ?? "");
}
