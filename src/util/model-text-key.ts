// ---------------------------------------------------------------------------
// Model-identity i18n keys — the ONE constructor of the catalog key and English
// default for text a user sees about a model element.
//
// A model fact (an aggregate's name, a field's label, an enum value's label) is
// keyed by WHAT it names, not by where it is shown:
//
//   <Ctx>.<Type>.<facet>[.<member>]
//
//   facet      what                         English default
//   name.one   the type's singular name      humanize(Type)
//   name.other the type's plural name        humanize(plural(Type))
//   field      a field / containment / input humanize(member)
//   picker     an `X id` field whose name   humanize(member) without the "Id"
//              ends in "Id", as a picker
//   op         an operation / create / ...   humanize(member)
//   value      an enum value                 humanize(member)
//   rule       a declared rule               sentence(member) — "Name required"
//              A `precondition` of an aggregate action names the action too:
//              <Ctx>.<Type>.<action>.rule.<member>, and one of an operation of a
//              part the part before it.
//              A `field` or `picker` that is a parameter of an action, and no field
//              of the type, names the action the same way:
//              <Ctx>.<Type>.<action>.field.<member>.
//   message    a declared error's message    humanize(Type)
//
// The fixed facet segment keeps a member from ever colliding with another
// facet (a field called `name` is `Task.field.name`, never `Task.name.*`).  A
// type declared outside any bounded context (a root-level enum or value object)
// files under the reserved `_system` namespace (`src/i18n/namespace.ts`).
//
// Every producer of these keys — the `label(…)` / `plural(…)` lowering, the
// scaffold macros' defaults, the walker's implicit sites (form labels, enum
// options, submit buttons) and the catalog extraction — goes through this
// module, so the key a page emits and the key the catalog carries cannot drift.
// ---------------------------------------------------------------------------

import { humanize, plural } from "./naming.js";

/** Namespace of a type declared outside every bounded context. */
export const SYSTEM_TEXT_NS = "_system";

/** The facet segment of an identity key. */
export type ModelTextFacet =
  | "name.one"
  | "name.other"
  | "field"
  | "picker"
  | "op"
  | "value"
  | "rule"
  | "message";

/** What an identity key names: the owning context (`undefined` = system level),
 *  the type, the facet and — for a member facet — the member. */
export interface ModelTextRef {
  readonly ctx: string | undefined;
  readonly type: string;
  readonly facet: ModelTextFacet;
  readonly member?: string;
  /** The aggregate action a `rule` is a precondition of, or `<Part>.<operation>` for one a
   *  part declares; the action a `field` or `picker` is a parameter of; `undefined` for a
   *  member of the type itself. */
  readonly action?: string;
}

/** A resolved identity key with its English default. */
export interface ModelTextEntry {
  readonly key: string;
  readonly defaultText: string;
}

/** The facets that name a member of the type (and so carry `member`). */
const MEMBER_FACETS: ReadonlySet<ModelTextFacet> = new Set([
  "field",
  "picker",
  "op",
  "value",
  "rule",
]);

/** The facets a member of an action (its rule, its parameter) is keyed under. */
const ACTION_FACETS: ReadonlySet<string> = new Set(["rule", "field", "picker"]);

/** The catalog key of a model fact: `<Ctx>.<Type>[.<action>].<facet>[.<member>]`. */
export function modelTextKey(ref: ModelTextRef): string {
  const ns = ref.ctx ?? SYSTEM_TEXT_NS;
  const type = ref.action === undefined ? ref.type : `${ref.type}.${ref.action}`;
  const base = `${ns}.${type}.${ref.facet}`;
  if (!MEMBER_FACETS.has(ref.facet)) return base;
  if (ref.member === undefined)
    throw new Error(`model-text-key: facet "${ref.facet}" needs a member`);
  return `${base}.${ref.member}`;
}

/** The word a picker's label drops: the reader chooses a customer, not an id. */
const PICKER_ID = /\s+Id$/;

