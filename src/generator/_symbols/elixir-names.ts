// ---------------------------------------------------------------------------
// Spelling the names an emitter invents — Elixir.
//
// A generated module mixes names the model wrote with names the emitters need
// beside them.  An emitter cannot see every model name in scope, so it writes
// its own under a reserved `__` prefix, which no model name can take.  That
// prefix is a note to this pass, not a name for a reader:
//
//   - a helper function (`defp __page_bounds`) takes the word a person would
//     have written (`check_page_bounds`), unless the module already defines,
//     calls or imports a function of that name.  It then keeps the reserved
//     spelling, which docs/decisions/D-NO-TOOL-NAME.md signs for a helper
//     beside a user's name;
//   - a local (`__event_0`) takes its word, numbered (`event2`) only where the
//     function already uses that word;
//   - the struct a function works on, written `record` by every emitter, takes
//     the name of what it holds (`wallet`), unless the function already uses
//     that name.
//
// The pass runs over the finished project, because a public helper is called
// from other modules.  It never adds or removes a line, so a recorded source
// map stays true.  Lexical, not a parse: the generator runs in the browser.
// ---------------------------------------------------------------------------

import { snake } from "../../util/naming.js";

/** How an identifier stands in the text. */
type Use =
  /** A variable read or bound. */
  | "var"
  /** A function: defined, called with parentheses, or captured (`&f/1`). */
  | "fun"
  /** A function of another module: `Shop.name(…)`, `&Shop.name/1`. */
  | "remote"
  /** `:name`. */
  | "atom"
  /** `name:` in a keyword list or map, `.name`, `@name`. */
  | "other"
  | "comment"
  | "string";

interface Token {
  readonly name: string;
  readonly start: number;
  readonly use: Use;
}

const CLOSE: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const WORD_AT = /[A-Za-z_]\w*[?!]?/y;

