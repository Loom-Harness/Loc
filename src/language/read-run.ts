// What is read off the AST once per validation run.
//
// The checks of one run read an AST nothing writes to: macro expansion has happened, and
// a run is synchronous.  So a pure function of the tree (the nodes of a document, the
// declarations of a project) is computed once in a run and answered from memory after.
//
// Outside a run nothing is kept, because a macro may be writing into the tree: every
// call computes afresh.
//
// The validation of a whole build is many runs over one tree.  Between `startReading`
// and `stopReading`, which the document builder calls around it, the runs share one
// memory.

type Memory = Map<unknown, Map<object, unknown>>;

/** The memory of the run on the stack. */
let active: Memory | undefined;
/** The memory the runs of one build share. */
let shared: Memory | undefined;

/** Nothing writes to the tree from here until `stopReading`. */
export function startReading(): void {
  shared = new Map();
}

export function stopReading(): void {
  shared = undefined;
}

/** `compute`, answered once per run for each `key`.  Callers must not change the answer. */
export function oncePerRun<K extends object, V>(compute: (key: K) => V): (key: K) => V {
  return (key) => {
    if (active === undefined) return compute(key);
    let answers = active.get(compute);
    if (!answers) {
      answers = new Map();
      active.set(compute, answers);
    }
    if (!answers.has(key)) answers.set(key, compute(key));
    return answers.get(key) as V;
  };
}

/** Run `fn` as one run.  `fn` must be synchronous: the memory is module state, gone when
 *  `fn` returns.  A nested call belongs to the enclosing run. */
export function asReadRun<T>(fn: () => T): T {
  if (active !== undefined) return fn();
  active = shared ?? new Map();
  try {
    return fn();
  } finally {
    active = undefined;
  }
}
