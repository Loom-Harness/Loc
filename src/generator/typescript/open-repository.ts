// How generated node code opens a repository.  Every emitter writes it through
// here, so what a repository is opened with changes in one place
// (`test/system/open-repository-census.test.ts`).

import { T } from "./ts-symbols.js";

/** Open `repository` (its class, as the file spells it) over `handle`, raising its
 *  events through `dispatcher`; all three are expressions in the emitted code. */
export function openRepository(repository: string, handle: string, dispatcher: string): string {
  return `new ${repository}(${handle}, ${dispatcher})`;
}

/** Open `repository` on `work`, an expression: the same caller, in the same
 *  transaction.  Only where the repository's own adapter uses a `work`. */
export function openOnWork(repository: string, work = "work"): string {
  return `new ${repository}(${work})`;
}

/** The adapters whose repositories work through a `work` (#7878, step 10).  Code that
 *  has none yet still constructs them with a handle and a dispatcher, and the
 *  constructor makes one (`workMember`), so the adapters convert one at a time. */
export const REPOSITORIES_USE_WORK: Readonly<Record<"drizzle" | "mikroorm", boolean>> = {
  drizzle: false,
  mikroorm: false,
};

/** The members of a repository that uses a `work`, in place of its handle and its
 *  dispatcher.  `db` and `events` are the types its constructor takes today, and
 *  `handle` the database it lives on, as an expression over `db`.  A `work` is on it
 *  already. */
export function workMember(db: string, events: string, handle = "db"): string[] {
  return [
    `  private readonly work: ReturnType<typeof ${T.ambientWork}>;`,
    `  constructor(db: ${db} | ReturnType<typeof ${T.ambientWork}>, events?: ${events}) {`,
    `    this.work = ${T.ambientWork}(db, events${handle === "db" ? "" : `, (db: ${db}) => ${handle}`});`,
    `  }`,
  ];
}
