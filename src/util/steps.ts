// Work in steps: a generator yields wherever a newer edit may interrupt it.  A command
// runs it through (`runSteps`), an editor looks between two steps whether it is still
// wanted.

export type Steps<T> = Generator<undefined, T, undefined>;

/** Runs every step, and returns the result. */
export function runSteps<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** `steps`, each of them run by `scope`: a scope that is open only during a step never
 *  covers what runs between two. */
export function* scopedSteps<T>(
  scope: (step: () => IteratorResult<undefined, T>) => IteratorResult<undefined, T>,
  steps: Steps<T>,
): Steps<T> {
  for (;;) {
    const step = scope(() => steps.next());
    if (step.done) return step.value;
    yield;
  }
}
