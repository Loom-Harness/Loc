// The frame of a body: what it opens on the `work` of its entry, and its transaction.
//
//   const response = await work.transaction(async (work) => {
//     const orders = new OrderRepository(work);
//     …
//     await work.raise(raisedBy(work.caller, workflowEvents));
//   });

import { openOnWork, repositoryRef } from "../../../generator/typescript/open-repository.js";
import { handedRepoRef } from "../../../generator/typescript/repository-port-builder.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import type { IsolationLevel } from "../../../ir/types/loom-ir.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { pgIsolationLevel } from "./command-entry.js";

/** The variable a body holds its `work` in. */
export const WORK = "__work";

const names = (lines: readonly string[], name: string): boolean =>
  new RegExp(`\\b${name}\\b`).test(blankTsLiterals(lines.join("\n")));

/** The user of a body's caller, bound where `lines` name one.  Nobody has no user,
 *  whatever the type says: a mask's `currentUser ?? null` sees it. */
export const currentUserLine = (lines: readonly string[], pad: string): string[] =>
  names(lines, "currentUser") ? [`${pad}const currentUser = ${WORK}.caller.user;`] : [];

/** The `work` a function is given as `given`, on `database` in an app with several. */
export const onDatabaseLine = (
  given: string,
  database: string | undefined,
  pad: string,
): string[] =>
  database === undefined ? [] : [`${pad}const ${WORK} = ${given}.on(${JSON.stringify(database)});`];

type Repos = readonly { readonly aggName: string; readonly repoName: string }[];

/** The repositories of a body. */
export interface BodyStores {
  open(repos: Repos, pad: string): string[];
  /** Those the lines of a `with` block name, opened again for its caller. */
  reopen(lines: readonly string[], pad: string): string[];
}

export function bodyStores(handleOf: (repoName: string) => string): BodyStores {
  const opened: Repos[number][] = [];
  const opens = (repos: Repos, pad: string): string[] =>
    repos.map(
      (r) =>
        `${pad}const ${handleOf(r.repoName)}: ${handedRepoRef(r.aggName)} = ${openOnWork(repositoryRef(r.aggName), WORK)};`,
    );
  return {
    open(repos, pad) {
      opened.push(...repos);
      return opens(repos, pad);
    },
    reopen: (lines, pad) =>
      opens(
        opened.filter((r) => names(lines, handleOf(r.repoName))),
        pad,
      ),
  };
}

const OPENED = /^(\s*)const (\w+): \S+ = new \S+\(__work\);$/;

/** `lines` without the repositories nobody reads in their scope: a `with` block and a
 *  transaction open those they use themselves. */
export function withoutUnread(text: readonly string[]): string[] {
  const lines = text.flatMap((l) => l.split("\n"));
  const indentOf = (l: string): number => /^ */.exec(l)![0].length;
  return lines.filter((line, at) => {
    const [, pad, name] = OPENED.exec(line) ?? [];
    if (pad === undefined || name === undefined) return true;
    const scope: string[] = [];
    let hidden = -1;
    for (const l of lines.slice(at + 1)) {
      if (l.trim() === "") continue;
      if (indentOf(l) < pad.length) break;
      if (hidden >= 0 && indentOf(l) >= hidden) continue;
      const again = OPENED.exec(l);
      hidden = again?.[2] === name ? again[1]!.length : -1;
      if (hidden < 0) scope.push(l);
    }
    return names(scope, name);
  });
}

/** The line that opens a transaction of the body's `work`, and the one that closes it. */
export const openTransaction = (pad: string, head = ""): string =>
  `${pad}${head}await ${WORK}.transaction(async (${WORK}) => {`;
export const closeTransaction = (
  pad: string,
  level: IsolationLevel | undefined,
  tail = ";",
): string =>
  `${pad}}${level === undefined ? "" : `, ${JSON.stringify(pgIsolationLevel(level))}`})${tail}`;

/** `body`, one level inside a statement at `pad`, in a transaction of the body's `work`.
 *  `head` stands before the call, `tail` after it. */
export const inTransaction = (at: {
  readonly pad: string;
  readonly head?: string;
  readonly body: readonly string[];
  readonly level: IsolationLevel | undefined;
  readonly tail?: string;
}): string[] => [
  openTransaction(at.pad, at.head),
  ...withoutUnread(at.body),
  closeTransaction(at.pad, at.level, at.tail),
];

/** Raise what the body collected: at its end and inside its transaction, so a durable
 *  event commits with the rows it is about, and the others go out after the commit. */
export const raiseCollected = (pad: string, events = "workflowEvents"): string =>
  `${pad}await ${WORK}.raise(${T.raisedBy}(${WORK}.caller, ${events}));`;
