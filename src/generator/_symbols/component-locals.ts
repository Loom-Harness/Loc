// ---------------------------------------------------------------------------
// Spelling the locals an emitter invents — a component file.
//
// A Vue or Svelte component and an Angular component with an inline template
// read one name from two languages: the script binds `__orders__0`, and the
// markup reads it in an attribute, an interpolation or a block.  `spellLocals`
// follows TypeScript scopes only, so a component is settled as a whole: each
// reserved name (`_symbols/ts-locals.ts`) becomes one word for the whole file,
// numbered where any code of the file, script or markup, already uses it.
// ---------------------------------------------------------------------------

import { escapeTsIdent } from "../../util/naming.js";
import { namesRead, RESERVED_LOCAL, spellLocals, wordFor } from "./ts-locals.js";

/** Attributes whose value is code: Vue's `:x` / `@x` / `#x` / `v-x`, and
 *  Angular's `[x]` / `(x)` / `*x`. */
const CODE_ATTRIBUTE = /(?:^|\s)(?:[:@#*[(]|v-)[\w.:()[\]-]*\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Angular's control flow: `@if (…)`, `@for (…)`, `@switch (…)`, `@let …;`. */
const CONTROL_FLOW = /@(?:else if|if|for|switch|case|defer)\s*\(|@let\s/g;

/** A quoted string: its words are text, not names. */
const QUOTED_TEXT = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g;

/** The end of the bracket `src[at]` opens, past quoted text. */
function closing(src: string, at: number): number {
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    const c = src[i]!;
    if (c === '"' || c === "'" || c === "`") {
      let end = i + 1;
      while (end < src.length && src[end] !== c) end += src[end] === "\\" ? 2 : 1;
      i = end;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return i;
  }
  return src.length;
}

/** The code in a component's markup. */
function markupCode(markup: string): string[] {
  const code: string[] = [];
  for (const m of markup.matchAll(CODE_ATTRIBUTE)) code.push(m[1] ?? m[2] ?? "");
  for (const m of markup.matchAll(CONTROL_FLOW)) {
    const open = m.index + m[0].length - 1;
    code.push(
      m[0].startsWith("@let")
        ? markup.slice(open, markup.indexOf(";", open))
        : markup.slice(open + 1, closing(markup, open)),
    );
  }
  // `{{ … }}`, and Svelte's `{…}`, `{#each …}` and `{@render …}`.
  for (let i = markup.indexOf("{"); i >= 0; i = markup.indexOf("{", i + 1)) {
    const end = closing(markup, i);
    code.push(markup.slice(i + 1, end).replace(/^[#:/@]\w+/, ""));
    i = end;
  }
  return code.map((piece) => piece.replace(QUOTED_TEXT, '""'));
}

const SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
const STYLE = /<style\b[^>]*>[\s\S]*?<\/style>/g;
const INLINE_TEMPLATE = /\btemplate: `((?:\\.|[^`\\])*)`/;

/** `src`, a component's file, with every reserved name in it spelled as a word
 *  that is free in the whole file. */
function spellComponent(src: string, markup: string, scripts: readonly string[]): string {
  const reserved = [
    ...new Set(
      [...src.matchAll(/(?<![\w$])_{2,}[A-Za-z]\w*/g)]
        .map((m) => m[0])
        .filter((name) => RESERVED_LOCAL.test(name)),
    ),
  ];
  if (reserved.length === 0) return src;
  const taken = new Set<string>();
  for (const code of [...scripts, ...markupCode(markup)])
    for (const name of namesRead(code)) taken.add(name);
  const words = new Map<string, string>();
  for (const name of reserved) {
    const word = wordFor(name);
    let free = word;
    for (let n = 2; taken.has(free) || escapeTsIdent(free) !== free; n++) free = `${word}${n}`;
    taken.add(free);
    words.set(name, free);
  }
  return src.replace(/(?<![\w$])_{2,}[A-Za-z]\w*/g, (name) => words.get(name) ?? name);
}

/** The file at `path` with the locals its emitters reserve spelled as words. */
export function spellFileLocals(path: string, src: string): string {
  if (/\.(vue|svelte)$/.test(path)) {
    const scripts = [...src.matchAll(SCRIPT)].map((m) => m[1]!);
    return spellComponent(src, src.replace(SCRIPT, "").replace(STYLE, ""), scripts);
  }
  if (!/\.ts$/.test(path)) return src;
  const template = INLINE_TEMPLATE.exec(src);
  if (!template) return spellLocals(src);
  return spellComponent(src, template[1]!, [src.replace(template[0], "template: ``")]);
}