/** Every identifier of `src`, with its use. */
function scan(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  /** The reserved names in `src[from, to)`, which is not code. */
  const prose = (from: number, to: number, use: "comment" | "string"): void => {
    for (const m of src.slice(from, to).matchAll(/__[a-z]\w*[?!]?|\bLoom(?=\.)/g))
      tokens.push({ name: m[0], start: from + m.index, use });
  };

  /** Text from `i` up to and including `end`; `#{…}` in it is code. */
  const text = (end: string, interpolates: boolean): void => {
    let from = i;
    while (i < src.length && !src.startsWith(end, i)) {
      if (src[i] === "\\") i += 2;
      else if (interpolates && src.startsWith("#{", i)) {
        prose(from, i, "string");
        i += 2;
        code("}");
        from = i;
      } else i++;
    }
    prose(from, Math.min(i, src.length), "string");
    i += end.length;
  };

  /** A `~H` template from `i` to `end`: markup, with `{…}` and `<%= … %>` code. */
  const template = (end: string): void => {
    while (i < src.length && !src.startsWith(end, i)) {
      if (src.startsWith("<%!--", i)) {
        const close = src.indexOf("--%>", i);
        i = close < 0 ? src.length : close + 4;
      } else if (src.startsWith("<%", i)) {
        i += src.startsWith("<%=", i) ? 3 : 2;
        code("%>");
      } else if (src[i] === "{") {
        i++;
        code("}");
      } else i++;
    }
    i += end.length;
  };

  /** Code from `i` to the `end` that closes it. */
  const code = (end: string): void => {
    while (i < src.length) {
      const c = src[i]!;
      if (end !== "" && src.startsWith(end, i)) {
        i += end.length;
        return;
      }
      if (c === "#") {
        const eol = src.indexOf("\n", i);
        const to = eol < 0 ? src.length : eol;
        prose(i, to, "comment");
        i = to;
      } else if (c === "?" && !/\w/.test(src[i - 1] ?? "") && src[i + 1] !== undefined) {
        // A character literal: `?"`, `?\n`.
        i += src[i + 1] === "\\" ? 3 : 2;
      } else if (c === "~" && /[a-zA-Z]/.test(src[i + 1] ?? "")) {
        const sigil = src[i + 1]!;
        i += 2;
        const open = src.startsWith('"""', i) ? '"""' : src[i]!;
        i += open.length;
        if (sigil === "H") template(CLOSE[open] ?? open);
        else text(CLOSE[open] ?? open, sigil === sigil.toLowerCase());
      } else if (c === '"' || c === "'") {
        const quote = src.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
        i += quote.length;
        text(quote, true);
      } else if (c === "{") {
        i++;
        code("}");
      } else if (/[A-Za-z_]/.test(c)) {
        WORD_AT.lastIndex = i;
        let name = WORD_AT.exec(src)![0];
        // `x != y` compares, `x!` is a name.
        if (/[?!]$/.test(name) && src[i + name.length] === "=") name = name.slice(0, -1);
        tokens.push({ name, start: i, use: classify(i, name) });
        i += name.length;
      } else if (/[0-9]/.test(c)) {
        i += /^[\w.]*\w/.exec(src.slice(i, i + 80))![0].length;
      } else i++;
    }
  };

  const classify = (at: number, name: string): Use => {
    const before = src[at - 1] ?? "";
    const next = src[at + name.length] ?? "";
    const after = src[at + name.length + 1] ?? "";
    if (before === ":" && src[at - 2] !== ":") return "atom";
    if (before === "@") return "other";
    if (before === "." && src[at - 2] !== ".")
      return /[A-Z]\w*\.$/.test(src.slice(Math.max(0, at - 80), at)) ? "remote" : "other";
    if (next === ":" && after !== ":") return "other";
    const line = src.slice(Math.max(0, at - 14), at);
    if (next === "(" || /\b(?:def|defp|defmacro|defdelegate)\s+$/.test(line)) return "fun";
    if (before === "&" && next === "/") return "fun";
    if (/\|>\s*$/.test(line)) return "fun";
    return "var";
  };

  code("");
  return tokens;
}

// ---------------------------------------------------------------------------
// Functions
// ---------------------------------------------------------------------------

/** The word for a reserved function whose own stem is not one a person would
 *  choose.  A stem not listed is used as it stands: the names signed in
 *  docs/decisions/D-NO-TOOL-NAME.md drop the prefix and nothing else. */
const FUNCTION_WORDS: Readonly<Record<string, string>> = {
  at_domain_floor: "mark_domain_floor",
  body_vo_opts: "body_value_object_opts",
  cast_path_id: "validate_path_id",
  check_find_params: "check_params",
  clear_absent: "clear_absent_fields",
  decimal_num: "decimal_to_number",
  default: "put_default",
  fetch_ref: "fetch_reference",
  find_bool: "parse_bool",
  find_date: "parse_date",
  find_datetime: "parse_datetime",
  find_decimal: "parse_decimal",
  find_int: "parse_int",
  find_param_error: "invalid_param",
  int_wire: "int_to_wire",
  money_round: "round_money",
  money_wire: "money_to_wire",
  normalize_vo_keys: "normalize_value_keys",
  op_param: "cast_param",
  page_bounds: "check_page_bounds",
  patch_members: "rule_fields",
  patch_stage: "mark_patch_stage",
  put_ref_coll: "put_references",
  put_ref_ids: "put_reference_ids",
  ref_id: "reference_id",
  ref_id_list: "reference_id_list",
  ref_ids: "reference_ids",
  ref_values: "reference_values",
  resolve_refs: "resolve_references",
  shape_vo: "take_declared_keys",
  truncate_dt: "truncate_datetime",
  validate_body_vo: "validate_body_value_object",
  vo_errors: "value_object_errors",
  vo_value: "normalize_value",
  wf_leaf: "cast_leaf",
  wf_param: "cast_workflow_param",
};

