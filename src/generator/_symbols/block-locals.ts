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

/** A reserved name: `__<word>`, with an optional `__<n>` that keeps two apart.
 *  One dot before it makes it a member; two or three are a spread or a range. */
const RESERVED = /(?<!\w)(?<!(?<!\.)\.)_{2,}([A-Za-z]\w*?)(?<!_)(?:__\d+)?(?!\w)/g;

type BlockTarget = Extract<IdentTarget, "fsharp" | "dart">;

/** F# quoted text and comments, whose words are not names.  A `'T` opens no
 *  text, so only a one-character literal counts. */
const FS_TEXT = /@"(?:[^"]|"")*"|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])'|\/\/.*$/gm;

/** Dart without its comments and quoted text; what a string interpolates
 *  (`$name`, `${…}`) is code and stays. */
function dartCode(src: string): string {
  let out = "";
  // The strings open around the current position: their quote, whether raw,
  // and the depth of braces inside the innermost `${…}`.
  const open: { quote: string; raw: boolean; braces: number }[] = [];
  let i = 0;
  while (i < src.length) {
    const top = open.at(-1);
    if (top && top.braces === 0) {
      if (src.startsWith(top.quote, i)) {
        open.pop();
        i += top.quote.length;
        out += " ";
      } else if (!top.raw && src[i] === "\\") i += 2;
      else if (!top.raw && src.startsWith("${", i)) {
        top.braces = 1;
        i += 2;
        out += " ";
      } else if (!top.raw && src[i] === "$") {
        const name = /^\w*/.exec(src.slice(i + 1, i + 81))![0];
        out += ` ${name} `;
        i += 1 + name.length;
      } else i++;
      continue;
    }
    const c = src[i]!;
    if (src.startsWith("//", i)) {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end;
    } else if (c === "'" || c === '"') {
      const quote = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      open.push({ quote, raw: /(?<!\w)r$/.test(src.slice(Math.max(0, i - 2), i)), braces: 0 });
      i += quote.length;
      out += " ";
    } else {
      if (top) top.braces += c === "{" ? 1 : c === "}" ? -1 : 0;
      out += c;
      i++;
    }
  }
  return out;
}

/** A name that is no member.  F# reads a dynamic member after a `?`. */
const NAME: Record<BlockTarget, RegExp> = {
  fsharp: /(?<![\w?])(?<!(?<!\.)\.)[A-Za-z_]\w*/g,
  dart: /(?<!\w)(?<!(?<!\.)\.)[A-Za-z_]\w*/g,
};

/** Every name `src` reads or binds, except a member after a dot. */
export function namesUsed(src: string, target: BlockTarget): Set<string> {
  const code = target === "dart" ? dartCode(src) : src.replace(FS_TEXT, '""');
  return new Set(code.match(NAME[target]) ?? []);
}

/** Whether an F# line binds `name` where it first names it. */
function binds(line: string, name: string): boolean {
  const at = line.search(new RegExp(`(?<!\\w)${name}(?!\\w)`));
  const before = line.slice(0, at);
  if (/(?:\blet |\bfor |\bfun (?:(?!->).)*)\(?$/.test(before)) return true;
  return /(?:\b(?:Some|Ok|Error) \(?|\| \(?)$/.test(before) && line.slice(at).includes("->");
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
