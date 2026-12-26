// A text of a fixed length that is still the run's own.  A probe marks its rows
// with `{{run}}`, whose length only the runner knows, so a field a rule bounds
// by length is sent `{{text:<length>:<salt>}}` instead: the generator knows how
// long it is, and the runner fills it in from the run and the salt.

const RUN_TEXT = /\{\{text:(\d+):([^}]*)\}\}/g;

/** The shortest text that does not turn up in an answer by chance. */
const TELLING_LENGTH = 8;

/** The placeholder of a text `length` characters long. */
export function runText(length: number, salt: string): string {
  return length === 0 ? "" : `{{text:${length}:${salt.replace(/[^A-Za-z0-9_-]/g, "")}}}`;
}

/** Whether `text` tells the run's rows from any other in an answer. */
export function isMarker(text: string): boolean {
  if (text.includes("{{run}}")) return true;
  return [...text.matchAll(RUN_TEXT)].some((m) => Number(m[1]) >= TELLING_LENGTH);
}

/** The length `text` is sent with, in characters; `undefined` where it holds a
 *  placeholder whose length only the runner knows. */
export function sentLength(text: string): number | undefined {
  const sent = text.replace(RUN_TEXT, (_, n: string) => "x".repeat(Number(n)));
  return sent.includes("{{") ? undefined : [...sent].length;
}

/** `text` with its fixed-length texts filled in for run `run`. */
export function fillRunText(text: string, run: string): string {
  return text.replace(RUN_TEXT, (_, n: string, salt: string) => {
    let out = "";
    for (let i = 0; out.length < Number(n); i++) out += hash(`${run}:${salt}:${i}`);
    return out.slice(0, Number(n));
  });
}

/** FNV-1a, as seven base-36 digits that open with a letter. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return `t${h.toString(36).padStart(7, "0").slice(-6)}`;
}