/** The facet a reference field's label is keyed under where the field is shown
 *  as a picker: `field` when its name says no "Id" to drop. */
export function pickerLabelFacet(member: string): "picker" | "field" {
  return PICKER_ID.test(humanize(member)) ? "picker" : "field";
}

/** The English label of a reference field shown as a picker. */
export function pickerLabel(member: string): string {
  return humanize(member).replace(PICKER_ID, "");
}

/** The English default of a model fact, derived from its identifiers. */
function modelTextDefault(ref: ModelTextRef): string {
  switch (ref.facet) {
    case "name.one":
    case "message":
      return humanize(ref.type);
    case "name.other":
      return humanize(plural(ref.type));
    case "picker":
      return pickerLabel(ref.member ?? "");
    case "field":
    case "op":
    case "value":
      return humanize(ref.member ?? "");
    case "rule":
      // A rule name reads as a sentence (`nameRequired` → "Name required"),
      // not a title: it is the whole user-facing message, not a label.
      return sentence(ref.member ?? "");
  }
}

/** `nameRequired` → "Name required": `humanize`'s word split, with only the
 *  first word capitalised.  A number stands apart from the word before it
 *  (`between0And100` → "between 0 and 100"); an all-caps word of two letters or
 *  more is an acronym (`SKU`, `S3`) and keeps its case, while a lone capital is
 *  the article or word it spells (`mustBeACode` → "must be a code"). */
function sentence(member: string): string {
  const words = humanize(member)
    .replace(/([a-z]{2})(?=\d)/g, "$1 ")
    .split(" ");
  const acronym = (w: string) => w.length > 1 && w === w.toUpperCase();
  return words.map((w, i) => (i === 0 || acronym(w) ? w : w.toLowerCase())).join(" ");
}

/** Key and English default together — what an emitter or the catalog needs. */
export function modelTextEntry(ref: ModelTextRef): ModelTextEntry {
  return { key: modelTextKey(ref), defaultText: modelTextDefault(ref) };
}

/** The {@link ModelTextRef} a model-identity key names — the inverse of
 *  {@link modelTextKey}.  Throws when `key` is not an identity key, so a caller
 *  holding only keys (an enum's option keys) derives the English default through
 *  the same shape check the constructor applies. */
export function modelTextRefOfKey(key: string): ModelTextRef {
  if (!isModelTextKey(key)) throw new Error(`model-text-key: "${key}" is not an identity key`);
  const parts = key.split(".");
  const [ns, type, facet, member] = parts as [string, string, string, string | undefined];
  const ctx = ns === SYSTEM_TEXT_NS ? undefined : ns;
  if (parts.length > 4) {
    const action = parts.slice(2, -2).join(".");
    return { ctx, type, facet: parts.at(-2) as ModelTextFacet, action, member: parts.at(-1)! };
  }
  if (facet === "name") {
    return { ctx, type, facet: key.endsWith(".one") ? "name.one" : "name.other" };
  }
  return { ctx, type, facet: facet as ModelTextFacet, ...(member !== undefined ? { member } : {}) };
}

/** The English default of the fact an identity key names. */
export function modelTextDefaultOfKey(key: string): string {
  return modelTextDefault(modelTextRefOfKey(key));
}

/** True when `key` is a model-identity key (as opposed to a page-scoped
 *  content-hash key or a `chrome.*` key) — i.e. its third segment is a facet, or
 *  names the action of a longer key. */
export function isModelTextKey(key: string): boolean {
  const parts = key.split(".");
  if (parts.length < 3) return false;
  const facet = parts[2]!;
  if (parts.length === 5 || parts.length === 6) {
    return ACTION_FACETS.has(parts.at(-2)!);
  }
  if (facet === "name") return parts.length === 4 && (parts[3] === "one" || parts[3] === "other");
  if (facet === "message") return parts.length === 3;
  return MEMBER_FACETS.has(facet as ModelTextFacet) && parts.length === 4;
}
