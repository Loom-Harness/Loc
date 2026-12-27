// A text that keeps a rule and is still the run's own.  A probe marks its rows
// with `{{run}}`, which has a length only the runner knows and matches no
// pattern, so a field a rule holds to a length or a pattern is sent another
// placeholder: `{{text:<length>:<salt>}}` or `{{like:<repeat>:<pattern>:<salt>}}`.
// The generator knows what each is worth to a rule, and the runner fills it in
// from the run and the salt.

import { patternText } from "./pattern-text.js";

const RUN_TEXT = /\{\{(?:text:(\d+)|like:(\d+):([^:}]*)):([^:}]*)\}\}/g;

/** How many equally likely texts make one that does not turn up by chance. */
const TELLING = 1e10;

/** The runs a text is measured on.  A rule may tell two of them apart, and then
 *  says nothing about the next one. */
const SAMPLES = Array.from({ length: 8 }, (_, i) => `sample${i}`);

const plain = (salt: string) => salt.replace(/[^A-Za-z0-9_-]/g, "");

/** The placeholder of a text `length` characters long. */
export function runText(length: number, salt: string): string {
  return length === 0 ? "" : `{{text:${length}:${plain(salt)}}}`;
}

/** The placeholder of a text that matches `pattern`, longer for a larger
 *  `repeat`; `undefined` for a pattern the gate finds no text for. */
export function runTextLike(pattern: string, repeat: number, salt: string): string | undefined {
  if (patternText(pattern, repeat, () => 0) === undefined) return undefined;
  return `{{like:${repeat}:${encodeURIComponent(pattern)}:${plain(salt)}}}`;
}

/** `text` with each of its placeholders told apart by `salt` instead. */
export function resalted(text: string, salt: string): string {
  return text.replace(RUN_TEXT, (all: string) => all.replace(/:[^:}]*\}\}$/, `:${plain(salt)}}}`));
}

/** Whether `text` tells the run's rows from any other in an answer. */
export function isMarker(text: string): boolean {
  if (text.includes("{{run}}")) return true;
  return [...text.matchAll(RUN_TEXT)].some(([, length, repeat, pattern]) => {
    if (length !== undefined) return 36 ** Number(length) >= TELLING;
    let ways = 1;
    patternText(decodeURIComponent(pattern!), Number(repeat), (below) => {
      ways *= below;
      return 0;
    });
    return ways >= TELLING;
  });
}

/** What `ask` says of `text` as any run sends it; `undefined` where runs differ,
 *  or `text` holds a placeholder only the runner knows. */
export function onEveryRun<T>(text: string, ask: (sent: string) => T): T | undefined {
  const sent = [...new Set(SAMPLES.map((run) => fillRunText(text, run)))];
  if (sent.some((s) => s.includes("{{"))) return undefined;
  const said = new Set(sent.map(ask));
  return said.size === 1 ? [...said][0] : undefined;
}

/** `text` with its own placeholders filled in for run `run`, each as `spell`
 *  writes it. */
export function fillRunText(
  text: string,
  run: string,
  spell: (own: string) => string = (own) => own,
): string {
  return text.replace(
    RUN_TEXT,
    (all: string, length?: string, repeat?: string, pattern?: string, salt?: string) => {
      if (length !== undefined) {
        let out = "";
        for (let i = 0; out.length < Number(length); i++) out += `t${hash(run, salt, i, 36 ** 6)}`;
        return spell(out.slice(0, Number(length)));
      }
      let i = 0;
      const own = patternText(decodeURIComponent(pattern!), Number(repeat), (below) =>
        Number.parseInt(hash(run, salt, i++, below), 36),
      );
      return own === undefined ? all : spell(own);
    },
  );
}

/** FNV-1a of the run, the salt and a position, below `below`, in base 36; six
 *  digits for a `below` of six. */
function hash(run: string, salt: string | undefined, i: number, below: number): string {
  let h = 0x811c9dc5;
  for (const c of `${run}:${salt}:${i}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  // The low bits of FNV-1a follow the last character alone.
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0;
  h = (h ^ (h >>> 13)) >>> 0;
  return (h % below).toString(36).padStart(below === 36 ** 6 ? 6 : 1, "0");
}
