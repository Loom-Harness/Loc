// ---------------------------------------------------------------------------
// Carrying translations across model renames and moves.
//
// A model-identity key (`<Ctx>.<Type>.<facet>[.<member>]`, see
// `src/util/model-text-key.ts`) names WHAT a string describes, so renaming the
// thing renames the key.  Without help, `sync` reads that as "old key deleted,
// new key added" and the translator's work is dropped.  This module finds the
// (old key -> new key) pairs so the CLI can re-key BASE, OURS and the review
// state before the ordinary three-way merge runs; the merge then keeps the
// translation and, when the English text moved too, flags it for review
// through its existing same-key source-changed path.
//
// Two sources, in this order:
//
//  1. DECLARED — the `migration "<name>" { … }` blocks the schema-evolution
//     layer already owns: `Order -> PurchaseOrder` (aggregate rename),
//     `Sales.Order -> Billing.Order` (cross-context move) and
//     `Order.qty -> quantity` (field rename) and `Status.Draft -> Pending`
//     (enum value rename).  Same source of truth as
//     `ddd migrate`; no i18n-specific syntax.  A migration block is a
//     permanent ledger, so a step whose old key is not in BASE (already
//     carried) or whose new key is not in THEIRS is inert.
//  2. INFERRED — for what no migration block names (operations, enum values, rules,
//     error messages, anything without a block): a 1:1 pairing.
//     A rule that keeps its type and name but changes the action it is keyed
//     under (`Order.rule.inStock` -> `Order.confirm.rule.inStock`: the
//     operation was renamed, or the rule moved) pairs by that name alone.
//     Otherwise
//     exactly one key vanished and exactly one appeared with the same shape
//     AND the same source text.  Anything ambiguous is left alone, so the
//     translation is dropped exactly as before rather than guessed.
//
// Pure: no fs, no parse.
// ---------------------------------------------------------------------------

import { isModelTextKey, modelTextRefOfKey, SYSTEM_TEXT_NS } from "../util/model-text-key.js";
import { type Catalog, fileKeyOf, namespaceOf, runtimeKeyOf } from "./namespace.js";

/** The rename facts the schema-evolution layer declares, as plain names. */
export interface DeclaredRenames {
  /** `Agg.old -> new` steps; `aggregate` is the live (post-rename) name. */
  columns: readonly { context: string; aggregate: string; from: string; to: string }[];
  /** `Old -> New` / `A.Old -> B.New` steps. */
  tables: readonly { from: string; to: string; fromContext?: string; toContext?: string }[];
  /** `Enum.Old -> New` steps; `context` is the enum's declaring context,
   *  absent for a root-level enum (its keys file under `_system`). */
  enumValues?: readonly { context?: string; enum: string; from: string; to: string }[];
}

const NO_DECLARED_RENAMES: DeclaredRenames = { columns: [], tables: [] };

/** One key that changed identity. */
export interface KeyMove {
  /** Runtime key in BASE. */
  from: string;
  /** Runtime key in THEIRS. */
  to: string;
  via: "declared" | "inferred";
}

interface Parsed {
  ctx: string;
  type: string;
  facet: string;
  /** The aggregate action of a precondition's or a parameter's key
   *  (`Order.confirm.rule.x`, `Order.addLine.field.qty`). */
  action?: string;
  /** Everything after `<ctx>.<type>.` (`field.qty`, `name.one`). */
  rest: string;
  /** Present on the member facets only. */
  member?: string;
}

function parse(key: string): Parsed | undefined {
  if (!isModelTextKey(key)) return undefined;
  const { action, member, facet: of } = modelTextRefOfKey(key);
  const parts = key.split(".");
  if (action !== undefined) {
    const [ctx, type] = parts as [string, string];
    return { ctx, type, action, facet: of, rest: parts.slice(2).join("."), member };
  }
  const facet = parts[2] === "name" ? `name.${parts[3]}` : parts[2]!;
  return {
    ctx: parts[0]!,
    type: parts[1]!,
    facet,
    rest: parts.slice(2).join("."),
    member,
  };
}

