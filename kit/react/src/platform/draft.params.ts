// Stand-in for the generated `src/platform/draft.params.ts` (the kit's typecheck
// and tests compile against it; generation emits the values the server uses).

/** How long an unanswered write is repeated under its key: well under the time
 *  the server keeps one, and not at all by a server that keeps none. */
export const REPEATS_FOR_MS: number = 12 * 60 * 60 * 1000;
/** The codes the server's key store refuses a repeat with. */
export const REQUEST_RUNNING: string = "problem.request-running";
export const REQUEST_KEY_TAKEN: string = "problem.request-key-taken";
