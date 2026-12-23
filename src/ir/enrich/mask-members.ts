// What a `mask unless` field hides on the row that declares it: its masked
// members, each with the predicate that reveals it.  A `derived` or `function`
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
import {
  exprKey,
  type FlowScope,
  functionLabel,
  type Label,
  labelOf,
  type MaskSinks,
  partMemberKey,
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

type MaskSource = Pick<AggregateIR, "fields" | "derived" | "functions"> &
  Partial<Pick<AggregateIR, "contextFilters" | "contextFilterOrigins" | "parts">>;

/** True when an aggregate carries a `mask unless` field anywhere on its wire —
 *  on the root, or on any contained part.  The gate every "is this read
 *  masked" decision takes, on every backend: a masked part makes the root's
 *  response serializer the redacting one. */
export function carriesFieldMask(agg: {
  fields: readonly FieldIR[];
  parts?: readonly EntityPartIR[];
}): boolean {
  return (
    agg.fields.some((f) => f.maskUnless) ||
    (agg.parts ?? []).some((p) => p.fields.some((f) => f.maskUnless))
  );
}

/** Every masked member of every contained part of `agg`, keyed
 *  `<Part>.<member>` → its effective read predicate (the part's own fields,
 *  plus each part `derived` the taint marks). */
function partMaskPredicates(agg: MaskSource): Map<string, ExprIR> {
  const out = new Map<string, ExprIR>();
  for (const part of agg.parts ?? []) {
    for (const [name, pred] of maskedReadPredicates(part)) {
      out.set(partMemberKey(part.name, name), pred);
    }
  }
  return out;
}

/** The full read-mask table of an aggregate: its own masked members plus
 *  every contained part's (`partMemberKey`) — what a read predicate, an event
 *  payload or a `derived` is checked against. */
export function allMaskPredicates(agg: MaskSource): Map<string, ExprIR> {
  return new Map([...partMaskPredicates(agg), ...maskedReadPredicates(agg)]);
}

/** The label scope of `agg`'s own expressions (`labelOf`). */
export function flowScope(agg: MaskSource, masks: ReadonlyMap<string, ExprIR>): FlowScope {
  return {
    memberLabel: (part, member) => {
      const key = part === undefined ? member : partMemberKey(part, member);
      const pred = masks.get(key);
      return new Map(pred ? [[key, pred]] : []);
    },
    functionOf: (part, name) =>
      (part === undefined ? agg : agg.parts?.find((p) => p.name === part))?.functions.find(
        (fn) => fn.name === name,
      ),
  };
}

/** The masked members of `agg` one of its own expressions reads.  `accept` is
 *  told of each `exposed(…)` in it, with what that waives. */
export function maskedMembersRead(agg: MaskSource, e: ExprIR, accept?: MaskSinks["accept"]): Label {
  return labelOf(e, flowScope(agg, allMaskPredicates(agg)), accept);
}

/** The predicate a caller must satisfy to see what `fn`, a `function` of
 *  `agg`, answers; undefined when it reads nothing masked. */
export function functionMask(agg: MaskSource, fn: FunctionIR): ExprIR | undefined {
  const reads = functionLabel(fn, flowScope(agg, allMaskPredicates(agg)));
  return conjoinPredicates([...reads.values()]);
}

/** The fact: every masked wire member of an aggregate → its effective read
 *  predicate.  A declared `mask unless` field maps to its own predicate; a
 *  `derived` that reads masked members (directly or through another derived)
 *  maps to the conjunction of their predicates — a caller sees it only when
 *  it could see every masked value it is computed from.  Empty for a
 *  mask-free aggregate. */
export function maskedReadPredicates(agg: MaskSource): Map<string, ExprIR> {
  const out = new Map<string, ExprIR>();
  for (const f of agg.fields) if (f.maskUnless) out.set(f.name, f.maskUnless);
  // A root `derived` reading a contained part's masked member
  // (`reviews.count(r => r.flagged)`) inherits that member's predicate.
  const parts = partMaskPredicates(agg);
  if (out.size === 0 && parts.size === 0) return out;
  // Fixpoint: a derived reading a derived reading a masked field.
  const pending: DerivedIR[] = [...agg.derived];
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of pending) {
      if (out.has(d.name)) continue;
      const reads = labelOf(d.expr, flowScope(agg, new Map([...parts, ...out])));
      const pred = conjoinPredicates([...reads.values()]);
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
 *  with no principal check): a `sensitive(...)` field, or a `mask unless` one.
 *  Read by `synthesizeInspect` and by every backend that decides whether to
 *  emit its own redacting inspect hook. */
export function fieldRedactedInInspect(f: {
  sensitivity?: readonly string[];
  maskUnless?: ExprIR;
}): boolean {
  return (!!f.sensitivity && f.sensitivity.length > 0) || f.maskUnless !== undefined;
}
