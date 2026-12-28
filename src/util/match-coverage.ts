// Which cases of a `match` its arms cover: the one rule behind the checks on a
// `match` over a union and over an enum value.

export interface MatchCoverage {
  /** Per arm: names no case, repeats an earlier arm, or is fine. */
  readonly arms: readonly ("ok" | "unknown" | "duplicate")[];
  /** The cases no arm names, in declaration order. */
  readonly missing: readonly string[];
}

/** `cases` are the subject's possible cases and `named` what each arm names,
 *  both as the same kind of key. */
export function matchCoverage(cases: readonly string[], named: readonly string[]): MatchCoverage {
  const all = new Set(cases);
  const covered = new Set<string>();
  const arms = named.map((key) => {
    if (!all.has(key)) return "unknown" as const;
    if (covered.has(key)) return "duplicate" as const;
    covered.add(key);
    return "ok" as const;
  });
  return { arms, missing: [...all].filter((c) => !covered.has(c)) };
}