/** Functions and macros a generated module may have in scope without defining
 *  or importing them by name (`import Ecto.Changeset`, `use <App>Web, …`).  A
 *  helper of one of these names would be ambiguous with it. */
const IMPORTED: ReadonlySet<string> = new Set(
  (
    "abs apply binding dbg destructure div elem exit get_in hd inspect length max min node not " +
    "pop_in put_elem put_in raise rem reraise round self send spawn struct tap then throw tl " +
    "to_charlist to_string trunc update_in use " +
    // Ecto.Changeset
    "add_error apply_action apply_changes assoc_constraint cast cast_assoc cast_embed change " +
    "check_constraint constraints delete_change exclusion_constraint fetch_change fetch_field " +
    "force_change foreign_key_constraint get_assoc get_change get_embed get_field merge " +
    "no_assoc_constraint optimistic_lock prepare_changes put_assoc put_change put_embed " +
    "traverse_errors unique_constraint unsafe_validate_unique update_change validate_acceptance " +
    "validate_change validate_confirmation validate_exclusion validate_format validate_inclusion " +
    "validate_length validate_number validate_required validate_subset validations " +
    // Ecto.Query
    "distinct dynamic except exclude first from group_by has_named_binding? having intersect join " +
    "last limit lock offset or_having or_where order_by preload recursive_ctes reverse_order " +
    "select select_merge subquery union union_all update where windows with_cte with_ties " +
    // Phoenix.Component, Phoenix.LiveView, Phoenix.Controller, Plug.Conn
    "assign assign_async assign_new attach_hook cancel_upload clear_flash consume_uploaded_entries " +
    "connected? halt json live_render live_title patch push_event push_navigate push_patch " +
    "put_flash put_resp_header put_session put_status redirect render send_resp slot start_async " +
    "stream stream_delete stream_insert text to_form transport_pid update upload_errors"
  ).split(" "),
);

const strip = (name: string): string => name.replace(/^__/, "");

/** `name`'s stem and its `?` / `!`. */
function functionWord(name: string): string {
  const [, stem, mark] = /^(\w+?)([?!]?)$/.exec(strip(name))!;
  return `${Object.hasOwn(FUNCTION_WORDS, stem!) ? FUNCTION_WORDS[stem!] : stem}${mark}`;
}

/** Ecto's reflection style (`__schema__`) is not a reserved spelling. */
const RESERVED = /^__[a-z]\w*[?!]?$/;
const isReserved = (name: string): boolean => RESERVED.test(name) && !/__[?!]?$/.test(name);

// ---------------------------------------------------------------------------
// Locals
// ---------------------------------------------------------------------------

/** The word for a reserved local.  A stem not listed is used as it stands; a
 *  trailing counter is dropped first (`__event_0` → `event`). */
function localWord(name: string): string {
  return strip(name).replace(/_\d+$/, "");
}

/** Reserved by the language: a local of this name would not parse. */
const KEYWORDS: ReadonlySet<string> = new Set(
  "after and catch do else end false fn in nil not or rescue true when".split(" "),
);

interface Unit {
  /** The function the unit defines, or undefined. */
  readonly defines: string | undefined;
  readonly from: number;
  readonly tokens: Token[];
}

/** The parts of a file a local cannot reach out of: one per function clause and
 *  test, and the text before the first. */
function unitsOf(src: string, tokens: readonly Token[]): Unit[] {
  const units: Unit[] = [{ defines: undefined, from: 0, tokens: [] }];
  tokens.forEach((t, n) => {
    const lineStart = src.lastIndexOf("\n", t.start - 1) + 1;
    const opens =
      t.use === "var" &&
      /^(?:def|defp|defmacro|defdelegate|test|setup|setup_all)$/.test(t.name) &&
      src.slice(lineStart, t.start).trim() === "";
    if (opens)
      units.push({
        defines: t.name.startsWith("def") ? tokens[n + 1]?.name : undefined,
        from: t.start,
        tokens: [],
      });
    units.at(-1)!.tokens.push(t);
  });
  return units;
}

