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
//     value object built there, `.first` of rows a masked value selected, a row
//     or a part `get` finds by one (`refusalLabels`, the label flow's);
//   - a rule of the entity refuses the save: an `invariant` or a save-time
//     `precondition`.  An operation can break it by writing something the rule
//     reads, a stamped field included; one that reads the clock or the caller
//     can fail on any save.
//
// A new row is judged only for a value the body took from another row; the rest
// whoever creates it chose.  A `secret` in a rule is not judged: comparing it there is
// how it is used, and `loom.mask-flow#secret-result` says so.  One that a row or a part
// is found by is.
//
// What stays possible is listed in docs/auth.md, "What a mask does not
// promise".

import { ROW_VERSION_FIELD } from "../../util/row-version.js";
import {
  type BodyScope,
  conditionLabel,
  type FlowScope,
  heldBy,
  heldWrites,
  hiddenMember,
  type Label,
  labelOf,
  NOBODY,
  partMemberKey,
  type RefusingBody,
  type RuleSinks,
  refusalLabels,
  revealsToNobody,
  type SentFrom,
  writeSites,
  writtenFields,
} from "../enrich/mask-flow.js";
import { partNames } from "../enrich/mask-gates.js";
import { conditionKeys, unaskedClaims } from "../enrich/mask-held.js";
import type {
  AggregateIR,
  BoundedContextIR,
  EntityPartIR,
  ExprIR,
  OperationIR,
  StmtIR,
} from "../types/loom-ir.js";
import { loweredAggregate } from "../types/lowered.js";
import { branchesContain } from "../util/if-normal-form.js";
import { isMergePatchUpdate } from "../util/merge-patch.js";
import { maskWritePresenceParam } from "../util/op-gates.js";
import type { ClaimReading } from "../util/row-scope.js";
import { stampEventsFor } from "../util/stamped-fields.js";
import { walkExprDeep, walkStmtExprsDeep } from "../util/walk.js";
import { maskScope } from "./mask-scope.js";
import { observersAt } from "./observers.js";
import { sentHandler } from "./route-handler.js";
import { startHandler, workflowStartFor } from "./workflow-start.js";

/** One masked value a refusal is decided by. */
export interface MaskedRefusal {
  /** The body that refuses, or whose write a rule refuses. */
  unit: string;
  /** `<Entity>.<member>` of the masked field. */
  via: string;
  /** The rule of the entity, as written; absent where the body refuses. */
  rule?: string;
  /** The claims the mask asks for besides its text (`unaskedClaims`). */
  unasked?: readonly string[];
  /** The field is a `secret`, and the body finds a row or a part by it. */
  secretKey?: true;
}

export interface MaskedRefusals {
  found: MaskedRefusal[];
  /** Every `exposed(…)` a refusal is decided by, with what it accepts. */
  waived: ReadonlyMap<ExprIR, readonly string[]>;
  /** What the requests of the context save for another principal than their caller. */
  forOthers: SavedForOther[];
}

/** A save a request makes for another principal than its caller. */
export interface SavedForOther {
  /** The handler or the workflow start the caller runs. */
  unit: string;
  aggregate: AggregateIR;
  in: BoundedContextIR;
  /** The operation called; absent where the row is created. */
  op?: OperationIR;
  /** The gates the caller itself has passed. */
  held: ReadonlySet<string>;
}

const NONE: Label = new Map();

