// The command an entry runs its writes in (`entryCommand`,
// `src/ir/plan/entry-surface.ts`), on node.  A route names it with the
// `command(name)` middleware in its `createRoute`; the event dispatcher runs
// each reactor and event-started workflow in `runCommand(name, …)`
// (`platform/obs/command.ts`).  Both appear only
// in a context whose observers read `command` (`contextReadsCommand`): with no
// reader, a command would carry nothing anyone reads.

import { ref } from "../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../generator/_imports/ts.js";
import { obsModule } from "../../../generator/typescript/layout.js";
import { type Entry, entryCommand } from "../../../ir/plan/entry-surface.js";
import { contextReadsCommand } from "../../../ir/plan/observers.js";
import type { BoundedContextIR } from "../../../ir/types/loom-ir.js";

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
): string[] {
  const name = commandNameIn(ctx, entry);
  if (name === undefined) return [];
  const command = ref(tsNamed(obsModule("command"), "command"));
  return [`${indent}middleware: [${command}(${JSON.stringify(name)})] as const,`];
}
