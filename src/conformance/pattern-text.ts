// A text that matches a pattern, for a field a rule holds to one.  A closed
// reader of the regular expressions a model writes: literals, classes, groups,
// alternatives and quantifiers, with `^` and `$`.  Anything else (a look-around,
// a back-reference) has no text here, and the rule is reported as not probed.
//
// The shape of the text depends on the pattern and `repeat` alone: two texts of
// one pattern differ in their characters and have one length.

type Node =
  | { readonly kind: "chars"; readonly pool: string }
  | { readonly kind: "seq"; readonly items: readonly Node[] }
  | { readonly kind: "many"; readonly of: Node; readonly min: number; readonly max: number };

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
/** The characters a text is made of, those that are safest in an address or an
 *  answer first. */
const GROUPS = [
  `${LOWER}${DIGITS}`,
  `${UPPER}${DIGITS}`,
  "-_.~!*'(),;:@&=+$/?#[]%<>{}|\\^`\"",
  " ",
];
const ALL = [...new Set(GROUPS.join(""))].join("");
const WORD = `${LOWER}${UPPER}${DIGITS}_`;
const without = (chars: string) => [...ALL].filter((c) => !chars.includes(c)).join("");
const ESCAPED: Readonly<Record<string, string>> = {
  d: DIGITS,
  D: without(DIGITS),
  w: WORD,
  W: without(WORD),
  s: " ",
  S: without(" "),
};

const isLetter = (c: string) => LOWER.includes(c) || UPPER.includes(c);

class Unread extends Error {}

function read(pattern: string): Node {
  let at = 0;
  const more = () => at < pattern.length;
  const escaped = (): string => {
    const c = pattern[at++];
    if (c === undefined) throw new Unread();
    if (ESCAPED[c] !== undefined) return ESCAPED[c];
    // A letter or a digit is an escape with a meaning of its own.
    if (/[A-Za-z0-9]/.test(c)) throw new Unread();
    return c;
  };
  const charClass = (): string => {
    const not = pattern[at] === "^";
    if (not) at++;
    let chars = "";
    while (pattern[at] !== "]") {
      if (!more()) throw new Unread();
      const from = pattern[at++]!;
      if (from === "\\") {
        chars += escaped();
      } else if (pattern[at] === "-" && at + 1 < pattern.length && pattern[at + 1] !== "]") {
        const to = pattern[at + 1]!;
        if (to === "\\") throw new Unread();
        at += 2;
        chars += [...ALL].filter((c) => c >= from && c <= to).join("");
      } else chars += from;
    }
    at++;
    return not ? without(chars) : chars;
  };
  const atom = (): Node | undefined => {
    const c = pattern[at++]!;
    if (c === "^" || c === "$") return undefined;
    if (c === "(") {
      if (pattern[at] === "?") {
        if (pattern[at + 1] !== ":") throw new Unread();
        at += 2;
      }
      const inner = alternatives();
      if (pattern[at++] !== ")") throw new Unread();
      return inner;
    }
    if (c === "[") return { kind: "chars", pool: charClass() };
    if (c === "\\") return { kind: "chars", pool: escaped() };
    if (c === ".") return { kind: "chars", pool: ALL };
    if ("*+?{".includes(c)) throw new Unread();
    return { kind: "chars", pool: c };
  };
  const quantified = (of: Node): Node => {
    const bounds = /^(?:([*+?])|\{(\d+)(,(\d*))?\})\??/.exec(pattern.slice(at));
    if (!bounds) return of;
    at += bounds[0].length;
    const [, sign, low, open, high] = bounds;
    if (sign) return { kind: "many", of, min: sign === "+" ? 1 : 0, max: sign === "?" ? 1 : 1 / 0 };
    const min = Number(low);
    return { kind: "many", of, min, max: open === undefined ? min : high ? Number(high) : 1 / 0 };
  };
  /** The first alternative gives the text; the others are only read past. */
  function alternatives(): Node {
    const all: Node[] = [];
    do {
      const items: Node[] = [];
      while (more() && pattern[at] !== "|" && pattern[at] !== ")") {
        const next = atom();
        if (next) items.push(quantified(next));
      }
      all.push({ kind: "seq", items });
    } while (pattern[at] === "|" && at++ >= 0);
    return all[0]!;
  }
  const whole = alternatives();
  if (more()) throw new Unread();
  return whole;
}

/** A text of `pattern`, each quantifier repeated `repeat` times where it may
 *  be, its characters picked by `pick` (a number below its argument).
 *  `undefined` for a pattern outside the reader. */
export function patternText(
  pattern: string,
  repeat: number,
  pick: (below: number) => number,
): string | undefined {
  const write = (n: Node): string => {
    if (n.kind === "seq") return n.items.map(write).join("");
    if (n.kind === "many") {
      const times = Math.min(Math.max(n.min, repeat), n.max);
      return Array.from({ length: times }, () => write(n.of)).join("");
    }
    // Letters where the class admits any: digits alone leave few texts.
    const [group] = GROUPS.map((g) => [...g].filter((c) => n.pool.includes(c)))
      .filter((g) => g.length > 0)
      .sort((a, b) => Number(b.some(isLetter)) - Number(a.some(isLetter)));
    // A character outside the groups is a literal of the pattern's own.
    if (!group) return n.pool[0] ?? unread();
    return group[pick(group.length)]!;
  };
  try {
    const text = write(read(pattern));
    return new RegExp(pattern).test(text) ? text : undefined;
  } catch (err) {
    if (err instanceof Unread || err instanceof SyntaxError) return undefined;
    throw err;
  }
}

function unread(): never {
  throw new Unread();
}
