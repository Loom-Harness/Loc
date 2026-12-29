/** Hand-written types for `ci-red-alarm.mjs`, which the workflow runs with plain node. */

export type Kind = "reference" | "frozen";

export declare const ISSUES: Readonly<
  Record<Kind, { readonly label: string; readonly title: string; readonly body: string }>
>;

export declare function kindOfJob(workflow: string, job: string): Kind;

/** Kind → the jobs that failed. */
export declare function kindsOfFailure(
  workflow: string,
  jobs: readonly { readonly name: string; readonly conclusion: string | null }[],
): Map<Kind, string[]>;

export declare function latestPerWorkflow<
  R extends { readonly workflow_id: number; readonly created_at: string },
>(runs: readonly R[]): R[];

/** Workflow files whose runs on `main` say nothing about `main`. */
export declare const UNWATCHED: readonly string[];

/** The jobs, with one that its own time limit cut off as `timed_out`. */
export declare function withTimeouts<
  J extends {
    readonly name: string;
    readonly conclusion: string | null;
    readonly started_at?: string | null;
    readonly completed_at?: string | null;
  },
>(jobs: readonly J[], workflow: string): J[];

/** The failed stacks of a job that runs them all, as jobs of their own. */
export declare function stacksOf(job: string, log: string): string[];

export declare function alarm(
  mode: "red" | "recovered",
  run: unknown,
  io: {
    call: (path: string, init?: { method: string; json: unknown }) => Promise<unknown>;
    now?: number;
  },
): Promise<void>;
