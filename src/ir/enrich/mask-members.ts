// What a hidden field hides on the row that declares it: its masked (or, asked
// for, its `secret`) members, each with the predicate that reveals it.  A `derived` or `function`
// that reads one is hidden with it; what it reads is the label flow's answer
// (`mask-flow.ts`).  Computed where it is asked for, never stored (Derive,
// don't stamp).

import type {
  AggregateIR,
  DerivedIR,
  EntityPartIR,
  ExprIR,
  FieldIR,
  FunctionIR,
  TypeIR,
} from "../types/loom-ir.js";
import type { LoweredAggregateIR } from "../types/lowered.js";
import { fieldMask } from "../util/mask-of.js";
import {
  bareOwner,
  computedLabel,
  exprKey,
  type FlowScope,
  functionLabel,
  hiddenMember,
  type Label,
  labelOf,
  type MaskSinks,
  NOBODY,
  partMemberKey,
  revealing,
  valueObjectName,
} from "./mask-flow.js";

const BOOL: TypeIR = { kind: "primitive", name: "bool" };

/** `a && b && …` over distinct predicates (structural dedupe, source order). */
export function conjoinPredicates(preds: readonly ExprIR[]): ExprIR | undefined {
  const seen = new Set<string>();
  const distinct: ExprIR[] = [];
  for (const p of preds) {
    const k = exprKey(p);
    if (seen.has(k)) continue;
    seen.add(k);
    distinct.push(p);
  }
  if (distinct.length === 0) return undefined;
  return distinct
    .map((p) => structuredClone(p))
    .reduce((acc, p) => ({
      kind: "binary",
      op: "&&",
      left: acc,
      right: p,
      leftType: BOOL,
      rightType: BOOL,
      resultType: BOOL,
    }));
}

/** What hides a field, absent when every reader of its row may read it. */
type Hides = (f: FieldIR) => ExprIR | undefined;

const masked: Hides = fieldMask;

/** A `secret` is served to nobody. */
export const secretToAll: Hides = (f) => (f.access === "secret" ? NOBODY : undefined);

type MaskSource = Pick<AggregateIR, "fields" | "derived" | "functions"> &
  Partial<
    Pick<LoweredAggregateIR, "name" | "contextFilters" | "contextFilterOrigins" | "parts" | "outer">
  >;

/** True when an aggregate carries a `mask unless` field anywhere on its wire —
 *  on the root, or on any contained part.  The gate every "is this read
 *  masked" decision takes, on every backend: a masked part makes the root's
 *  response serializer the redacting one. */
export function carriesFieldMask(agg: {
  fields: readonly FieldIR[];
  parts?: readonly EntityPartIR[];
}): boolean {
  return agg.fields.some(fieldMask) || (agg.parts ?? []).some((p) => p.fields.some(fieldMask));
}

/** Every masked member of every contained part of `agg`, keyed
 *  `<Part>.<member>` → its effective read predicate (the part's own fields,
 *  plus each part `derived` the taint marks). */
function partMaskPredicates(agg: MaskSource, hides: Hides = masked): Map<string, ExprIR> {
  const out = new Map<string, ExprIR>();
  for (const part of agg.parts ?? []) {
    for (const [name, pred] of maskedReadPredicates(part, hides)) {
      out.set(partMemberKey(part.name, name), pred);
    }
  }
  return out;
}

/** The full read-mask table of an aggregate: its own masked members plus
 *  every contained part's (`partMemberKey`) — what a read predicate, an event
 *  payload or a `derived` is checked against.  `hides` follows another
 *  property than the mask. */
export function allMaskPredicates(agg: MaskSource, hides?: Hides): Map<string, ExprIR> {
  return new Map([...partMaskPredicates(agg, hides), ...maskedReadPredicates(agg, hides)]);
}

/** The hidden members inside the value object `name`, which `agg` lists as a part, and
 *  inside the ones it holds. */
function insideValue(
  agg: MaskSource,
  masks: ReadonlyMap<string, ExprIR>,
  name: string,
  around: readonly string[] = [],
): Label {
  if (around.includes(name)) return new Map();
  const prefix = partMemberKey(name, "");
  const own = [...masks]
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, pred]) => hiddenMember(name, key.slice(prefix.length), pred));
  const held = (agg.parts?.find((p) => p.name === name)?.fields ?? []).flatMap((f) => {
    const inner = valueObjectName(f.type);
    return inner === undefined
      ? []
      : [...insideValue(agg, masks, bareOwner(inner), [...around, name])];
  });
  return new Map([...own, ...held]);
}

/** The label scope of `agg`'s own expressions (`labelOf`). */
export function flowScope(agg: MaskSource, masks: ReadonlyMap<string, ExprIR>): FlowScope {
  const own = new Set([agg.name, ...(agg.outer?.ancestors ?? [])]);
  // `agg` lists its parts and the value objects it holds by their bare names.  Its own
  // members are asked for by no name: a value typed as `agg` (`(this).pay`, what a
  // domain service is given) is the row itself.
  const bare = (part: string | undefined) => {
    const name = part && bareOwner(part);
    return own.has(name) ? undefined : name;
  };
  return {
    memberLabel: (owner, member) => {
      const part = bare(owner);
      const pred = masks.get(part === undefined ? member : partMemberKey(part, member));
      return new Map(pred ? [hiddenMember(part, member, pred)] : []);
    },
    functionOf: (owner, name) => {
      const part = bare(owner);
      const holder = part === undefined ? agg : agg.parts?.find((p) => p.name === part);
      return holder?.functions.find((fn) => fn.name === name);
    },
    serviceOf: (service, op) =>
      agg.outer?.services.find((s) => s.name === service)?.operations.find((o) => o.name === op),
    insideOf: (name) => insideValue(agg, masks, bareOwner(name)),
  };
}

