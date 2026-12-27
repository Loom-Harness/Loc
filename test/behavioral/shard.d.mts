/** Hand-written types for `shard.mjs`, which plain-node runners import, so it has
 *  no build step.  `tsconfig.test.json` does not set `allowJs`; this file is what
 *  gives `shard.test.ts` real signatures. */

/** One behavioural case, by its unique name. */
export interface NamedCase {
  readonly name: string;
}

/** Parse `i/N` (0-based i < N).  Absent or empty: the whole list as one shard.
 *  `variable` names the environment variable in the error. */
export declare function parseShard(
  spec: string | null | undefined,
  variable?: string,
): {
  index: number;
  count: number;
};

/** The shard (0-based) that owns `name` among `names`. */
export declare function shardOf(name: string, names: readonly string[], count: number): number;

/** Split `cases` into `count` slices; throws when a name repeats. */
export declare function partition<C extends NamedCase>(cases: readonly C[], count: number): C[][];

/** The ways `slices` fails to cover `cases` exactly once; empty when sound. */
export declare function coverageProblems(
  cases: readonly NamedCase[],
  slices: readonly (readonly NamedCase[])[],
): string[];

/** Whether this shard runs the run-level check it is asked about, by the order of asking. */
export declare function checkDealer(shard: { index: number; count: number }): () => boolean;
