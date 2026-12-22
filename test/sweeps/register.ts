// How `known-failures.ts` is read: which cells a group names, and whether a
// sweep's outcomes agree with it.

import type { Outcome } from "./harness.js";

export interface KnownFailure {
  /** The issue that owns the fix. */
  readonly issue: string;
  readonly what: string;
  /** What each of the cells reports, the errors that follow from the defect
   *  included: an error no group of a cell matches fails the gate, so a known
   *  failure hides no other. */
  readonly error: RegExp;
  /** `*` stands for one part of an id; `{a,b}` for either. */
  readonly cells: readonly string[];
}

/** `sweep/{a,b}.{c,d}` → the ids it spells, `*` left in place. */
export function expand(pattern: string): string[] {
  const m = /^(.*?)\{([^}]*)\}(.*)$/.exec(pattern);
  if (!m) return [pattern];
  return m[2]!.split(",").flatMap((alt) => expand(`${m[1]}${alt}${m[3]}`));
}

const covers = (pattern: string, id: string): boolean =>
  expand(pattern).some((p) =>
    new RegExp(`^${p.replace(/[.$]/g, "\\$&").replaceAll("*", "[^./]+")}$`).test(id),
  );

export const groupsOf = (register: readonly KnownFailure[], id: string): KnownFailure[] =>
  register.filter((k) => k.cells.some((c) => covers(c, id)));

/** What is wrong with `outcomes` against `register`, one line per disagreement. */
export function disagreements(
  outcomes: readonly Outcome[],
  register: readonly KnownFailure[],
): string[] {
  return outcomes.flatMap((o) => {
    const fails = o.verdict === "tsc" || o.verdict === "crash";
    const groups = groupsOf(register, o.id);
    const explained = groups.filter((g) => o.errors.some((e) => g.error.test(e)));
    if (!fails) {
      return groups.map((g) => `${o.id}: ${o.verdict} now — take it off the ${g.issue} group`);
    }
    const unexplained = o.errors.filter((e) => !groups.some((g) => g.error.test(e)));
    const known = groups.length > 0 ? ` (listed for ${groups[0]!.issue}, for another error)` : "";
    return [
      ...unexplained.map((e) => `${o.id}: validates clean, then ${o.verdict}: ${e}${known}`),
      ...groups
        .filter((g) => !explained.includes(g))
        .map((g) => `${o.id}: no longer fails the way ${g.issue} says — take it off that group`),
    ];
  });
}
