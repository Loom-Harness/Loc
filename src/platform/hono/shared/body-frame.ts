// The frame of a body that is handed the `work` of its entry.
//
//   const response = await work.transaction(async (work) => {
//     const orders = new OrderRepository(work);
//     …
//     await work.raise(raisedBy(work.caller, workflowEvents));
//   });
//
// Some of what a body calls still wants the database handle, or the handle and a
// dispatcher (the start of a workflow, a `with` block, a history).  A body that names
// them gets them off its `work` here, in one place, until those are converted (#7878).

import { T } from "../../../generator/typescript/ts-symbols.js";
import type { IsolationLevel, WorkflowStmtIR } from "../../../ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../../ir/util/walk.js";
import { blankTsLiterals } from "../../../util/ts-scan.js";
import { pgIsolationLevel } from "./command-entry.js";

/** The variable a body holds its `work` in. */
export const WORK = "__work";

const dispatcherOf = (): string => `${T.dispatcherOf}(${WORK})`;

/** Whether a statement of `body` changes who it runs for.  Its stores then ask the
 *  ambient frame at each use, which the block opens. */
export function changesCaller(body: readonly WorkflowStmtIR[]): boolean {
  let found = false;
  for (const top of body)
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "with-tenant" || s.kind === "with-user") found = true;
    });
  return found;
}

/** The handle and the dispatcher a body's stores are opened over, or the body's `work`
 *  when they are opened on that. */
export interface StoreScope {
  readonly handle: string;
  readonly events: string;
  readonly work?: string;
}

/** The scope of the stores of `body`, in its transaction or outside of one. */
export function storeScope(body: readonly WorkflowStmtIR[], inTransaction: boolean): StoreScope {
  return {
    ...(inTransaction
      ? { handle: "tx", events: "__deferred" }
      : { handle: "db", events: "events" }),
    ...(changesCaller(body) ? {} : { work: WORK }),
  };
}

const names = (lines: readonly string[], name: string): boolean =>
  new RegExp(`\\b${name}\\b`).test(blankTsLiterals(lines.join("\n")));
const deeper = (lines: readonly string[]): string[] =>
  lines.flatMap((l) => l.split("\n")).map((l) => (l === "" ? l : `  ${l}`));

/** `body`, one level inside a statement at `pad`, in a transaction of the body's `work`.
 *  `head` stands before the call, `tail` after it. */
export function inTransaction(at: {
  readonly pad: string;
  readonly head?: string;
  readonly body: readonly string[];
  readonly level: IsolationLevel | undefined;
  readonly tail?: string;
}): string[] {
  const { pad, body } = at;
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
export function onHandedWork(body: readonly string[], pad: string): string[] {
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