/** An unqualified `A -> B` migration step that more than one context could
 *  satisfy: each of `contexts` lost an `A` and gained a `B`.  The step names no
 *  context, so no translation is carried for it. */
export interface AmbiguousRename {
  from: string;
  to: string;
  contexts: string[];
}

/** The renames found between two catalogs, and the declared steps left
 *  unresolved because they could apply to several contexts. */
export interface RenameReport {
  moves: KeyMove[];
  ambiguous: AmbiguousRename[];
}

/** Pair the identity keys that changed identity between `base` (the lock) and
 *  `theirs` (the fresh extraction).  Both are flat runtime-key catalogs. */
export function detectRenames(
  base: Catalog,
  theirs: Catalog,
  declared: DeclaredRenames = NO_DECLARED_RENAMES,
): KeyMove[] {
  return detectRenamesReport(base, theirs, declared).moves;
}

/** {@link detectRenames} plus the declared steps it refused as ambiguous. */
export function detectRenamesReport(
  base: Catalog,
  theirs: Catalog,
  declared: DeclaredRenames = NO_DECLARED_RENAMES,
): RenameReport {
  const vanished = Object.keys(base)
    .filter((k) => !(k in theirs) && parse(k))
    .sort();
  const appeared = Object.keys(theirs)
    .filter((k) => !(k in base) && parse(k))
    .sort();
  const appearedSet = new Set(appeared);
  const moves: KeyMove[] = [];
  const takenFrom = new Set<string>();
  const takenTo = new Set<string>();
  const take = (from: string, to: string, via: KeyMove["via"]): void => {
    moves.push({ from, to, via });
    takenFrom.add(from);
    takenTo.add(to);
  };

  // 0. An unqualified step carries no context of its own: it is the same step
  //    in every context that lost `from` and gained `to`.  When two contexts
  //    both did, the step cannot be told which it meant.
  const ambiguous: AmbiguousRename[] = [];
  const ambiguousSteps = new Set<(typeof declared.tables)[number]>();
  for (const t of declared.tables) {
    if (t.fromContext !== undefined) continue;
    const contexts = new Set<string>();
    for (const from of vanished) {
      const p = parse(from)!;
      if (p.type === t.from && appearedSet.has(`${p.ctx}.${t.to}.${p.rest}`)) contexts.add(p.ctx);
    }
    if (contexts.size > 1) {
      ambiguousSteps.add(t);
      ambiguous.push({ from: t.from, to: t.to, contexts: [...contexts].sort() });
    }
  }

  // 1. Declared: the table step first, then a column step on the (new) type.
  for (const from of vanished) {
    const p = parse(from)!;
    let ctx = p.ctx;
    let type = p.type;
    let rest = p.rest;
    for (const t of declared.tables) {
      if (ambiguousSteps.has(t)) continue;
      if (t.from !== type || (t.fromContext !== undefined && t.fromContext !== ctx)) continue;
      ctx = t.toContext ?? ctx;
      type = t.to;
      break;
    }
    for (const c of declared.columns) {
      if (c.context === ctx && c.aggregate === type && rest === `field.${c.from}`) {
        rest = `field.${c.to}`;
        break;
      }
    }
    for (const v of declared.enumValues ?? []) {
      if ((v.context ?? SYSTEM_TEXT_NS) === ctx && v.enum === type && rest === `value.${v.from}`) {
        rest = `value.${v.to}`;
        break;
      }
    }
    const to = `${ctx}.${type}.${rest}`;
    if (to !== from && appearedSet.has(to) && !takenTo.has(to)) take(from, to, "declared");
  }

  // 2. Inferred: unique 1:1 pairs of identical source text, grouped by shape.
  const sameRule = (p: Parsed) => (p.facet === "rule" ? `r|${p.ctx}|${p.type}|${p.member}` : "");
  const shapes: ((p: Parsed) => string)[] = [
    // a rule keyed under another action of its type; its name identifies it, so
    // its text may differ (an English override still waits under the old key)
    sameRule,
    // a member renamed within its type
    (p) => (p.member === undefined ? "" : `m|${p.ctx}|${p.type}|${p.action ?? ""}|${p.facet}`),
    // a type's name / message renamed within its context
    (p) => (p.member === undefined ? `t|${p.ctx}|${p.facet}` : ""),
    // a type (or one of its members) moved to another context
    (p) => `c|${p.type}|${p.rest}`,
  ];
  for (const shape of shapes) {
    const groupL = new Map<string, string[]>();
    const groupR = new Map<string, string[]>();
    for (const k of vanished) {
      if (takenFrom.has(k)) continue;
      const s = shape(parse(k)!);
      if (s) groupL.set(s, [...(groupL.get(s) ?? []), k]);
    }
    for (const k of appeared) {
      if (takenTo.has(k)) continue;
      const s = shape(parse(k)!);
      if (s) groupR.set(s, [...(groupR.get(s) ?? []), k]);
    }
    for (const [s, ls] of groupL) {
      const rs = groupR.get(s);
      if (ls.length !== 1 || rs?.length !== 1) continue;
      const from = ls[0]!;
      const to = rs[0]!;
      if (shape === sameRule || base[from] === theirs[to]) take(from, to, "inferred");
    }
  }
  return { moves: moves.sort((a, b) => a.from.localeCompare(b.from)), ambiguous };
}

