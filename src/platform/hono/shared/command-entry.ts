// The command an entry runs its writes in (`entryCommand`,
// `src/ir/plan/entry-surface.ts`), on node.  A route names it with the
// `command(name)` middleware in its `createRoute`; the event dispatcher runs
// each reactor and event-started workflow in `runCommand(name, …)`
// (`platform/obs/command.ts`).  Both appear only
// in a context whose observers read `command` (`contextReadsCommand`): with no
// reader, a command would carry nothing anyone reads.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { NODE_MODULES, obsModule } from "../../../generator/typescript/layout.js";
import { T } from "../../../generator/typescript/ts-symbols.js";
import { type Entry, entryCommand } from "../../../ir/plan/entry-surface.js";
import { contextReadsCommand } from "../../../ir/plan/observers.js";
import { type EffectBody, outsideEffects } from "../../../ir/plan/outside-effects.js";
import type { BoundedContextIR, IsolationLevel } from "../../../ir/types/loom-ir.js";

type EntryKey = Pick<Entry, "kind" | "owner" | "trigger">;

const HTTP: Entry["trigger"] = { via: "http", method: "post", path: "" };

/** The command name `entry` runs in within `ctx`, or undefined when it runs in
 *  none. */
export function commandNameIn(
  ctx: BoundedContextIR,
  entry: Omit<EntryKey, "trigger"> & { trigger?: Entry["trigger"] },
): string | undefined {
  if (!contextReadsCommand(ctx)) return undefined;
  return entryCommand({ trigger: HTTP, ...entry })?.name;
}

/** The `middleware:` line of a write route's `createRoute`, at `indent`, or
 *  nothing when the route runs in no command. */
export function commandMiddlewareLines(
  ctx: BoundedContextIR,
  entry: Omit<EntryKey, "trigger">,
  indent: string,
  /** The level the entry's transaction runs at, when it names one: the route
   *  declares it, so a transaction opened around the request runs at it too. */
  level?: IsolationLevel,
  /** The body the route runs: what it may do outside the database is named, for the
   *  answer to a refused commit. */
  body?: EffectBody,
): string[] {
  const name = commandNameIn(ctx, entry);
  const mounts: string[] = [];
  if (name !== undefined)
    mounts.push(`${ref(tsNamed(obsModule("command"), "command"))}(${JSON.stringify(name)})`);
  if (level !== undefined)
    mounts.push(
      `${ref(tsNamed(NODE_MODULES.requestTransaction, "atIsolation"))}("${pgIsolationLevel(level)}")`,
    );
  const effects = body ? outsideEffects(body, [ctx]) : [];
  if (effects.length > 0)
    mounts.push(`${T.mayHaveEffects}(${effects.map((e) => JSON.stringify(e)).join(", ")})`);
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
