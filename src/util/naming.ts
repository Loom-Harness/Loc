import {
  ACCESS_RECORD,
  ACCESS_RECORDS,
  AUDIT_ENTRIES,
  AUDIT_ENTRY_AGGREGATE,
  DEAD_LETTER,
  DEAD_LETTERS,
} from "./builtin-type-names.js";
import { escapePythonBuiltin, escapeTargetIdent } from "./target-identifiers.js";

/** Uppercase the first character only — the rest is left untouched.
 *  Intended for identifiers that are already camelCase / PascalCase
 *  (`"addLine" → "AddLine"`), NOT a full case converter: a snake_case
 *  input keeps its underscores (`"add_line" → "Add_line"`). */
export function upperFirst(input: string): string {
  if (!input) return input;
  return input[0]!.toUpperCase() + input.slice(1);
}

/** Lowercase the first character only — the rest is left untouched.
 *  See {@link upperFirst}: input is assumed already camel/Pascal. */
export function lowerFirst(input: string): string {
  if (!input) return input;
  return input[0]!.toLowerCase() + input.slice(1);
}

export function snake(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

/** The key of a value nested one level down in a flat row: `balance` and
 *  `amount` → `balanceAmount`.  A column is named by snake-casing its key, so
 *  where the joined word would snake-case to another column (`unitX` + `y`),
 *  the two stay apart as `unitX_y`. */
export function nestedKey(parent: string, name: string): string {
  const apart = `${parent}_${name}`;
  const joined = parent + upperFirst(name);
  return snake(joined) === snake(apart) ? joined : apart;
}

/** The plurals of the aggregates the compiler declares itself. */
const BUILTIN_PLURALS: ReadonlyMap<string, string> = new Map([
  [DEAD_LETTER, DEAD_LETTERS],
  [AUDIT_ENTRY_AGGREGATE, AUDIT_ENTRIES],
  [ACCESS_RECORD, ACCESS_RECORDS],
]);

let declaredPlurals: ReadonlyMap<string, string> = new Map(
  [...BUILTIN_PLURALS].map(([term, value]) => [term.toLowerCase(), value] as const),
);

/** A name's dictionary key: casing and word breaks do not distinguish terms,
 *  so `URLAlias`, `urlAlias` and `url_alias` read one declaration. */
export function termKey(name: string): string {
  return name.replace(/_/g, "").toLowerCase();
}

/** Installs the plurals a model's `language` dictionary declares (term name →
 *  plural, spelled as written).  The registry is process-wide because `plural`
 *  has hundreds of call sites with no model in hand, so a derivation over one
 *  model runs inside {@link inLanguageOf}. */
export function setDeclaredPlurals(terms: ReadonlyMap<string, string>): void {
  declaredPlurals = new Map(
    [...BUILTIN_PLURALS, ...terms].map(([term, value]) => [termKey(term), value] as const),
  );
}

/** Whatever carries a model's `language` dictionary: a lowered model, an
 *  enriched system. */
export interface NamedInLanguage {
  readonly language: readonly { readonly name: string; readonly plural?: string }[];
}

/** The plurals `owner`'s dictionary declares, as the registry takes them. */
export function pluralsOf(owner: NamedInLanguage): ReadonlyMap<string, string> {
  return new Map(owner.language.flatMap((t) => (t.plural ? [[t.name, t.plural] as const] : [])));
}

/** Runs `derive` with the dictionary of the model it derives from, and puts the
 *  previous one back.  A process holds several models (an editor's projects, a
 *  diff's two sides), so every entry point that names things from a model it is
 *  handed goes through here.  `derive` is synchronous: across an `await`
 *  another model's scope could open inside this one. */
export function inLanguageOf<T>(owner: NamedInLanguage, derive: () => T): T {
  const previous = declaredPlurals;
  setDeclaredPlurals(pluralsOf(owner));
  try {
    const result = derive();
    if (result instanceof Promise)
      throw new Error("inLanguageOf: the derivation is asynchronous; scope its synchronous parts");
    return result;
  } finally {
    declaredPlurals = previous;
  }
}

/** The plural a name is exposed under: the declared one, else the name as
 *  written.  Nothing is inflected by rule. */
export function plural(input: string): string {
  const key = termKey(input);
  const declared = declaredPlurals.get(key);
  if (declared === undefined) return input;
  // A plural that extends its name keeps the caller's spelling of the name.
  if (declared.toLowerCase().startsWith(key)) {
    const ending = declared.slice(key.length);
    return input + (input.includes("_") ? ending.toLowerCase() : ending);
  }
  if (input.includes("_")) return snake(declared);
  return /^[a-z]/.test(input) ? lowerFirst(declared) : upperFirst(declared);
}

/** The regular English plural of a snake_case table stem.  Names nothing: the
 *  migration diff uses it to recognise a table that was recorded before plurals
 *  were declared, when the baseline does not say which declaration it holds. */
export function undeclaredEraTableName(stem: string): string {
  if (/[^aeiou]y$|^y$/.test(stem)) return `${stem.slice(0, -1)}ies`;
  return /(s|x|z|ch|sh)$/.test(stem) ? `${stem}es` : `${stem}s`;
}

/** The name of the repository synthesised for an aggregate that declares none:
 *  its plural, or `<Aggregate>Repository` when the plural is the aggregate's own
 *  name — the repository is a second name in the context. */
export function repositoryName(aggregate: string): string {
  const name = plural(aggregate);
  return name === aggregate ? `${aggregate}Repository` : name;
}

/** The deterministic name of the DB unique index a `unique (…)` key derives:
 *  `<table>_<cols>_uq`.  A TPH concrete's OWN key (declared on the concrete,
 *  not inherited from the base) is scoped by its discriminator —
 *  `<table>_<kind>_<cols>_uq` — because the shared table may carry the same
 *  column list for a base key or for a sibling concrete's key, and each of
 *  those is a different index.  Shared by the migration builder (which emits
 *  the index) and the Ecto changeset (which names it in `unique_constraint/3`),
 *  so the two cannot drift. */
export function uniqueIndexName(
  tableName: string,
  columns: readonly string[],
  discriminator?: string,
): string {
  const scope = discriminator === undefined ? "" : `${snake(discriminator)}_`;
  return `${tableName}_${scope}${columns.join("_")}_uq`;
}

/** SQL table name of a workflow's persisted correlation (saga) state row.
 *
 *  A workflow name is a verb phrase (`fulfillOrder`, `replicatePolicies`), so
 *  its stem may already be plural.  A snake stem ending in `-ies` is always
 *  already plural (or invariant: `series`, `species`) — {@link plural} would
 *  double it (`replicate_policies` → `replicate_policieses`), so it is kept
 *  as-is.  Every other stem pluralises exactly as before, so only the `-ies`
 *  spelling changes.  The migrations builder pairs an existing project's
 *  pre-fix table ({@link legacyWorkflowStateTableName}) with this name as an
 *  `ALTER TABLE … RENAME`, never a drop + create.  Every backend's saga-table
 *  mapping (and the migration DDL) routes through here so they cannot drift. */
export function workflowStateTableName(wfName: string): string {
  const stem = snake(wfName);
  return stem.endsWith("ies") ? stem : plural(stem);
}

/** The saga-table spelling before {@link workflowStateTableName} stopped
 *  double-pluralising `-ies` stems.  Read ONLY by the migrations builder, to
 *  rename a table an existing snapshot still records under this name. */
export function legacyWorkflowStateTableName(wfName: string): string {
  return plural(snake(wfName));
}

/** Per-workflow-scoped name for an emitted workflow `function` helper.
 *  A workflow body is not a class, so its `function` helpers are emitted as
 *  file/module-scoped helpers — and workflows share a generated file, so the
 *  helper is namespaced by its workflow (`placeOrder` + `slaDays`).  The call
 *  site (render-expr, `callKind: "workflow-fn"`) and the definition site (each
 *  backend's workflow emitter) must agree byte-for-byte, so BOTH route through
 *  these — one per target-language casing.  Source identifiers are already
 *  camelCase, so first-letter casing is all that's needed.  See docs/workflow.md. */
export function workflowFnCamel(wf: string, fn: string): string {
  return `${lowerFirst(wf)}${upperFirst(fn)}`;
}
export function workflowFnPascal(wf: string, fn: string): string {
  return `${upperFirst(wf)}${upperFirst(fn)}`;
}
export function workflowFnSnake(wf: string, fn: string): string {
  return `${snake(wf)}_${snake(fn)}`;
}

/** Convert an identifier (camelCase, PascalCase, snake_case) into a
 *  human-friendly Title Case label suitable for UI display.
 *  Examples: "customerId" → "Customer Id"; "placedAt" → "Placed At";
 *  "addLine" → "Add Line"; "order_total" → "Order Total".
 *  Common acronyms are passed through capitalised, not split. */
export function humanize(input: string): string {
  if (!input) return input;
  const words = input
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .split(/\s+/);
  return words.map((w) => (w.length === 0 ? w : w[0]!.toUpperCase() + w.slice(1))).join(" ");
}

// ---------------------------------------------------------------------------
// Target-language keyword escaping for emitted local identifiers.
//
// A Loom `let`-binding may be named after a reserved word in a target
// language — `let base = …` is legal Loom but `base` is a C# keyword, so
// `var base = …` fails to compile.  Each backend renders the *same* local
// name at the binding AND every `refKind: "let"` use; routing both through the
// matching `escape<Lang>Ident` keeps the rename consistent.
//
// Only names that actually collide with a reserved word are rewritten — a
// non-keyword name passes through byte-identically (no churn for the common
// case).  This is a cross-layer naming concern (the generators are the
// consumers), so it lives here alongside the other casing helpers.
// ---------------------------------------------------------------------------

/** The name of a construction factory's instance local: `e`, unless one of
 *  the factory's parameters (DSL names, before keyword escaping) already owns
 *  it — C# (CS0136) and Java ("variable e is already defined") both refuse a
 *  local re-declaring a parameter in the same scope, so a create input named
 *  `e` makes the local take `_e` (then `__e`, …) instead.  Shared so the two
 *  backends that declare such a local agree. */
export function factoryLocal(paramNames: readonly string[]): string {
  const taken = new Set(paramNames);
  let name = "e";
  while (taken.has(name)) name = `_${name}`;
  return name;
}

/** Escape a local identifier that collides with a C# keyword using the
 *  verbatim-identifier prefix (`base` → `@base`); pass through otherwise. */
export function escapeCsharpIdent(name: string): string {
  return escapeTargetIdent("csharp", name);
}

/** Escape a local identifier that collides with a TS/JS reserved word with a
 *  trailing underscore (`new` → `new_`); pass through otherwise. */
export function escapeTsIdent(name: string): string {
  return escapeTargetIdent("ts", name);
}

/** Escape a local identifier that collides with a Java reserved word with a
 *  trailing underscore (`class` → `class_`); pass through otherwise. */
export function escapeJavaIdent(name: string): string {
  return escapeTargetIdent("java", name);
}

/** Escape a (already snake_cased) local identifier that collides with a
 *  Python keyword with a trailing underscore (`class` → `class_`); pass
 *  through otherwise. */
export function escapePythonIdent(name: string): string {
  return escapeTargetIdent("python", name);
}

/** The python MEMBER-identifier funnel (eval item 6, ruling D2 — the python
 *  twin of java's M-T6.36): the snake_cased python spelling of a `.ddd`
 *  field / part / derived / function / operation / parameter name, escaped
 *  with a trailing underscore when it is a python keyword (`def` → `def_`,
 *  `class` → `class_`).  Every python site that spells a `.ddd` name as a
 *  bare IDENTIFIER — an attribute, a keyword argument, a `def` name — goes
 *  through this, so the declaration and every use agree.  The names the
 *  outside world sees are NOT funnelled: the DB column keeps the snake name
 *  (`mapped_column("def", …)`) and the wire keeps the declared name (a
 *  pydantic `alias`), exactly as java keeps them via `@Column` /
 *  `@JsonProperty`. */
export function pythonIdent(name: string): string {
  return escapePythonIdent(snake(name));
}

/** The python MODULE-LEVEL function name for a `.ddd` name — {@link
 *  pythonIdent}, further escaped when it is a python builtin (`All` → `all_`,
 *  `Sum` → `sum_`).  A module-level `def all(...)` rebinds `all` for the whole
 *  module (its own body included) and for every module that imports it by
 *  name, so the declaration, its import and every call go through this. */
export function pythonModuleFn(name: string): string {
  return escapePythonBuiltin(pythonIdent(name));
}

/** The python WIRE-model attribute for a `.ddd` name: the pydantic HTTP
 *  models keep the declared camelCase spelling as the attribute (it IS the
 *  JSON key), so only a keyword collision is escaped (`def` → `def_`) — and
 *  the emitter pairs an escaped attribute with `Field(alias="def")` so the
 *  wire key does not move.  See {@link pythonIdent}. */
export function pythonWireIdent(name: string): string {
  return escapePythonIdent(name);
}

/** True when {@link pythonWireIdent} moved the name — the attribute needs an
 *  explicit wire alias. */
export function pythonWireNeedsAlias(name: string): boolean {
  return pythonWireIdent(name) !== name;
}

/** Escape a (already snake_cased) local identifier that collides with an
 *  Elixir reserved word with a trailing underscore (`end` → `end_`); pass
 *  through otherwise. */
export function escapeElixirIdent(name: string): string {
  return escapeTargetIdent("elixir", name);
}

/** The elixir LOCAL-variable funnel for a `.ddd` name — a parameter, a
 *  function argument, a bound op input: the snake spelling, escaped when it is
 *  an elixir reserved word (`do` → `do_`, `end` → `end_`).  Atoms and map keys
 *  (`:do`, `"do" =>`, `do:` in an Ecto `cast`) keep the plain snake name — the
 *  escape is a host-binding concern only, never a wire or column name. */
export function elixirLocal(name: string): string {
  return escapeElixirIdent(snake(name));
}

/** The Phoenix CONTROLLER ACTION an aggregate operation is served by: the
 *  escaped local spelling (`do` → `do_`), stepped aside from the read actions
 *  every resource controller already defines.  An operation named `show` /
 *  `index` would otherwise add a second `def show/2` clause the CRUD read
 *  shadows ("this clause cannot match"), silently unreachable.  The route PATH
 *  keeps the declared name; only the action atom moves. */
export function elixirOpAction(name: string): string {
  const a = elixirLocal(name);
  return a === "index" || a === "show" ? `${a}_op` : a;
}

// ---------------------------------------------------------------------------
// Target-language string / regex materialization for `.ddd`-sourced values.
//
// A string literal or regex pattern written in `.ddd` source is spliced into
// generated target source.  Most backends can re-quote with `JSON.stringify`
// (C#/Java/Python/TS double-quoted string literals do NOT interpolate `{`), but
// Elixir does: a double-quoted string interpolates `#{…}` and a `~r/…/` regex
// sigil both interpolates `#{…}` AND ends at an unescaped `/`.  Left raw, a
// pattern like `"hi#{System.cmd(...)}"` executes at compile time and a `/`
// closes the sigil early — an injection / compile-break class.  These helpers
// are the single funnel every Elixir emit site shares so the escaping can't
// drift one renderer at a time.
// ---------------------------------------------------------------------------

/** A safe Elixir double-quoted string literal for a `.ddd`-sourced value.
 *  `JSON.stringify` handles `"` / `\` / control chars; the extra pass escapes
 *  `#{` → `\#{` so Elixir string interpolation can't fire (`"a#{x}"` would
 *  otherwise interpolate `x`).  Elixir reads `\#` as a literal `#`. */
export function elixirString(value: string): string {
  return JSON.stringify(value).replace(/#\{/g, "\\#{");
}

/** Escape a `.ddd`-sourced regex pattern for embedding in an Elixir `~r/…/`
 *  sigil.  A raw `/` closes the sigil and a raw `#{` interpolates; escaping
 *  both (`\/`, `\#{`) keeps the pattern a literal regex.  Regex backslashes
 *  (`\d`, `\w`) are already meaningful and pass through untouched. */
export function elixirRegexBody(pattern: string): string {
  return pattern.replace(/#\{/g, "\\#{").replace(/\//g, "\\/");
}

export function indent(text: string, level = 1, unit = "  "): string {
  const pad = unit.repeat(level);
  return text
    .split("\n")
    .map((l) => (l.length === 0 ? l : pad + l))
    .join("\n");
}

/** A generated module path spelled with dashes: `workflows/place-order.tsx`.
 *  The route a page serves keeps its own spelling. */
export function kebabFile(path: string): string {
  return path.replace(/_/g, "-");
}
