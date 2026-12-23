// The label flow of a `mask unless` field: which masked members a value was
// computed from.
//
// A value's label is the set of masked members it carries.  It flows through
// every operator (`pay > 100` is as hidden as `pay`), through a `let`, and
// through a call: a called `function` is entered with the caller's labels on
// its parameters, so its result carries what its body reads of the row and
// what the arguments carried into it.  A branch on a labelled value labels the
// result, since `pay > 100 ? "high" : "low"` answers the comparison.
//
// Nothing is stored on the IR (Derive, don't stamp): a label is computed where
// it is asked for.  `mask-taint.ts` turns the members of a label into the
// predicate a caller must satisfy.
//
// Both switches are exhaustive: a new expression or statement kind does not
// compile until it says how a label passes through it.

import type { ExprIR, FunctionIR, StmtIR, TypeIR } from "../types/loom-ir.js";
import { walkExprChildren, walkStmtDeep } from "../util/walk.js";

/** Masked member keys in first-read order: `salary` for a member of the entity
 *  the expression belongs to, `<Part>.<member>` for a contained part's. */
export type Label = ReadonlySet<string>;

/** What an expression's names resolve against. */
export interface FlowScope {
  /** Every masked member key a read may hit. */
  masked: ReadonlySet<string>;
  /** The `function`s of the entity itself (no argument) or of a named part. */
  functionsOf: (part?: string) => readonly FunctionIR[];
  /** The labels body-local names carry. */
  locals?: ReadonlyMap<string, Label>;
}

/** The key a contained part's masked member is tracked under: the part name
 *  qualifies it, so it never collides with a root member name. */
export function partMemberKey(part: string, member: string): string {
  return `${part}.${member}`;
}

/** The entity `t` names, through any optional. */
export function entityNameOf(t: TypeIR | undefined): string | undefined {
  let cur = t;
  while (cur?.kind === "optional") cur = cur.inner;
  return cur?.kind === "entity" ? cur.name : undefined;
}

interface Frame extends FlowScope {
  /** The part whose `function` body is being read; undefined on the entity. */
  part?: string;
  locals: ReadonlyMap<string, Label>;
  /** The functions being entered, so a recursive one ends. */
  entered: ReadonlySet<string>;
}

/** The label of `e`: every masked member its value was computed from. */
export function labelOf(e: ExprIR | undefined, scope: FlowScope): Label {
  if (!e) return new Set();
  return exprLabel(e, { ...scope, locals: scope.locals ?? new Map(), entered: new Set() });
}

function union(...labels: Label[]): Set<string> {
  const out = new Set<string>();
  for (const l of labels) for (const k of l) out.add(k);
  return out;
}

function withLocal(f: Frame, name: string, label: Label): Frame {
  return { ...f, locals: new Map(f.locals).set(name, label) };
}

/** The label of member `name` read off the entity the frame's body belongs to. */
function ownMember(f: Frame, name: string): Label {
  const key = f.part === undefined ? name : partMemberKey(f.part, name);
  return f.masked.has(key) ? new Set([key]) : new Set();
}

/** The label a call answers: its body's, with the arguments' labels on the
 *  parameters.  A function that is not declared here, or is being entered
 *  already, answers what its arguments carry. */
function callLabel(
  f: Frame,
  part: string | undefined,
  name: string,
  args: readonly Label[],
  argNames: readonly (string | undefined)[] | undefined,
): Label {
  const key = `${part ?? ""}.${name}`;
  const fn = f.functionsOf(part).find((x) => x.name === name);
  if (!fn || f.entered.has(key)) return union(...args);
  const locals = new Map<string, Label>();
  fn.params.forEach((p, i) => {
    const named = argNames?.indexOf(p.name) ?? -1;
    const arg = args[named >= 0 ? named : i];
    if (arg) locals.set(p.name, arg);
  });
  const { part: _caller, ...rest } = f;
  const inner: Frame = {
    ...rest,
    ...(part === undefined ? {} : { part }),
    locals,
    entered: new Set([...f.entered, key]),
  };
  return "expr" in fn.body ? exprLabel(fn.body.expr, inner) : blockLabel(fn.body.stmts, inner);
}

