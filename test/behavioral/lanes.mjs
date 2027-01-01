// The jobs of a behavioural leg, several at a time.
//
// A lane runs one job after another and owns what its jobs must not share (a database, a
// port); which job it takes next depends on what is free.  The caller reads the outcomes in
// the order of `jobs`, whichever lane ran each, so a leg's log reads as if they ran in turn.
//
// Pure and dependency-free: the fast suite imports it (lanes.test.ts).

/**
 * Start `jobs` over `lanes`, each job on exactly one lane.
 *
 * At most one job with `exclusive` runs at a time: such a job uses something there is one of
 * for all lanes.  The lanes take the other jobs meanwhile.
 *
 * @template {{ exclusive?: boolean }} J
 * @template L, R
 * @param {J[]} jobs
 * @param {L[]} lanes
 * @param {(job: J, lane: L) => Promise<R>} run
 * @returns {Promise<R>[]} one promise per job, in the order of `jobs`; a job that throws
 *   rejects its own and no other
 */
export function startLanes(jobs, lanes, run) {
  if (lanes.length === 0) throw new Error("startLanes: no lane to run on");
  const settled = jobs.map(() => Promise.withResolvers());
  // A job may fail long before the caller comes to read it.
  for (const s of settled) s.promise.catch(() => {});
  const waiting = jobs.map((_, i) => i);
  /** The exclusive job that runs now, or null. */
  let held = null;
  const work = async (lane) => {
    while (waiting.length > 0) {
      const at = waiting.findIndex((i) => !(held && jobs[i].exclusive));
      if (at < 0) {
        // Only exclusive jobs are left, and one of them runs.
        await held;
        continue;
      }
      const [i] = waiting.splice(at, 1);
      const done = (async () => run(jobs[i], lane))().then(settled[i].resolve, settled[i].reject);
      if (jobs[i].exclusive) {
        held = done.then(() => {
          held = null;
        });
        await held;
      } else {
        await done;
      }
    }
  };
  for (const lane of lanes) void work(lane);
  return settled.map((s) => s.promise);
}
