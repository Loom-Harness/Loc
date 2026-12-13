// A scanner view of emitted TypeScript: comments and the contents of string,
// template and regex literals blanked, so an emitter that derives a file's
// imports from "what the text references" sees only code.
//
// One pass, no cross-line pairing for `"`/`'` strings: an apostrophe in a
// comment or a quote inside a regex or template never swallows the lines after
// it, which is what a global `"…"`/`'…'`/`` `…` `` regex replace does.

const REGEX_PRECEDERS = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+"]);

/** `src` with every comment removed and every string, template and regex
 *  literal reduced to its delimiters (`""`, `''`, ``` `` ```, `//`), line
 *  structure kept. */
export function blankTsLiterals(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  // The last non-space code character, to tell a regex `/` from a division.
  let prev = "";
  while (i < n) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? n : end + 2;
      for (; i < stop; i++) if (src[i] === "\n") out += "\n";
      continue;
    }
    if (c === '"' || c === "'") {
      const close = lineLiteralEnd(src, i, c);
      if (close < 0) {
        out += c;
        i++;
      } else {
        out += c + c;
        i = close + 1;
      }
      prev = c;
      continue;
    }
    if (c === "`") {
      const close = templateEnd(src, i);
      if (close < 0) {
        out += c;
        i++;
      } else {
        for (let k = i; k <= close; k++) if (src[k] === "\n") out += "\n";
        out += "``";
        i = close + 1;
      }
      prev = c;
      continue;
    }
    if (c === "/" && (prev === "" || REGEX_PRECEDERS.has(prev))) {
      const close = regexEnd(src, i);
      if (close >= 0) {
        out += "//";
        i = close + 1;
        prev = "/";
        continue;
      }
    }
    out += c;
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

/** The index of the quote closing the `"`/`'` literal opened at `start`, on
 *  the same line; -1 when the line ends first (an unbalanced quote). */
function lineLiteralEnd(src: string, start: number, quote: string): number {
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") i++;
    else if (c === quote) return i;
    else if (c === "\n") return -1;
  }
  return -1;
}

/** The index of the backtick closing the template opened at `start`, past any
 *  `${ … }` substitution (which may itself hold templates); -1 if unclosed. */
function templateEnd(src: string, start: number): number {
  let i = start + 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") i += 2;
    else if (c === "`") return i;
    else if (c === "$" && src[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        const d = src[i];
        if (d === "`") {
          const inner = templateEnd(src, i);
          if (inner < 0) return -1;
          i = inner + 1;
          continue;
        }
        if (d === "{") depth++;
        else if (d === "}") depth--;
        i++;
      }
    } else i++;
  }
  return -1;
}

/** The index of the `/` closing the regex literal opened at `start`, on the
 *  same line; -1 when it is not one. */
function regexEnd(src: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < src.length; i++) {
    const c = src[i];
    if (c === "\n") return -1;
    if (c === "\\") i++;
    else if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) return i;
  }
  return -1;
}