function exprLabel(e: ExprIR, f: Frame): Label {
  switch (e.kind) {
    case "ref":
      switch (e.refKind) {
        case "this-prop":
        case "this-vo-prop":
        case "this-derived":
          return ownMember(f, e.name);
        case "param":
        case "let":
        case "lambda":
        case "match-binding":
          return f.locals.get(e.name) ?? new Set();
        default:
          return new Set();
      }
    case "member": {
      if (e.receiver.kind === "this") return ownMember(f, e.member);
      const part = entityNameOf(e.receiverType);
      const key = part === undefined ? undefined : partMemberKey(part, e.member);
      return union(
        key !== undefined && f.masked.has(key) ? new Set([key]) : new Set(),
        exprLabel(e.receiver, f),
      );
    }
    case "method-call": {
      const receiver = exprLabel(e.receiver, f);
      // A lambda's parameter is an element of the receiver.
      const args = e.args.map((a) =>
        a.kind === "lambda" ? exprLabel(a, withLocal(f, a.param, receiver)) : exprLabel(a, f),
      );
      if (e.receiver.kind === "this") return callLabel(f, f.part, e.member, args, e.argNames);
      const part = e.isCollectionOp ? undefined : entityNameOf(e.receiverType);
      return union(
        receiver,
        part === undefined ? union(...args) : callLabel(f, part, e.member, args, e.argNames),
      );
    }
    case "call": {
      const args = e.args.map((a) => exprLabel(a, f));
      return e.callKind === "function"
        ? callLabel(f, f.part, e.name, args, e.argNames)
        : union(...args);
    }
    case "lambda":
      return e.body ? exprLabel(e.body, f) : blockLabel(e.block ?? [], f);
    case "match": {
      const subject = e.subject ? exprLabel(e.subject, f) : new Set<string>();
      return union(
        subject,
        ...e.arms.flatMap((a) => [exprLabel(a.cond, f), exprLabel(a.value, f)]),
        ...e.variantArms.map((a) =>
          exprLabel(a.value, a.binding ? withLocal(f, a.binding, subject) : f),
        ),
        ...(e.otherwise ? [exprLabel(e.otherwise, f)] : []),
      );
    }
    // The value mixes every child's.
    case "literal":
    case "this":
    case "id":
    case "action-ref":
    case "modelText":
    case "authz-filter":
    case "new":
    case "object":
    case "list":
    case "exists":
    case "paren":
    case "unary":
    case "binary":
    case "ternary":
    case "coalesce":
    case "convert":
    case "duration":
    case "i18nFormat": {
      const parts: Label[] = [];
      walkExprChildren(e, { expr: (c) => parts.push(exprLabel(c, f)) });
      return union(...parts);
    }
    default: {
      const unhandled: never = e;
      return unhandled;
    }
  }
}

const returns = (stmts: readonly StmtIR[]): boolean => {
  let hit = false;
  for (const s of stmts) {
    walkStmtDeep(s, (n) => {
      if (n.kind === "return") hit = true;
    });
  }
  return hit;
};

/** The label of what a statement block returns.  A branch that returns labels
 *  the result with its condition: which `return` ran answers the condition. */
function blockLabel(stmts: readonly StmtIR[], outer: Frame): Label {
  let f = outer;
  const out = new Set<string>();
  const add = (l: Label): void => {
    for (const k of l) out.add(k);
  };
  for (const s of stmts) {
    switch (s.kind) {
      case "let":
        f = withLocal(f, s.name, exprLabel(s.expr, f));
        break;
      case "return":
        add(exprLabel(s.value, f));
        break;
      case "if": {
        const bodies = [s.thenBody, s.elseBody ?? []];
        if (bodies.some(returns)) add(exprLabel(s.cond, f));
        for (const b of bodies) add(blockLabel(b, f));
        break;
      }
      case "variant-match": {
        const subject = exprLabel(s.subject, f);
        if ([...s.arms.map((a) => a.body), s.elseBody ?? []].some(returns)) add(subject);
        for (const a of s.arms) {
          add(blockLabel(a.body, a.binding ? withLocal(f, a.binding, subject) : f));
        }
        add(blockLabel(s.elseBody ?? [], f));
        break;
      }
      // Nothing of these reaches the returned value.
      case "precondition":
      case "requires":
      case "assign":
      case "add":
      case "remove":
      case "emit":
      case "append":
      case "call":
      case "expression":
        break;
      default: {
        const unhandled: never = s;
        return unhandled;
      }
    }
  }
  return out;
}
