/** Hand-written types for `queue-same-tree.mjs`, which the workflows run with plain node. */

export interface Commit {
  readonly sha: string;
  readonly tree: string;
  readonly parents: readonly string[];
}

/** What `decide` reads.  A fact that is missing is a reason to run. */
export interface Facts {
  readonly event: string;
  readonly ref: string;
  /** The job that tests the tree, by its check name; a trailing `*` takes a matrix. */
  readonly job: string;
  readonly group?: Commit;
  readonly head?: Commit;
  readonly pr?: { readonly number: number; readonly head: string; readonly base: string };
  readonly baseInHead?: boolean;
  /** Whether the PR was ever a PR against another branch. */
  readonly retargeted?: boolean;
  /** Every PR that has the head commit, with the branch it targets. */
  readonly headPulls?: readonly { readonly number: number; readonly base: string }[];
  readonly gates?: readonly {
    readonly status: string;
    readonly conclusion: string | null;
    readonly started_at: string;
  }[];
  readonly runs?: readonly {
    readonly id: number;
    readonly event: string;
    readonly head_sha: string;
    readonly status: string;
    readonly conclusion: string | null;
    readonly created_at: string;
  }[];
  readonly jobs?: readonly {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
  }[];
  /** The run `jobs` were read from. */
  readonly jobsOf?: number;
}

export interface Answer {
  readonly skip: boolean;
  readonly why: string;
}

export interface Input {
  readonly event: string;
  readonly ref: string;
  readonly sha: string;
  readonly workflow: string;
  readonly job: string;
  /** Reads a path under `/repos/<owner>/<repo>`; throws on any error. */
  readonly get: (path: string) => Promise<unknown>;
}

export declare function parseQueueRef(ref: string | undefined): { pr: number; base: string } | null;
export declare function decide(facts: Facts): Answer;
export declare function readFacts(input: Input): Promise<Facts>;
export declare function answer(input: Input): Promise<Answer>;