// ---------------------------------------------------------------------------
// The struct a function works on
// ---------------------------------------------------------------------------

/** What the emitters write for the struct, and for what it was before a write. */
const RECORD = "record";

/** The snake-case name of the model type `unit` works on, or undefined when
 *  its text does not say.  `types` holds the model's own type names, so a word
 *  is never invented. */
function subjectOf(
  src: string,
  path: string,
  unit: Unit,
  end: number,
  types: ReadonlySet<string>,
): string | undefined {
  // A context's `Dispatch` and `Bus` take a command's record, not an aggregate.
  if (/\/(?:dispatch|bus)\.ex$/.test(path)) return undefined;
  const text = src.slice(unit.from, end);
  const known = (name: string | undefined): string | undefined =>
    name !== undefined && types.has(name) ? name : undefined;
  const module = (m: RegExpExecArray | null): string | undefined =>
    m ? known(snake(m[1]!)) : undefined;

  // `%App.Shop.Wallet{} = record`, `record in App.Shop.Wallet`.
  const struct =
    module(/%(?:[A-Z]\w*\.)*([A-Z]\w*)\{\} = record\b/.exec(text)) ??
    module(/\brecord in (?:[A-Z]\w*\.)*([A-Z]\w*)\b/.exec(text));
  if (struct) return struct;
  /** The longest type `name` ends in: `add_order_line` → `order_line`. */
  const tail = (name: string): string | undefined => {
    const words = name.split("_");
    return words.map((_, n) => words.slice(n).join("_")).find((w, n) => n > 0 && types.has(w));
  };
  // `{:ok, record} <- Shop.top_up_wallet(…)`.
  const calls = new Set(
    [...text.matchAll(/(?:\.|\b(?=get_))([a-z]\w*?)(?:_for_write)?!?\(/g)].flatMap(
      (m) => tail(m[1]!) ?? [],
    ),
  );
  if (calls.size === 1) return [...calls][0];
  const fn = unit.defines?.replace(/(?:_unguarded)?[?!]?$/, "") ?? "";
  // `serialize_order_line(record)` takes the part, not the file's aggregate.
  if (/^_*serialize_\w/.test(fn)) return tail(fn.replace(/^_+/, "")) ?? RECORD;
  // `def top_up_wallet!(record)`.
  const named = tail(fn);
  if (named) return named;
  // The file's own aggregate, for the functions that name no other.
  if (/^(?:serialize|index|show|create|update|delete|find_\w+|get_\w+|insert)$/.test(fn))
    return known(/(\w+)_(?:controller|repository)\.ex$/.exec(path)?.[1]);
  return undefined;
}

// ---------------------------------------------------------------------------
// The pass
// ---------------------------------------------------------------------------

/** What the pass needs to know of the project. */
export interface ElixirNames {
  /** The snake-case names of the model's aggregates, parts and value objects. */
  readonly types: ReadonlySet<string>;
  /** The namespace of the two column types (`Shop` for `Shop.Datetime`). */
  readonly columnTypes: string;
}

/** The root the emitters write the column types under, before the app that
 *  hosts them is known. */
const COLUMN_TYPE_ROOT = "Loom";

const ELIXIR_FILE = /^(?:lib|test)\/.*\.exs?$|^priv\/repo\/seeds\.exs$/;

/** The files of a generated Elixir project whose names change, respelled. */
export function spellElixirNames(
  files: Iterable<readonly [string, string]>,
  project: ElixirNames,
): Map<string, string> {
  const sources = [...files].filter(([path]) => ELIXIR_FILE.test(path));
  const scanned = sources.map(([path, src]) => ({ path, src, tokens: scan(src) }));

  // The functions each file already has under a plain name.
  const taken = scanned.map(({ src, tokens }) => {
    const names = new Set(tokens.filter((t) => t.use === "fun").map((t) => t.name));
    // `import X, only: [label_rows: 1]`.
    for (const m of src.matchAll(/^\s*import .*\bonly: \[([^\]]*)\]/gm))
      for (const n of m[1]!.matchAll(/(\w+[?!]?): \d/g)) names.add(n[1]!);
    return names;
  });

  /** Reserved name → word, for the functions other modules call.  One word per
   *  name in the whole project, so a definition and its callers agree. */
  const shared = new Map<string, string>();
  const definers = scanned.map(({ src }) => ({
    public: [...src.matchAll(/^\s*def (__\w+[?!]?)/gm)].map((m) => m[1]!).filter(isReserved),
    private: [...src.matchAll(/^\s*defp (__\w+[?!]?)/gm)].map((m) => m[1]!).filter(isReserved),
  }));
  const isFree = (word: string, file: number): boolean =>
    !IMPORTED.has(word) && !taken[file]!.has(word);
  for (const name of new Set(definers.flatMap((d) => d.public))) {
    const word = functionWord(name);
    const holders = definers.flatMap((d, n) => (d.public.includes(name) ? [n] : []));
    if (holders.every((n) => isFree(word, n))) shared.set(name, word);
  }

  const changed = new Map<string, string>();
  scanned.forEach(({ path, src, tokens }, file) => {
    const functions = new Map(shared);
    const used = new Set(definers[file]!.public.flatMap((n) => shared.get(n) ?? []));
    for (const name of new Set(definers[file]!.private)) {
      const word = functionWord(name);
      if (!isFree(word, file) || used.has(word)) continue;
      used.add(word);
      functions.set(name, word);
    }
    const edits: { at: number; length: number; text: string }[] = [];
    const edit = (t: Token, text: string): void => {
      edits.push({ at: t.start, length: t.name.length, text });
    };
    const units = unitsOf(src, tokens);
    units.forEach((unit, n) => {
      const vars = unit.tokens.filter((t) => t.use === "var");
      const words = new Set(vars.map((t) => t.name));
      const locals = new Map<string, string>();
      const subject = words.has(RECORD)
        ? subjectOf(src, path, unit, units[n + 1]?.from ?? src.length, project.types)
        : undefined;
      if (subject && !words.has(subject) && !KEYWORDS.has(subject)) {
        locals.set(RECORD, subject);
        words.add(subject);
      }
      for (const t of vars) {
        if (!isReserved(t.name) || locals.has(t.name) || functions.has(t.name)) continue;
        const stem = localWord(t.name);
        let word = stem;
        for (let k = 2; words.has(word) || KEYWORDS.has(word); k++) word = `${stem}${k}`;
        locals.set(t.name, word);
        words.add(word);
      }
      for (const t of unit.tokens) {
        if (t.name === COLUMN_TYPE_ROOT) {
          const type = /^\.(?:Datetime|ValueObject)\b/.test(src.slice(t.start + 4, t.start + 17));
          const quoted = t.use === "string" && src[t.start - 1] !== "`";
          if (type && !quoted && src[t.start - 1] !== ".") edit(t, project.columnTypes);
          continue;
        }
        const local = t.use === "var" ? locals.get(t.name) : undefined;
        const fn = (t.use === "remote" ? shared : functions).get(t.name);
        if (local !== undefined) edit(t, local);
        else if (fn === undefined) continue;
        // A string may hold the same text as data (a params key); only code
        // quoted in a doc names the function.
        else if (t.use !== "other" && (t.use !== "string" || /[`.]/.test(src[t.start - 1]!)))
          edit(t, fn);
      }
    });
    if (edits.length === 0) return;
    let text = "";
    let at = 0;
    for (const e of edits) {
      text += src.slice(at, e.at) + e.text;
      at = e.at + e.length;
    }
    changed.set(path, text + src.slice(at));
  });
  return changed;
}
