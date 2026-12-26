// The refusals that tell a caller what a mask hides from them.
//
// A caller who sees whether a call is refused can try values: `precondition
// cost < max` answers 422 or not, and the changeover is the cost.  So every
// refusal whose outcome a masked value decides needs the caller to be held to
// the mask first, by the body's own `requires` or by a gate enrichment put
// there, or the masked read written `exposed(…)` (D-MASK-FLOW).
//
// Two kinds:
//
//   - a body refuses: a `precondition`, a `requires` or a `when` on the row, a
//     `fail` or `notFound` a branch leads to, a returned error, the rule of a
//     value object built there, `.first` of rows a masked value selected
//     (`refusalLabels`, the label flow's);
//   - a rule of the entity refuses the save: an `invariant` or a save-time
//     `precondition`.  It held before the call, so only an operation that
//     writes something the rule reads can break it.
//
// A new row is judged only for a value the body took from another row; the rest
// whoever creates it chose.  A `secret` is not judged: comparing it in a rule is
// how it is used, and `loom.mask-flow#secret-result` says so.
//
// What stays possible is listed in docs/auth.md, "What a mask does not
// promise".

import {
  type BodyScope,
  conditionLabel,
  type FlowScope,
  heldBy,
  type Label,
  labelOf,
  partMemberKey,
  type RefusingBody,
  type RuleSinks,
  refusalLabels,
  revealsToNobody,
  writtenFields,
} from "../enrich/mask-flow.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EntityPartIR,
  ExprIR,
  OperationIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import { walkExprDeep, walkStmtExprsDeep, walkStmtsDeep } from "../util/walk.js";
import { maskScope } from "./mask-scope.js";

/** One masked value a refusal is decided by. */
export interface MaskedRefusal {
  /** The body that refuses, or whose write a rule refuses. */
  unit: string;
  /** `<Entity>.<member>` of the masked field. */
  via: string;
  /** The rule of the entity, as written; absent where the body refuses. */
  rule?: string;
}

export interface MaskedRefusals {
  found: MaskedRefusal[];
  /** Every `exposed(…)` a refusal is decided by, with what it accepts. */
  waived: ReadonlyMap<ExprIR, readonly string[]>;
}

const NONE: Label = new Map();

const masked = (l: Label): string[] =>
  [...l].filter(([, pred]) => !revealsToNobody(pred)).map(([via]) => via);

/** A rule every save of an entity checks. */
interface SavedRule {
  owner: AggregateIR | EntityPartIR;
  source: string;
  /** The rule holds where this does not. */
  guard?: ExprIR;
  expr: ExprIR;
  /** Checked whatever the operation writes. */
  always: boolean;
  on: "update" | "delete";
}

function savedRules(agg: AggregateIR): SavedRule[] {
  return [
    ...[agg, ...agg.parts].flatMap((owner) =>
      owner.invariants.map((i) => ({
        owner,
        source: i.source,
        ...(i.guard ? { guard: i.guard } : {}),
        expr: i.expr,
        always: false,
        on: "update" as const,
      })),
    ),
    ...loweredAggregate(agg).savePreconditions.map((p) => ({
      owner: agg,
      source: `precondition on${p.event === "update" ? "Update" : "Delete"} else ${p.error}`,
      expr: p.predicate,
      always: true,
      on: p.event,
    })),
  ];
}

/** The fields `exprs`, of `owner`, read, as `partMemberKey` names them:
 *  through a `derived` and a `function` too. */
