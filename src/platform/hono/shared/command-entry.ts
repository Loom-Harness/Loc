// The command an entry runs its writes in (`entryCommand`,
// `src/ir/plan/entry-surface.ts`), on node.  A route names it with the
// `command(name)` middleware in its `createRoute`; the event dispatcher runs
// each reactor and event-started workflow in `runCommand(name, …)`
// (`platform/obs/command.ts`).  Both appear only
// on a deployable that hosts an observer reading `command` (`contextReadsCommand`).
// The reader may be another context's than the entry's: a body sends commands to
// any context beside its own, and the rows those write are this entry's.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { NODE_MODULES, obsModule } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { type Entry, entryCommand } from "../../../ir/plan/entry-surface.js";
import { contextReadsCommand } from "../../../ir/plan/observers.js";
import type { BoundedContextIR, IsolationLevel } from "../../../ir/types/loom-ir.js";

type EntryKey = Pick<Entry, "kind" | "owner" | "trigger">;

const HTTP: Entry["trigger"] = { via: "http", method: "post", path: "" };

/** The command name `entry` runs in on the deployable that hosts `contexts`, or
 *  undefined when it runs in none. */
export function commandNameIn(
  contexts: readonly BoundedContextIR[],
  entry: Omit<EntryKey, "trigger"> & { trigger?: Entry["trigger"] },
): string | undefined {
  if (!contexts.some(contextReadsCommand)) return undefined;
  return entryCommand({ trigger: HTTP, ...entry })?.name;
}

/** The `middleware:` line of a write route's `createRoute`, at `indent`, or
 *  nothing when the route runs in no command. */
export function commandMiddlewareLines(
  /** Every context the deployable hosts. */
  contexts: readonly BoundedContextIR[],
  entry: Omit<EntryKey, "trigger">,
  indent: string,
  /** The level the entry's transaction runs at, when it names one: the route
   *  declares it, so a transaction opened around the request runs at it too. */
  level?: IsolationLevel,
  /** What the route's body may do outside its transaction (`outsideEffects`), named for
   *  the answer to a refused commit. */
  effects: readonly string[] = [],
  /** The route counts its caller (`rateLimited`) before it writes. */
  counts = false,
  /** The route waits for another service outside a transaction (`callsOutside`). */
  waits = false,
): string[] {
  const name = commandNameIn(contexts, entry);
  const mounts: string[] = [];
  if (name !== undefined)
    mounts.push(`${ref(tsNamed(obsModule("command"), "command"))}(${JSON.stringify(name)})`);
  if (level !== undefined)
    mounts.push(
      `${ref(tsNamed(NODE_MODULES.routeIsolation, "atIsolation"))}("${pgIsolationLevel(level)}")`,
    );
  if (effects.length > 0)
    mounts.push(`${T.mayHaveEffects}(${effects.map((e) => JSON.stringify(e)).join(", ")})`);
  if (counts) mounts.push(ref(tsNamed(NODE_MODULES.routeIsolation, "countsFirst")));
  if (waits) mounts.push(ref(tsNamed(NODE_MODULES.routeIsolation, "callsOutside")));
  if (mounts.length === 0) return [];
  return [`${indent}middleware: [${mounts.join(", ")}] as const,`];
}

/** The level as postgres, drizzle and MikroORM's enum values spell it. */
export function pgIsolationLevel(level: IsolationLevel): string {
  switch (level) {
    case "readUncommitted":
      return "read uncommitted";
    case "readCommitted":
      return "read committed";
    case "repeatableRead":
      return "repeatable read";
    case "serializable":
      return "serializable";
  }
}
