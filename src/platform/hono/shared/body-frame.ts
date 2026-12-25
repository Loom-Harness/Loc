// The frame of a body that is handed the `work` of its entry.
//
//   const response = await work.transaction(async (work) => {
//     const orders = new OrderRepository(work);
//     …
//     await work.raise(raisedBy(work.caller, workflowEvents));
//   });
//
// Some of what a body calls still wants the database handle, or the handle and a
// dispatcher (the start of a workflow, a projection's reader, a history).  A body that names
// them gets them off its `work` here, in one place, until those are converted (#7878).

import { T } from "../../../generator/typescript/ts-symbols.js";
import type { IsolationLevel } from "../../../ir/types/loom-ir.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { pgIsolationLevel } from "./command-entry.js";

/** The variable a body holds its `work` in. */
export const WORK = "__work";

const dispatcherOf = (): string => `${T.dispatcherOf}(${WORK})`;

/** What a body's statements run on: its `work`, and the handle and the dispatcher that
 *  some of what they call still wants. */
export interface StoreScope {
  readonly handle: string;
  readonly events: string;
  readonly work: string;
}

/** The scope of a body, in its transaction or outside of one. */
export const storeScope = (inTransaction: boolean): StoreScope => ({
  ...(inTransaction ? { handle: "tx", events: "__deferred" } : { handle: "db", events: "events" }),
  work: WORK,
});

const names = (lines: readonly string[], name: string): boolean =>
  new RegExp(`\\b${name}\\b`).test(blankTsLiterals(lines.join("\n")));
const deeper = (lines: readonly string[]): string[] =>
  lines.flatMap((l) => l.split("\n")).map((l) => (l === "" ? l : `  ${l}`));

const OPENED = /^(\s*)const (\w+) = new \S+Repository\(__work\);$/;

/** `lines` without the repositories nobody reads in their scope: a `with` block opens
 *  those it uses itself, for its own caller. */
function withoutUnread(lines: readonly string[]): string[] {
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

/** `body`, one level inside a statement at `pad`, in a transaction of the body's `work`.
 *  `head` stands before the call, `tail` after it. */
export function inTransaction(at: {
  readonly pad: string;
  readonly head?: string;
  readonly body: readonly string[];
  readonly level: IsolationLevel | undefined;
  readonly tail?: string;
}): string[] {
  const { pad } = at;
  const body = withoutUnread(at.body.flatMap((l) => l.split("\n")));
  const inner = `${pad}  `;
  const level = at.level === undefined ? "" : `, ${JSON.stringify(pgIsolationLevel(at.level))}`;
  return [
    `${pad}${at.head ?? ""}await ${WORK}.transaction(async (${WORK}) => {`,
    ...(names(body, "__deferred") ? [`${inner}const __deferred = ${dispatcherOf()};`] : []),
    ...(names(body, "tx")
      ? [`${inner}return ${WORK}.run(async (tx) => {`, ...deeper(body), `${inner}});`]
      : body),
    `${pad}}${level})${at.tail ?? ";"}`,
  ];
}

/** The body of a function that is handed its `work`, at `pad`: what still names the
 *  handle or a dispatcher gets them. */
export function onHandedWork(lines: readonly string[], pad: string): string[] {
  const body = withoutUnread(lines.flatMap((l) => l.split("\n")));
  return [
    ...(names(body, "events") ? [`${pad}const events = ${dispatcherOf()};`] : []),
    ...(names(body, "db")
      ? [`${pad}return ${WORK}.run(async (db) => {`, ...deeper(body), `${pad}});`]
      : body),
  ];
}

/** Raise what the body collected: at its end and inside its transaction, so a durable
 *  event commits with the rows it is about, and the others go out after the commit. */
export function raiseCollected(pad: string): string {
  return `${pad}await ${WORK}.raise(${T.raisedBy}(${WORK}.caller, workflowEvents));`;
}
