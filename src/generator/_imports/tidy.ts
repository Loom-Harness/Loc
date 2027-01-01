import { blankTsLiterals } from "../../util/ts-scan.js";

// ---------------------------------------------------------------------------
// The last touch on a finished TypeScript module: what its parts, each written by its
// own emitter, repeat or leave out where they meet.
// ---------------------------------------------------------------------------

const NAMED_IMPORT = /^(import(?: type)?) \{([^{}]*)\} from ("[^"\n]+");\n/gm;

/** One statement per module for its named imports, where the first of them stands. */
function joinImports(text: string, oneLine: boolean): string {
  const held = new Map<string, { names: string[]; statements: number }>();
  const names = (list: string): string[] =>
    list
      .split(",")
      .map((n) => n.trim())
      .filter(Boolean);
  const key = (head: string, from: string): string => `${head} ${from}`;
  for (const [, head, list, from] of text.matchAll(NAMED_IMPORT)) {
    const at = held.get(key(head!, from!)) ?? { names: [], statements: 0 };
    at.names.push(...names(list!));
    at.statements++;
    held.set(key(head!, from!), at);
  }
  const done = new Set<string>();
  return text.replace(NAMED_IMPORT, (statement, head: string, _list: string, from: string) => {
    const at = held.get(key(head, from))!;
    if (at.statements === 1) return statement;
    if (done.has(key(head, from))) return "";
    done.add(key(head, from));
    const all = [...new Set(at.names)];
    return oneLine
      ? `${head} { ${all.join(", ")} } from ${from};\n`
      : `${head} {\n${all.map((n) => `  ${n},\n`).join("")}} from ${from};\n`;
  });
}

/** A blank line between a function, class or interface and what follows it. */
function spaceDeclarations(text: string): string {
  const lines = text.split("\n");
  // A brace inside a template literal closes nothing.
  const code = blankTsLiterals(text).split("\n");
  return lines
    .flatMap((line, i) =>
      lines[i - 1] === "}" && code[i - 1] === "}" && /^[A-Za-z/]/.test(line) ? ["", line] : [line],
    )
    .join("\n");
}

export const tidyTsModule = (text: string, { oneLine = false } = {}): string =>
  spaceDeclarations(joinImports(text, oneLine));