const secrets = (l: Label): string[] =>
  [...l].filter(([, m]) => revealsToNobody(m.unless)).map(([via]) => via);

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
    ...[agg, ...agg.parts].flatMap((owner): SavedRule[] =>
      owner.invariants.map((i) => ({
        owner,
        source: i.source,
        ...(i.guard ? { guard: i.guard } : {}),
        expr: i.expr,
        always: false,
        on: "update",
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

/** What a rule of `owner` reads, through a `derived` and a `function` too. */
interface RuleReads {
  /** The fields, as `partMemberKey` names them. */
  fields: ReadonlySet<string>;
  /** Something that changes without a write of the row. */
  ambient: boolean;
}

const isAmbient = (e: ExprIR): boolean =>
  (e.kind === "literal" && e.lit === "now") ||
  (e.kind === "ref" && e.refKind === "current-user") ||
  e.kind === "exists";

/** The rule read by the label flow, with every member hidden under its own name: what
 *  its outcome carries is what it reads. */
function readsOf(scope: BodyScope, owner: string, exprs: readonly ExprIR[]): RuleReads {
  let ambient = false;
  const look = (e: ExprIR): void =>
    walkExprDeep(e, (n) => {
      ambient ||= isAmbient(n);
    });
  const reading: FlowScope = {
    // `exposed(…)` accepts that a value is seen; the rule reads it all the same.
    unwaived: true,
    memberLabel: (o, member) => new Map([hiddenMember(o ?? owner, member, NOBODY)]),
    functionOf(o, name) {
      const fn = scope.functionOf(o ?? owner, name);
      if (fn && "expr" in fn.body) look(fn.body.expr);
      else if (fn)
        for (const s of (fn.body as { stmts: StmtIR[] }).stmts) walkStmtExprsDeep(s, look);
      return fn;
    },
    derivedOf(o, member) {
      const derived = scope.derivedOf?.(o ?? owner, member);
      if (derived) look(derived);
      return derived;
    },
  };
  exprs.forEach(look);
  return { fields: new Set(exprs.flatMap((e) => [...labelOf(e, reading).keys()])), ambient };
}

/** The gates a caller has passed where `op` writes `field`: one that runs only when the
 *  request carries another field says nothing here (`maskWritePresenceParam`). */
const passedAt = (
  op: OperationIR,
  field: string,
  claims: ClaimReading | undefined,
): ReadonlySet<string> =>
  heldBy(
    op.statements.flatMap((s) =>
      s.kind === "requires" && (maskWritePresenceParam(op, s) ?? field) === field ? [s.expr] : [],
    ),
    claims,
  );

/** The fields of the row `op` always gives a literal or what its caller sent,
 *  whatever they held: what they hid decides nothing any more.  That is the one place
 *  the field is written, by the operation, a body it calls, a fold or a stamp. */
function overwritten(agg: AggregateIR, op: OperationIR, scope: BodyScope): Set<string> {
  if (isMergePatchUpdate(op)) return new Set();
  const sites = writeSites(op, agg.name, agg.appliers ?? [], { ...scope, ...partNames(agg) });
  if (!sites) return new Set();
  const stamped = new Set(stampedFields(agg));
  // Nothing past a statement that may end the body is sure to run.
  const returns = op.statements.findIndex((s) => branchesContain(s, (n) => n.kind === "return"));
  const sure = returns < 0 ? op.statements : op.statements.slice(0, returns);
  return new Set(
    sure.flatMap((s) => {
      if (s.kind !== "assign" || s.target.segments.length !== 1 || s.target.into) return [];
      const field = partMemberKey(agg.name, s.target.segments[0]!);
      const given =
        s.value.kind === "literal" || (s.value.kind === "ref" && s.value.refKind === "param");
      const [site, ...others] = sites.get(field) ?? [];
      const only = site?.stmt === s && site.at === undefined && others.length === 0;
      return given && only && !stamped.has(field) ? [field] : [];
    }),
  );
}

/** The fields every save of a stored row stamps. */
function stampedFields(agg: AggregateIR): string[] {
  const events = stampEventsFor("update");
  return agg.contextStamps
    .filter((s) => events.includes(s.event))
    .flatMap((s) => s.assignments.map((a) => partMemberKey(agg.name, a.field)));
}

/** What a save of `op` writes: what the operation does, and what every save of
 *  the row does after it. */
function savedFields(agg: AggregateIR, op: OperationIR, scope: BodyScope): string[] {
  const own = writtenFields(op, agg.name, agg.appliers ?? [], {
    ...scope,
    ...partNames(agg),
  });
  return [
    ...own.map((w) => partMemberKey(w.owner ?? agg.name, w.field)),
    ...stampedFields(agg),
    partMemberKey(agg.name, ROW_VERSION_FIELD),
  ];
}

/** The same writes, each with the gates and the conditions its caller has passed there. */
export function heldSaves(
  agg: AggregateIR,
  op: OperationIR,
  scope: BodyScope,
): { field: string; held: ReadonlySet<string> }[] {
  const names = { ...scope, ...partNames(agg) };
  const own = heldWrites(op, agg.name, agg.appliers ?? [], names).map(({ owner, field, held }) => ({
    field: maskWriteKey(agg, partMemberKey(owner ?? agg.name, field)),
    held,
  }));
  const after = stampedFields(agg).map((f) => ({
    field: maskWriteKey(agg, f),
    held: new Set<string>(),
  }));
  return [...own, ...after].map(({ field, held }) => ({
    field,
    held: new Set([...held, ...passedAt(op, field, scope.claims)]),
  }));
}

/** `<Entity>.<field>` as `maskWriteOf` names it: a field of the root alone. */
const maskWriteKey = (agg: AggregateIR, key: string): string =>
  key.startsWith(`${agg.name}.`) ? key.slice(agg.name.length + 1) : key;

const keyOf = (r: MaskedRefusal): string => [r.unit, r.via, r.rule ?? ""].join(" ");

/** Every refusal of `ctx` a masked value decides for a caller it is hidden
 *  from, once per body, rule and field. */
export function maskedRefusals(
  ctx: BoundedContextIR,
  contexts: readonly BoundedContextIR[],
  claims: ClaimReading,
): MaskedRefusals {
  const scopes = new Map<BoundedContextIR, BodyScope>();
  const scopeOf = (c: BoundedContextIR): BodyScope => {
    const known = scopes.get(c) ?? maskScope(c, contexts, { claims });
    scopes.set(c, known);
    return known;
  };
  const found = new Map<string, MaskedRefusal>();
  const unasked = new Map<string, readonly string[]>();
  const masked = (l: Label): string[] =>
    [...l].flatMap(([via, m]) => {
      if (revealsToNobody(m.unless)) return [];
      unasked.set(via, unaskedClaims(m.unless, claims));
      return [via];
    });
  const waived = new Map<ExprIR, readonly string[]>();
  const forOthers: SavedForOther[] = [];
  const accept = (e: ExprIR, l: Label): void => {
    const vias = masked(l);
    if (vias.length > 0) waived.set(e, vias);
  };
  const add = (r: MaskedRefusal): void => {
    found.set(keyOf(r), { ...r, unasked: unasked.get(r.via) ?? [] });
  };
  // An operation that refuses by itself is told of once, not by each body that
  // calls it.
  const called: { through: string; refusal: MaskedRefusal }[] = [];
  const addAt = (through: string, refusal: MaskedRefusal): void => {
    if (through === "") add(refusal);
    else called.push({ through, refusal });
  };

  const inEntity = (scope: BodyScope, owner: string): FlowScope => ({
    memberLabel: (o, m) => scope.memberLabel(o ?? owner, m),
    functionOf: (o, n) => scope.functionOf(o ?? owner, n),
    derivedOf: (o, n) => scope.derivedOf?.(o ?? owner, n),
    ...(scope.insideOf ? { insideOf: scope.insideOf } : {}),
    claims,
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
      masked(conditionLabel(e, names, passed, accept, { judges: principal, as: "condition" }));
    if (!guard) return label(expr, held);
    const inside =
      principal === "caller" ? new Set([...held, ...conditionKeys(guard, claims)]) : held;
    return [...new Set([...label(guard, held), ...label(expr, inside)])];
  };

  /** Judge the rules a save of `op`, in `at`, checks, for a caller who has
   *  passed `held` where it writes a field. */
  const save = (
    unit: string,
    at: BoundedContextIR,
    agg: AggregateIR,
    op: OperationIR,
    principal: "caller" | "other",
    held: (field: string) => ReadonlySet<string>,
  ): void => {
    const scope = scopeOf(at);
    const on = agg.destroys.includes(op) ? "delete" : "update";
    const written = savedFields(agg, op, scope);
    const clear = principal === "caller" ? overwritten(agg, op, scope) : new Set<string>();
    for (const rule of savedRules(agg)) {
      if (rule.on !== on) continue;
      const names = [...(rule.guard ? [rule.guard] : []), rule.expr];
      const { fields, ambient } = readsOf(scope, rule.owner.name, names);
      const breaks = rule.always || ambient ? [""] : [];
      for (const field of [...breaks, ...written.filter((w) => fields.has(w))]) {
        const passed = held(maskWriteKey(agg, field));
        for (const via of decides(rule, inEntity(scope, rule.owner.name), passed, principal)) {
          if (!clear.has(via)) add({ unit, via, rule: rule.source });
        }
      }
    }
    // A row an observer appends is refused with the save.
    for (const o of observersAt(agg, on)) {
      const statements: StmtIR[] = o.guard
        ? [{ kind: "if", cond: o.guard, thenBody: o.body }]
        : o.body;
      const observer: OperationIR = { ...op, statements, when: undefined };
      const from = {
        held: held(""),
        other: principal === "other",
        decidedBy: NONE,
        fields: new Map<string, Label>(),
      };
      judge(unit, at, { operation: observer, owner: agg.name }, { from, through: [] });
    }
  };

  /** Judge `body` of `at`: a request's own, or one that `reached` it. */
  const judge = (
    unit: string,
    at: BoundedContextIR,
    body: RefusingBody,
    reached: { from?: SentFrom; through: readonly string[] } = { through: [] },
  ): void => {
    const scope = scopeOf(at);
    const inside = (through: string): string =>
      [...reached.through, ...(through === "" ? [] : [through])].join(" ");
    const rules: RuleSinks = {
      // The called operation's own gates admitted the other principal.
      forOther(owner, name, held) {
        const agg = at.aggregates.find((a) => a.name === owner);
        if (!agg) return;
        const op = name === undefined ? undefined : scope.operationOf(owner, name);
        if (op || name === undefined)
          forOthers.push({ unit, aggregate: agg, in: at, ...(op ? { op } : {}), held });
        if (op) save(unit, at, agg, op, "other", () => held);
      },
      sent(context, record, from) {
        const target = contexts.find((c) => c.name === context);
        const start = target && workflowStartFor(target, record);
        const handler =
          target && (start ? startHandler(start) : sentHandler(target, record)?.handler);
        const key = `${handler?.name}()`;
        if (!target || !handler || reached.through.includes(key)) return;
        judge(unit, target, { unit: handler }, { from, through: [...reached.through, key] });
      },
      built(owner, carried, through) {
        const entity = at.aggregates.flatMap((a) => [a, ...a.parts]).find((e) => e.name === owner);
        if (!entity) return;
        // A field nobody gave a hidden value holds what the caller sent.
        const row: FlowScope = {
          memberLabel: (o, m) =>
            o !== undefined && o !== owner
              ? NONE
              : (carried.get(m) ?? labelOf(entity.derived.find((d) => d.name === m)?.expr, row)),
          functionOf: (o, n) => scope.functionOf(o ?? owner, n),
          claims,
        };
        for (const i of entity.invariants) {
          for (const via of decides(i, row, new Set(), "caller")) {
            addAt(inside(through), { unit, via, rule: i.source });
          }
        }
      },
    };
    for (const r of refusalLabels(body, scope, accept, rules, reached.from)) {
      const through = inside(r.through);
      for (const via of masked(r.decidedBy)) addAt(through, { unit, via });
      for (const via of secrets(r.sought)) addAt(through, { unit, via, secretKey: true });
    }
  };

  for (const agg of ctx.aggregates) {
    const operations = agg.operations.filter((o) => o.visibility !== "private");
    for (const op of [...operations, ...agg.destroys]) {
      const unit = `${agg.name}.${op.name}`;
      judge(unit, ctx, { operation: op, owner: agg.name });
      save(unit, ctx, agg, op, "caller", (field) => passedAt(op, field, claims));
    }
  }
  for (const h of [...ctx.commandHandlers, ...ctx.queryHandlers]) judge(h.name, ctx, { unit: h });
  for (const w of ctx.workflows) {
    for (const c of w.creates) {
      if (c.triggerKind !== "command") continue;
      judge(c.name ? `${w.name}.${c.name}` : w.name, ctx, { unit: c });
    }
  }
  // The nearest first: an operation told of here covers those that call it.
  const depth = (through: string): number => through.split(" ").length;
  for (const { through, refusal } of called.sort((a, b) => depth(a.through) - depth(b.through))) {
    const units = through.split(" ").map((key) => key.replace(/\(\)$/, ""));
    if (!units.some((unit) => found.has(keyOf({ ...refusal, unit })))) add(refusal);
  }
  return { found: [...found.values()], waived, forOthers };
}
