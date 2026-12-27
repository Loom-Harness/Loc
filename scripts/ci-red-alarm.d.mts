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
