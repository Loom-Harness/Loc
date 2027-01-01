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
  return withoutComments(src, "blank");
}

/** `src` as `blankTsLiterals` answers it, with the code inside each `${…}` of a template
 *  left in its place. */
export function dropTsTexts(src: string): string {
  return withoutComments(src, "code");
}

/** The code inside the `${…}` of a template's `text`. */
function substitutions(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "$" && text[i + 1] === "{") {
      const from = i + 2;
      let depth = 1;
      for (i = from; i < text.length && depth > 0; i++) {
        if (text[i] === "`") i = Math.max(i, templateEnd(text, i));
        else if (text[i] === "{") depth++;
        else if (text[i] === "}") depth--;
      }
      i--;
      out += ` ${dropTsTexts(text.slice(from, i))} `;
    }
  }
  return out;
}

/** `src` with every comment removed and its literals as they stand. */
export function dropTsComments(src: string): string {
  return withoutComments(src, "keep");
}

/** A literal stays as it is, is emptied, or is emptied down to the code in it. */
type Literals = "keep" | "blank" | "code";

function withoutComments(src: string, literals: Literals): string {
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
        out += literals === "keep" ? src.slice(i, close + 1) : c + c;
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
        if (literals === "keep") out += src.slice(i, close + 1);
        else if (literals === "code") out += `\`${substitutions(src.slice(i + 1, close))}\``;
        else {
          for (let k = i; k <= close; k++) if (src[k] === "\n") out += "\n";
          out += "``";
        }
        i = close + 1;
      }
      prev = c;
      continue;
    }
    // After `=>` too; a lone `>` ends a tag or compares.
    // `out` is read only at a `/`: testing it per character is quadratic in the file.
    const opens =
      c === "/" &&
      (prev === "" || REGEX_PRECEDERS.has(prev) || (prev === ">" && /=>\s*$/.test(out)));
    if (opens) {
      const close = regexEnd(src, i);
      if (close >= 0) {
        out += literals === "keep" ? src.slice(i, close + 1) : "//";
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

const IDENT = /^[A-Za-z_$][\w$]*$/;

/** The statement a top-level `const` line opens: from it to the line before
 *  the next one that starts at column 0 with anything but a closing bracket. */
function constStatementEnd(lines: readonly string[], start: number): number {
  let end = start + 1;
  while (end < lines.length) {
    const l = lines[end]!;
    if (l !== "" && !/^[\s})\]]/.test(l)) break;
    end++;
  }
  while (end > start + 1 && lines[end - 1] === "") end--;
  return end;
}

/** `src` without the module-level declarations nothing in the file reads: a
 *  non-exported top-level `const`, and each name of a single-line named import.
 *  Removing one can orphan another, so it repeats until nothing changes.  A
 *  name counts as read by any identifier occurrence outside its own declaration
 *  in the literal-blanked text, so a name only ever spelled in a string is
 *  dropped and one spelled anywhere in code is kept. */
export function dropUnusedModuleDecls(src: string): string {
  let lines = src.split("\n");
  for (;;) {
    const blanked = blankTsLiterals(lines.join("\n")).split("\n");
    const reads = (name: string, from: number, to: number): boolean => {
      const re = new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`);
      return blanked.some((l, i) => (i < from || i >= to) && re.test(l));
    };
    let changed = false;
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const decl = /^const ([A-Za-z_$][\w$]*)\b/.exec(line);
      if (decl) {
        const end = constStatementEnd(lines, i);
        if (!reads(decl[1]!, i, end)) {
          changed = true;
          i = end - 1;
          // The blank line that trailed the statement goes with it.
          if (lines[i + 1] === "" && out[out.length - 1] === "") i++;
          continue;
        }
        out.push(...lines.slice(i, end));
        i = end - 1;
        continue;
      }
      const imp = /^import (type )?\{ ([^{}\n]+) \} from ("[^"\n]+");$/.exec(line);
      if (imp) {
        const specs = imp[2]!.split(",").map((s) => s.trim());
        const kept = specs.filter((s) => {
          const local = (/ as ([\w$]+)$/.exec(s)?.[1] ?? s.replace(/^type /, "")).trim();
          return !IDENT.test(local) || reads(local, i, i + 1);
        });
        if (kept.length !== specs.length) {
          changed = true;
          if (kept.length > 0)
            out.push(`import ${imp[1] ?? ""}{ ${kept.join(", ")} } from ${imp[3]};`);
          continue;
        }
      }
      out.push(line);
    }
    lines = out;
    if (!changed) return lines.join("\n");
  }
}