function fieldsRead(agg: AggregateIR, owner: string, exprs: readonly ExprIR[]): Set<string> {
  const entity = (name: string) => [agg, ...agg.parts].find((e) => e.name === name);
  const out = new Set<string>();
  const entered = new Set<string>();
  const visit = (at: string, e: ExprIR): void =>
    walkExprDeep(e, (n) => {
      if (n.kind === "ref" && (n.refKind === "this-prop" || n.refKind === "this-derived"))
        member(at, n.name);
      else if (n.kind === "call" && n.callKind === "function") member(at, n.name);
      else if (n.kind === "member" || n.kind === "method-call") {
        const held = n.receiverType?.kind === "entity" ? n.receiverType.name : undefined;
        member(n.receiver.kind === "this" ? at : (held ?? ""), n.member);
      }
    });
  const member = (at: string, name: string): void => {
    const e = entity(at);
    if (!e) return;
    const key = partMemberKey(at, name);
    out.add(key);
    if (entered.has(key)) return;
    entered.add(key);
    const derived = e.derived.find((d) => d.name === name)?.expr;
    if (derived) visit(at, derived);
    const body = e.functions.find((fn) => fn.name === name)?.body;
    if (body && "expr" in body) visit(at, body.expr);
    else if (body) for (const s of body.stmts) walkStmtExprsDeep(s, (x) => visit(at, x));
  };
  for (const e of exprs) visit(owner, e);
  return out;
}

/** The gates a caller has passed where `op` writes `field`: a merge-patch
 *  update runs the gate of a masked field only when the body carries it. */
const passedAt = (op: OperationIR, field: string): ReadonlySet<string> =>
  heldBy(
    op.statements.flatMap((s) =>
      s.kind === "requires" &&
      !(isMergePatchUpdate(op) && s.maskWriteOf !== undefined && s.maskWriteOf !== field)
        ? [s.expr]
        : [],
    ),
  );

/** The fields of the row `op` always gives a literal or what its caller sent,
 *  whatever they held: what they hid decides nothing any more. */
function overwritten(op: OperationIR, owner: string): Set<string> {
  if (isMergePatchUpdate(op)) return new Set();
  const writes = new Map<string, number>();
  for (const s of op.statements) {
    walkStmtsDeep(s, (n) => {
      if (n.kind !== "assign") return;
      const field = n.target.segments[0]!;
      writes.set(field, (writes.get(field) ?? 0) + 1);
    });
  }
  return new Set(
    op.statements.flatMap((s) =>
      s.kind === "assign" &&
      s.target.segments.length === 1 &&
      (s.value.kind === "literal" || (s.value.kind === "ref" && s.value.refKind === "param")) &&
      writes.get(s.target.segments[0]!) === 1
        ? [partMemberKey(owner, s.target.segments[0]!)]
        : [],
    ),
  );
}

/** `<Entity>.<field>` as `maskWriteOf` names it: a field of the root alone. */
const maskWriteKey = (agg: AggregateIR, key: string): string =>
  key.startsWith(`${agg.name}.`) ? key.slice(agg.name.length + 1) : key;

const keyOf = (r: MaskedRefusal): string => [r.unit, r.via, r.rule ?? ""].join(" ");

/** Every refusal of `ctx` a masked value decides for a caller it is hidden
 *  from, once per body, rule and field. */
