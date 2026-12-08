// The queue `stats()` verb and the built-in record it answers.
//
// `jobs.stats()` reads a queue's management counters and touches no message:
// how many messages are ready (`depth`) and how many consumers are attached
// (`consumers`).  The answer is the built-in record `QueueStats`, spliced into
// a context that calls the verb so it types, lowers and renders through the
// ordinary payload path.  The name is reserved there
// (`loom.queue-stats-name-reserved`).
//
// Pure data and naming: the macro layer, typing, the IR and the emitters read
// these names from here.

/** The queue verb that reads the counters. */
export const QUEUE_STATS_VERB = "stats";

/** The built-in record `stats()` answers. */
export const QUEUE_STATS_TYPE = "QueueStats";

/** `QueueStats`' fields, in wire order. */
export const QUEUE_STATS_FIELDS: readonly { readonly name: string; readonly doc: string }[] = [
  { name: "depth", doc: "messages ready for delivery" },
  { name: "consumers", doc: "consumers attached to the queue" },
];
