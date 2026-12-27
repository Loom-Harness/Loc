// `on.workflow_run.workflows` takes glob patterns, not names: an unescaped `+` in
// "Tests + coverage" means "one or more spaces", so the entry never matches the
// workflow it was copied from, and no run ever wakes the listener.  GitHub's docs
// ask for a `\` before each special character.

const SPECIAL = "*+?![]";

/** The one workflow name an entry matches.  Throws on an unescaped special
 *  character: such an entry matches other names, or none. */
export function nameOfPattern(pattern: string): string {
  let name = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") name += pattern[++i] ?? "";
    else if (SPECIAL.includes(c)) {
      throw new Error(`workflow_run entry "${pattern}": write "\\${c}" for a literal "${c}"`);
    } else name += c;
  }
  return name;
}
