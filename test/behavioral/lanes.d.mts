export function startLanes<J extends { exclusive?: boolean }, L, R>(
  jobs: J[],
  lanes: L[],
  run: (job: J, lane: L) => Promise<R>,
): Promise<R>[];
