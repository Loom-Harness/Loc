// How a MikroORM repository works through its `work` (#7878, step 10): one private
// method makes every call to the database, and one helper writes the transaction of
// a save.
//
//   return this.#query(async (em) => { … });          // a read, or a single write
//
//   await this.work.transaction(async (work) => {     // a save
//     await this.#query(async (em) => { … }, work);
//     await work.raise(raisedBy(work.caller, pendingEvents, …));
//   });

import type { AggregateIR } from "../../../ir/types/loom-ir.js";
import { eventsCarryRowTenant } from "../../../ir/util/tenant-stance.js";
import { ref } from "../../_imports/symbol.js";
import { tsNamed } from "../../_imports/ts.js";
import { authModule, NODE_MODULES } from "../layout.js";
import { workMember } from "../open-repository.js";
import { ownHandle } from "../own-handle.js";
import { T, TT } from "../ts-symbols.js";

/** The user a repository's own predicates compare with, as an expression. */
export const WORK_USER = "this.work.caller.user";

/** Who a save stamps its row with, as an expression inside its transaction. */
export const workStamp = (): string =>
  `${ref(tsNamed(authModule("callers"), "stampedBy"))}(work.caller)`;

/** `body`, one level deeper. */
export const indented = (body: readonly (string | null | false)[]): string[] =>
  body
    .filter((l): l is string => typeof l === "string")
    .flatMap((l) => l.split("\n"))
    .map((l) => (l === "" ? l : `  ${l}`));

/** The members of the repository class ahead of its reads.  `#query` is a private
 *  name, which no `find` of the model can take. */
export function mikroWorkMembers(database: string | undefined): string[] {
  return [
    ...workMember(TT.EntityManager, TT.DomainEventDispatcher, ownHandle(database)),
    "",
    ...mikroQueryMember(),
  ];
}

/** `#query`: the one way a repository reaches the database. */
export function mikroQueryMember(): string[] {
  return [
    "  /** One call to the database, answering the rows its caller may see. */",
    `  #query<Answer>(body: (em: ${TT.EntityManager}) => Promise<Answer>, work = this.work): Promise<Answer> {`,
    `    return work.run((db) => body(${ref(tsNamed(NODE_MODULES.callerFilters, "managerFor"))}(${T.sqlOf}<${TT.EntityManager}>(db), work.caller)));`,
    "  }",
  ];
}

/** The method body `body`, run as one call whose manager is bound to `em`.  Its value
 *  is the method's. */
export function queryLines(body: readonly (string | null | false)[], em = "em"): string[] {
  return [`    return this.#query(async (${em}) => {`, ...indented(body), "    });"];
}

/** The body of a delete: `root` removes the row, `children` the rows it owns.  With
 *  children it is one transaction, so a failure leaves none of them without their row. */
export function deleteLines(root: readonly string[], children: readonly string[]): string[] {
  if (children.length === 0) return queryLines(root);
  return [
    "    await this.work.transaction((work) =>",
    "      this.#query(async (em) => {",
    ...indented(indented([...root, ...children])),
    "      }, work),",
    "    );",
  ];
}

/** The transaction of a save: `write` is its statements over `em`, at the indent of a
 *  method body, and `pendingEvents` what the row raised.  The events commit with the
 *  row and go out after it. */
export function saveTransactionLines(
  agg: Pick<AggregateIR, "name" | "capabilities" | "persistedAs">,
  write: readonly (string | null | false)[],
): string[] {
  const tenant = eventsCarryRowTenant(agg) ? "aggregate.tenantId" : "undefined";
  return [
    "    await this.work.transaction(async (work) => {",
    "      await this.#query(async (em) => {",
    ...indented(indented(write)),
    "      }, work);",
    `      await work.raise(${ref(tsNamed(authModule("callers"), "raisedBy"))}(work.caller, pendingEvents, ${tenant}, { aggregate: ${JSON.stringify(agg.name)}, id: aggregate.id as string }));`,
    "    });",
  ];
}

/** Ahead of the transaction: the events the row raised, which it then no longer holds. */
export const PENDING_EVENTS = "    const pendingEvents = aggregate.pullEvents();";