/** The masked members of `agg` one of its own expressions reads.  `accept` is
 *  told of each `exposed(…)` in it, with what that waives.  `masks` is the
 *  table of hidden members, when not `agg`'s masks. */
export function maskedMembersRead(
  agg: MaskSource,
  e: ExprIR,
  accept?: MaskSinks["accept"],
  masks: ReadonlyMap<string, ExprIR> = allMaskPredicates(agg),
): Label {
  return labelOf(e, flowScope(agg, masks), accept);
}

/** The predicate a caller must satisfy to see what `fn`, a `function` of
 *  `agg`, answers; undefined when it reads nothing masked. */
export function functionMask(agg: MaskSource, fn: FunctionIR): ExprIR | undefined {
  return conjoinPredicates(revealing(functionLabel(fn, flowScope(agg, allMaskPredicates(agg)))));
}

/** The fact: every masked wire member of an aggregate → its effective read
 *  predicate.  A declared `mask unless` field maps to its own predicate; a
 *  `derived` that reads masked members (directly or through another derived)
 *  maps to the conjunction of their predicates — a caller sees it only when
 *  it could see every masked value it is computed from.  Empty for a
 *  mask-free aggregate. */
export function maskedReadPredicates(agg: MaskSource, hides: Hides = masked): Map<string, ExprIR> {
  const out = new Map<string, ExprIR>();
  for (const f of agg.fields) {
    const pred = hides(f);
    if (pred) out.set(f.name, pred);
  }
  // A root `derived` reading a contained part's masked member
  // (`reviews.count(r => r.flagged)`) inherits that member's predicate.
  const parts = partMaskPredicates(agg, hides);
  if (out.size === 0 && parts.size === 0) return out;
  // Fixpoint: a derived reading a derived reading a masked field.
  const pending: DerivedIR[] = [...agg.derived];
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of pending) {
      if (out.has(d.name)) continue;
      const reads = computedLabel(d.expr, flowScope(agg, new Map([...parts, ...out])));
      const pred = conjoinPredicates(revealing(reads));
      if (pred) {
        out.set(d.name, pred);
        changed = true;
      }
    }
  }
  return out;
}

/** Every contained part `derived` of `agg` that reads ANOTHER part's masked
 *  member (`entity Line { derived hasSecret: bool = notes.any(n => n.secret) }`)
 *  — a read the part's own projection cannot redact, since a part's wire
 *  taint covers only its own members.  Refused in phase ⑦. */
export function partDerivedNestedMaskReads(
  agg: MaskSource,
): { part: string; derived: string; via: string }[] {
  const all = partMaskPredicates(agg);
  if (all.size === 0) return [];
  const out: { part: string; derived: string; via: string }[] = [];
  for (const part of agg.parts ?? []) {
    const foreign = new Map([...all].filter(([k]) => !k.startsWith(`${part.name}.`)));
    const scope = flowScope({ ...part, parts: agg.parts }, foreign);
    for (const d of part.derived) {
      const [via] = labelOf(d.expr, scope).keys();
      if (via !== undefined) out.push({ part: part.name, derived: d.name, via });
    }
  }
  return out;
}

/** The predicate a caller must satisfy to see EVERY masked value inside one
 *  contained part (transitively through its own containments) — the
 *  conjunction of each masked member's predicate, or undefined for a
 *  mask-free part.  A sink that carries the whole part (an audit-history
 *  change entry on the containment) inherits it: the entry is shown only to a
 *  caller who could read every value in it. */
export function partContentMask(
  part: EntityPartIR,
  parts: readonly EntityPartIR[],
  seen: ReadonlySet<string> = new Set(),
): ExprIR | undefined {
  if (seen.has(part.name)) return undefined;
  const inner = new Set([...seen, part.name]);
  const preds: ExprIR[] = [...maskedReadPredicates(part).values()];
  for (const c of part.contains) {
    const child = parts.find((p) => p.name === c.partName);
    const m = child ? partContentMask(child, parts, inner) : undefined;
    if (m) preds.push(m);
  }
  return conjoinPredicates(preds);
}

/** True when a field's value must not appear in the synthesized `inspect`
 *  text (`toString()` / `Inspect` — what a log line or an exception carries,
 *  with no principal check): a `sensitive(...)` field, a `mask unless` or a
 *  `secret` one.  Read by `synthesizeInspect` and by every backend that decides
 *  whether to emit its own redacting inspect hook. */
export function fieldRedactedInInspect(f: FieldIR): boolean {
  return (
    (!!f.sensitivity && f.sensitivity.length > 0) ||
    fieldMask(f) !== undefined ||
    f.access === "secret"
  );
}