/** Re-key `files` (per-namespace file contents of any value type) by `moves`,
 *  refiling a key under its new namespace.  A move whose target is already
 *  present is skipped, so a translator's own entry is never overwritten. */
export function moveKeys<T>(
  files: ReadonlyMap<string, Record<string, T>>,
  moves: ReadonlyMap<string, string>,
  names: ReadonlySet<string>,
): Map<string, Record<string, T>> {
  const flat = new Map<string, T>();
  for (const [ns, file] of files) {
    for (const [fk, v] of Object.entries(file)) flat.set(runtimeKeyOf(fk, ns), v);
  }
  const out = new Map<string, Record<string, T>>();
  const put = (key: string, v: T): void => {
    const ns = namespaceOf(key, names);
    const file = out.get(ns) ?? {};
    file[fileKeyOf(key, ns)] = v;
    out.set(ns, file);
  };
  for (const [key, v] of flat) {
    const to = moves.get(key);
    if (to !== undefined && !flat.has(to)) put(to, v);
    else put(key, v);
  }
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

/** The moves of the optional keys that follow a type's identity — a
 *  per-aggregate problem sentence `<Ctx>.<Type>.problem.<class>` is never in
 *  the source catalog, so no pairing sees it vanish or appear: it moves with
 *  its type, which `moves` shows moving as any of its own keys (the same facet
 *  and member under a new `<Ctx>.<Type>`).  One move per `optional` key of a
 *  moved type, from the same key under the type's old identity. */
export function followTypeMoves(moves: readonly KeyMove[], optional: Iterable<string>): KeyMove[] {
  const types = new Map<string, { from: string; via: KeyMove["via"] }>();
  for (const m of moves) {
    const from = parse(m.from);
    const to = parse(m.to);
    if (!from || !to || from.rest !== to.rest) continue;
    const fromType = `${from.ctx}.${from.type}`;
    const toType = `${to.ctx}.${to.type}`;
    if (fromType !== toType && !types.has(toType)) {
      types.set(toType, { from: fromType, via: m.via });
    }
  }
  const out: KeyMove[] = [];
  for (const key of optional) {
    const dot = key.indexOf(".", key.indexOf(".") + 1);
    const moved = dot > 0 ? types.get(key.slice(0, dot)) : undefined;
    if (moved) out.push({ from: `${moved.from}${key.slice(dot)}`, to: key, via: moved.via });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from));
}
