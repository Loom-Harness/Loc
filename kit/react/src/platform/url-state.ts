import type { SetStateAction } from "react";

/** One state of a page whose value the address holds. */
export interface UrlField<T> {
  /** The value the page starts with, and has for an address that names none or a wrong one. */
  readonly start: T;
  /** The value of the texts under the field's name, `undefined` for a wrong one. */
  readonly read: (texts: readonly string[]) => T | undefined;
  /** The texts that stand for a value; none for the one the page starts with. */
  readonly write: (value: T) => readonly string[];
}

type Read<T> = (text: string) => T | undefined;
type Spell<T> = (value: T) => string;

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((text, i) => text === b[i]);

/** The start value leaves no trace in the address. */
function field<T>(
  start: T,
  read: UrlField<T>["read"],
  texts: (value: T) => readonly string[],
): UrlField<T> {
  return { start, read, write: (value) => (same(texts(value), texts(start)) ? [] : texts(value)) };
}

const absent = (value: unknown): value is null | undefined =>
  value === null || value === undefined;

/** The texts of no value, beside what the page starts with. */
const noneBeside = (start: unknown): readonly string[] => (absent(start) ? [] : [""]);

/** A value that is always there. */
export const urlValue = <T>(read: Read<T>, start: T, spell: Spell<T> = String): UrlField<T> =>
  field(
    start,
    (texts) => (texts.length === 1 ? read(texts[0] ?? "") : undefined),
    (value) => [spell(value)],
  );

/** A value that may be absent.  Where the page starts with none, the address says nothing
 *  of it and an empty text is a value like any other; else an empty text stands for none. */
export const urlOptional = <T>(
  read: Read<T>,
  start: T | null | undefined,
  spell: Spell<T> = String,
): UrlField<T | null | undefined> =>
  field<T | null | undefined>(
    start,
    (texts) => {
      if (texts.length !== 1) return undefined;
      return texts[0] === "" && !absent(start) ? null : read(texts[0] ?? "");
    },
    (value) => (absent(value) ? noneBeside(start) : [spell(value)]),
  );

const listField = <T, L extends readonly T[] | null | undefined>(
  read: Read<T>,
  start: L,
  spell: Spell<T>,
): UrlField<L | T[]> =>
  field<L | T[]>(
    start,
    (texts) => {
      if (texts.length === 1 && texts[0] === "") return [];
      const values = texts.map(read);
      return values.some((value) => value === undefined) ? undefined : (values as T[]);
    },
    (values) =>
      absent(values) ? noneBeside(start) : values.length > 0 ? values.map(spell) : [""],
  );

/** Several values, each under the field's name; an empty text stands for none. */
export const urlList = <T>(read: Read<T>, start: T[], spell: Spell<T> = String): UrlField<T[]> =>
  listField<T, T[]>(read, start, spell);

/** Several values, or nothing said about them. */
export const urlOptionalList = <T>(
  read: Read<T>,
  start: T[] | null | undefined,
  spell: Spell<T> = String,
): UrlField<T[] | null | undefined> =>
  listField<T, T[] | null | undefined>(read, start, spell);

/** Any text. */
export const anyText: Read<string> = (text) => text;

/** The id of a record, as the server writes one. */
export const guidText: Read<string> = (text) =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text) ? text : undefined;

/** A count from one, as the number of a page is, up to what the server takes. */
export const countUpTo =
  (most: number): Read<number> =>
  (text) =>
    /^[1-9]\d*$/.test(text) && Number(text) <= most ? Number(text) : undefined;

/** How a page changes a state the address holds. */
export interface UrlSetter<T> {
  (next: SetStateAction<T>): void;
  /** A change made by typing: the address follows once the typing pauses, or the
   *  input is left, so a word is one step of the history and not one per letter. */
  readonly typed: (next: SetStateAction<T>) => void;
}

