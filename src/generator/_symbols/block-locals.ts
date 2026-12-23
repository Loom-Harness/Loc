// ---------------------------------------------------------------------------
// Spelling the locals an emitter invents — F# and Dart.
//
// The same contract as `ts-locals.ts`: an emitter writes a name it needs
// beside the model's own under a reserved prefix (`__customers__0`), and this
// pass gives it the word a person would have written, numbered (`customers2`)
// only where the code around it already uses that word.
//
// Neither language is parsed.  The stretch a name is settled over is chosen so
// that it always holds the name's whole scope:
//
//   - in F#, the one line, when every line of the declaration that uses the name also
//     binds it (`(fun __value -> …)`, one `update` arm per line);
//   - else the declaration it sits in: the text from one blank line followed
//     by a top-level or member line to the next;
//   - the whole file for a name declared outside any body.
// ---------------------------------------------------------------------------

import { escapeTargetIdent, type IdentTarget } from "../../util/target-identifiers.js";

/** A reserved name: `__<word>`, with an optional `__<n>` that keeps two apart. */
const RESERVED = /(?<![\w.])_{2,}([A-Za-z]\w*?)(?<!_)(?:__\d+)?(?!\w)/g;

type BlockTarget = Extract<IdentTarget, "fsharp" | "dart">;

/** Quoted text and comments, whose words are not names.  An F# `'T` opens no
 *  text, so only a one-character literal counts there. */
const TEXT: Record<BlockTarget, RegExp> = {
  fsharp: /@"(?:[^"]|"")*"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'|\/\/.*$/gm,
  dart: /"(?:\\.|[^"\\\n$])*"|'(?:\\.|[^'\\\n$])*'|\/\/.*$/gm,
};

/** Every name `src` reads or binds, except a member after a dot.  A line of
 *  Dart that interpolates is read whole: what `${…}` holds is code. */
function namesUsed(src: string, target: BlockTarget): Set<string> {
  const code = src
    .split("\n")
    .map((l) => (target === "dart" && l.includes("$") ? l : l.replace(TEXT[target], '""')))
    .join("\n");
  return new Set(code.match(/(?<![\w.])[A-Za-z_]\w*/g) ?? []);
}

/** Whether an F# line binds `name` where it first names it. */
function binds(line: string, name: string): boolean {
  const at = line.search(new RegExp(`(?<!\\w)${name}(?!\\w)`));
  const before = line.slice(0, at);
  if (/(?:\blet |\bfor |\bfun (?:(?!->).)*)\(?$/.test(before)) return true;
  return /(?:\bSome \(?|\| \(?)$/.test(before) && line.slice(at).includes("->");
}

function pick(word: string, taken: ReadonlySet<string>, target: BlockTarget): string {
  const free = (w: string): boolean => !taken.has(w) && escapeTargetIdent(target, w) === w;
  let n = 2;
  let name = word;
  while (!free(name)) name = `${word}${n++}`;
  return name;
}

/** Settle the reserved names of `text`, one word per name over all of it. */
function settle(text: string, names: readonly string[], target: BlockTarget): string {
  if (names.length === 0) return text;
  const taken = namesUsed(text, target);
  const words = new Map<string, string>();
  for (const name of names) {
    const word = pick(name.replace(/^_+/, "").replace(/__\d+$/, ""), taken, target);
    taken.add(word);
    words.set(name, word);
  }
  return text.replace(RESERVED, (name) => words.get(name) ?? name);
}

const reservedIn = (text: string): string[] => [...new Set(text.match(RESERVED) ?? [])];

/** Give every reserved name of an F# or Dart file its word. */
export function spellBlockLocals(src: string, target: BlockTarget): string {
  if (reservedIn(src).length === 0) return src;
  const topLevel = reservedIn(src).filter((n) =>
    new RegExp(`^(?:let (?:private )?|final |const )${n}\\b`, "m").test(src),
  );
  const out = settle(src, topLevel, target);
  return out
    .split(/(?<=\n)(?=\n {0,2}\S)/)
    .map((block) => {
      const lines = block.split("\n");
      const perLine = reservedIn(block).filter(
        (n) => target === "fsharp" && lines.every((l) => !reservedIn(l).includes(n) || binds(l, n)),
      );
      const settled = lines.map((l) =>
        settle(
          l,
          reservedIn(l).filter((n) => perLine.includes(n)),
          target,
        ),
      );
      const text = settled.join("\n");
      return settle(text, reservedIn(text), target);
    })
    .join("");
}
