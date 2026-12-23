// A scope a generated name is claimed from.  It already holds the names the
// author chose, so a generated name that meets one moves aside; the author's
// name never does (D-RESERVED-GENERATED-NAMES).

import type { EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { enumPool, valueObjectPool } from "../../ir/util/reachable-types.js";
import { tsClashAlias } from "./plan.js";

export class NameScope {
  private readonly held: ReadonlySet<string>;

  /** `held`: the names already taken. */
  constructor(held: Iterable<string>) {
    this.held = new Set(held);
  }

  /** The spelling of the generated `name`: itself, or the first free name
   *  behind an underscore.  It depends only on what the scope holds, so every
   *  file of a project spells one name alike. */
  spell(name: string): string {
    return this.held.has(name) ? tsClashAlias(name, this.held) : name;
  }
}

/** The names of every type `contexts` put into a generated project. */
export function modelTypeNames(contexts: readonly EnrichedBoundedContextIR[]): Set<string> {
  return new Set(
    contexts.flatMap((c) => [
      ...c.aggregates.flatMap((a) => [a.name, ...a.parts.map((p) => p.name)]),
      ...valueObjectPool(c).map((v) => v.name),
      ...enumPool(c).map((e) => e.name),
      ...c.events.map((e) => e.name),
      ...c.payloads.map((p) => p.name),
    ]),
  );
}