type Cell<T> = readonly [value: T, set: UrlSetter<T>, now: { readonly current: T }];
// biome-ignore lint/suspicious/noExplicitAny: any field's type is admitted
export type Fields = Record<string, UrlField<any>>;
type Values<F extends Fields> = { [K in keyof F]: F[K]["start"] };
export type Cells<F extends Fields> = { readonly [K in keyof F]: Cell<F[K]["start"]> };

/** How long typing has to pause before the address follows it. */
const TYPING_PAUSE_MS = 300;

function valuesAt<F extends Fields>(fields: F, search: string): Values<F> {
  const params = new URLSearchParams(search);
  return Object.fromEntries(
    Object.entries(fields).map(([name, f]) => {
      // `null` is a value: the one a user left the field at.
      const named = params.has(name) ? f.read(params.getAll(name)) : undefined;
      return [name, named === undefined ? f.start : named];
    }),
  ) as Values<F>;
}

/** The query string that holds `values`; what is not a field of the page stays. */
function searchOf<F extends Fields>(fields: F, values: Values<F>): string {
  const params = new URLSearchParams(window.location.search);
  for (const [name, f] of Object.entries(fields)) {
    params.delete(name);
    for (const text of f.write(values[name])) params.append(name, text);
  }
  const search = params.toString();
  return search && `?${search}`;
}

/** An entry of the history, as the router shows it. */
export interface Entry {
  readonly key: string;
  readonly pathname: string;
  readonly search: string;
  readonly state: unknown;
}

type Navigate = (
  to: { pathname: string; search: string; hash: string },
  options: { replace: boolean; state: unknown; preventScrollReset: boolean },
) => unknown;

/** The pages of this visit so far: each marks the entries it writes. */
let pages = 0;

/** The states of one open page, and the address that follows them. */
export class AddressedStates<F extends Fields> {
  now: Values<F>;
  show: (values: Values<F>) => void = () => {};
  navigate: Navigate = () => {};
  /** The page is on screen: a late change does not pull the user back to it. */
  open = true;
  private readonly mark = ++pages;
  /** A change is being made: the states it sets share one entry. */
  private changing = false;
  private typing: ReturnType<typeof setTimeout> | undefined;

  private readonly fields: F;
  private at: Entry;

  constructor(fields: F, at: Entry) {
    this.fields = fields;
    this.at = at;
    this.now = valuesAt(fields, at.search);
  }

  set(name: keyof F, next: unknown, typed: boolean): void {
    const value = typeof next === "function" ? next(this.now[name]) : next;
    this.now = { ...this.now, [name]: value };
    this.show(this.now);
    this.stopTyping();
    if (typed) this.typing = setTimeout(() => this.write(), TYPING_PAUSE_MS);
    else this.write();
  }

  /** The input was left: its text is a step of the history now. */
  endTyping(): void {
    if (this.stopTyping()) this.write();
  }

  stopTyping(): boolean {
    const typing = this.typing !== undefined;
    clearTimeout(this.typing);
    this.typing = undefined;
    return typing;
  }

  /** The router shows `at`: the states are the ones it names, unless this page
   *  wrote it, and may have moved on since. */
  arrive(at: Entry, by: "POP" | "PUSH" | "REPLACE"): void {
    if (at.key === this.at.key) return;
    this.at = at;
    const from = (at.state as { urlState?: unknown } | null)?.urlState;
    if (by !== "POP" && from === this.mark) return;
    this.stopTyping();
    this.now = valuesAt(this.fields, at.search);
    this.show(this.now);
  }

  private write(): void {
    this.stopTyping();
    if (!this.open) return;
    const search = searchOf(this.fields, this.now);
    if (`${new URLSearchParams(search)}` === `${new URLSearchParams(window.location.search)}`) return;
    void this.navigate(
      { pathname: this.at.pathname, search, hash: window.location.hash },
      { replace: this.changing, state: { urlState: this.mark }, preventScrollReset: true },
    );
    this.changing = true;
    queueMicrotask(() => {
      this.changing = false;
    });
  }
}