export function maskedRefusals(ctx: BoundedContextIR): MaskedRefusals {
  const scope: BodyScope = maskScope(ctx);
  const found = new Map<string, MaskedRefusal>();
  const waived = new Map<ExprIR, readonly string[]>();
  const accept = (e: ExprIR, l: Label): void => {
    const vias = masked(l);
    if (vias.length > 0) waived.set(e, vias);
  };
  const add = (r: MaskedRefusal): void => {
    found.set(keyOf(r), r);
  };
  const entities = ctx.aggregates.flatMap((a) => [a, ...a.parts]);
  // An operation that refuses by itself is told of once, not by each body that
  // calls it.
  const called: { through: string; refusal: MaskedRefusal }[] = [];
  const addAt = (through: string, refusal: MaskedRefusal): void => {
    if (through === "") add(refusal);
    else called.push({ through, refusal });
  };

  const inEntity = (owner: string): FlowScope => ({
    memberLabel: (o, m) => scope.memberLabel(o ?? owner, m),
    functionOf: (o, n) => scope.functionOf(o ?? owner, n),
  });

  /** The masked fields that decide whether `rule` holds, for a caller who has
   *  passed `held`.  Its guard is checked for `principal`. */
  const decides = (
    rule: { guard?: ExprIR; expr: ExprIR },
    names: FlowScope,
    held: ReadonlySet<string>,
    principal: "caller" | "other",
  ): string[] => {
    const { guard, expr } = rule;
    const label = (e: ExprIR, passed: ReadonlySet<string>): string[] =>
      masked(conditionLabel(e, names, passed, accept, principal));
    if (!guard) return label(expr, held);
    const inside = principal === "caller" ? new Set([...held, ...heldBy([guard])]) : held;
    return [...new Set([...label(guard, held), ...label(expr, inside)])];
  };

  /** Judge the rules a save of `op` checks, for a caller who has passed `held`
   *  where it writes a field. */
  const save = (
    unit: string,
    agg: AggregateIR,
    op: OperationIR,
    principal: "caller" | "other",
    held: (field: string) => ReadonlySet<string>,
  ): void => {
    const on = agg.destroys.includes(op) ? "delete" : "update";
    const written = writtenFields(op, agg.name, agg.appliers ?? [], scope).map((w) =>
      partMemberKey(w.owner ?? agg.name, w.field),
    );
    const clear = principal === "caller" ? overwritten(op, agg.name) : new Set<string>();
    for (const rule of savedRules(agg)) {
      if (rule.on !== on) continue;
      const read = fieldsRead(agg, rule.owner.name, [
        ...(rule.guard ? [rule.guard] : []),
        rule.expr,
      ]);
      const breaks = rule.always ? [""] : written.filter((w) => read.has(w));
      for (const field of breaks) {
        const passed = held(maskWriteKey(agg, field));
        for (const via of decides(rule, inEntity(rule.owner.name), passed, principal)) {
          if (!clear.has(via)) add({ unit, via, rule: rule.source });
        }
      }
    }
  };
  const judge = (unit: string, body: RefusingBody): void => {
    // The called operation's own gates admitted the other principal.
    const forOther = (owner: string, name: string, held: ReadonlySet<string>): void => {
      const agg = ctx.aggregates.find((a) => a.name === owner);
      const op = agg?.operations.find((o) => o.name === name);
      if (agg && op) save(unit, agg, op, "other", () => held);
    };
    const built: RuleSinks["built"] = (owner, carried, through) => {
      const entity = entities.find((e) => e.name === owner);
      if (!entity) return;
      // A field nobody gave a hidden value holds what the caller sent.
      const row: FlowScope = {
        memberLabel: (o, m) =>
          o !== undefined && o !== owner
            ? NONE
            : (carried.get(m) ?? labelOf(entity.derived.find((d) => d.name === m)?.expr, row)),
        functionOf: (o, n) => scope.functionOf(o ?? owner, n),
      };
      for (const i of entity.invariants) {
        for (const via of decides(i, row, new Set(), "caller")) {
          addAt(through, { unit, via, rule: i.source });
        }
      }
    };
    for (const { through, decidedBy } of refusalLabels(body, scope, accept, { forOther, built })) {
      for (const via of masked(decidedBy)) {
        addAt(through, { unit, via });
      }
    }
  };

  for (const agg of ctx.aggregates) {
    const operations = agg.operations.filter((o) => o.visibility === "public");
    for (const op of [...operations, ...agg.destroys]) {
      const unit = `${agg.name}.${op.name}`;
      judge(unit, { operation: op, owner: agg.name });
      save(unit, agg, op, "caller", (field) => passedAt(op, field));
    }
  }
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) judge(h.name, { unit: h });
  for (const w of ctx.workflows) {
    for (const c of w.creates) {
      if (c.triggerKind === "command") judge(c.name ? `${w.name}.${c.name}` : w.name, { unit: c });
    }
  }
  // The nearest first: an operation told of here covers those that call it.
  const depth = (through: string): number => through.split(" ").length;
  for (const { through, refusal } of called.sort((a, b) => depth(a.through) - depth(b.through))) {
    const units = through.split(" ").map((key) => key.replace(/\(\)$/, ""));
    if (!units.some((unit) => found.has(keyOf({ ...refusal, unit })))) add(refusal);
  }
  return { found: [...found.values()], waived };
}
