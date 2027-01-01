// What the body that starts a record sets, and in what order: the canonical
// `create` of a state-stored aggregate, a `create` of an event-sourced one, and a
// starting `create` of a workflow.
//
// A required field that nothing else gives a value has none until the body assigns
// it: the new record holds a placeholder there.  So every path through the body must
// assign it, and nothing may read it first.  How the record is stored does not change
// that: an event-sourced body assigns through the `apply` of the events it emits.

import { typeKey } from "../stdlib/unions.js";
import type {
  AggregateIR,
  ApplyIR,
  CreateIR,
  ExprIR,
  OperationIR,
  StmtIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import { type CreateBodyHost, createBodyStatements } from "../util/op-gates.js";
import {
  walkExprChildren,
  walkStmtChildren,
  walkStmtExprsDeep,
  walkStmtsDeep,
  walkWorkflowStmtChildren,
} from "../util/walk.js";

/** The aggregate members a create body can reach. */
export type CreateBodyAggregate = CreateBodyHost &
  Pick<AggregateIR, "operations" | "functions" | "derived">;

export interface CreateBodyEffect {
  /** Fields some path through the body leaves unassigned. */
  unassigned: Set<string>;
  /** Fields the body may read before it assigns them. */
  readEarly: Set<string>;
  /** Fields the body stores into, on any path. */
  targets: Set<string>;
  /** The body calls an operation of the aggregate. */
  callsOperation: boolean;
  /** The events the body raises, on any path. */
  raised: Set<string>;
}

/** The members a starting body can reach. */
interface BodyHost extends Pick<CreateBodyAggregate, "operations" | "functions" | "derived"> {
  /** The folds an `emit` runs; none on a state-stored record. */
  readonly appliers: readonly ApplyIR[];
  /** The folds run once the body is done, so all of it reads the record as it started. */
  readonly foldsAfter?: boolean;
}

/** A statement of an aggregate's body or of a workflow's. */
type AnyStmt = StmtIR | WorkflowStmtIR;
/** Visits the expressions `s` itself holds. */
type OwnExprs<S extends AnyStmt> = (s: S, visit: (e: ExprIR) => void) => void;

const stmtExprs: OwnExprs<StmtIR> = walkStmtChildren;
const workflowExprs: OwnExprs<WorkflowStmtIR> = (s, expr) => walkWorkflowStmtChildren(s, { expr });

type VariantMatch = Extract<AnyStmt, { kind: "variant-match" }>;

/** Whether an arm of `m` runs for every value of its subject. */
function coversSubject(m: VariantMatch): boolean {
  const t = m.subjectType;
  const variants =
    t?.kind === "union"
      ? t.variants
      : t?.kind === "optional"
        ? [t.inner, { kind: "none" as const }]
        : [];
  const covered = new Set(m.arms.map((a) => typeKey(a.varType)));
  return variants.length > 0 && variants.every((v) => covered.has(typeKey(v)));
}

/** The member of the row `s` stores into, and whether it replaces what stands there.
 *  A write into a part stores into no member of the row: it reads the part. */
function storeOf(s: AnyStmt): { segments: readonly string[]; replaces: boolean } | undefined {
  if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") return undefined;
  return s.target.into ? undefined : { segments: s.target.segments, replaces: s.kind === "assign" };
}

/** The bodies a statement may run, one of them; an empty one where it may run none. */
function pathsOf<S extends AnyStmt>(s: S): (readonly S[])[] | undefined;
function pathsOf(s: AnyStmt): (readonly AnyStmt[])[] | undefined {
  if (s.kind === "if" || s.kind === "if-let") return [s.thenBody, s.elseBody ?? []];
  if (s.kind === "for-each") return [s.body, []];
  if (s.kind === "with-tenant" || s.kind === "with-user") return [s.body];
  if (s.kind !== "variant-match") return undefined;
  const arms = s.arms.map((a) => a.body);
  return s.elseBody || !coversSubject(s) ? [...arms, s.elseBody ?? []] : arms;
}

/** Whether `s` ends the body with an error, so that no record is stored. */
const abandons = (s: AnyStmt): boolean => s.kind === "fail" || s.kind === "not-found";

/** The parts of `e` that run whenever it does, and the paths of which it takes
 *  one; undefined where all its children run. */
function branchesOf(
  e: ExprIR,
): { always: readonly ExprIR[]; paths: readonly (readonly ExprIR[])[] } | undefined {
  switch (e.kind) {
    case "ternary":
      return { always: [e.cond], paths: [[e.then], [e.otherwise]] };
    case "coalesce":
      return { always: [e.left], paths: [[e.fallback], []] };
    case "binary":
      return e.op === "&&" || e.op === "||"
        ? { always: [e.left], paths: [[e.right], []] }
        : undefined;
    case "lambda":
      // A lambda may run for no element at all.
      return e.body ? { always: [], paths: [[e.body], []] } : undefined;
    case "match": {
      // A condition runs once every earlier one was false.
      const conds = e.arms.map((a) => a.cond);
      const paths = e.arms.map((a, i) => [...conds.slice(0, i + 1), a.value]);
      if (e.arms.length > 0 || e.otherwise) {
        paths.push([...conds, ...(e.otherwise ? [e.otherwise] : [])]);
      }
      return {
        always: e.subject ? [e.subject] : [],
        paths: [...paths, ...e.variantArms.map((a) => [a.value])],
      };
    }
    case "literal":
    case "this":
    case "id":
    case "ref":
    case "action-ref":
    case "modelText":
    case "member":
    case "method-call":
    case "call":
    case "new":
    case "object":
    case "list":
    case "authz-filter":
    case "exists":
    case "paren":
    case "unary":
    case "convert":
    case "duration":
    case "i18nFormat":
      return undefined;
    default: {
      const _exhaustive: never = e;
      return _exhaustive;
    }
  }
}

/** Whether `body` returns anywhere but in its last statement. */
function answersEarly(body: readonly StmtIR[]): boolean {
  let returns = 0;
  for (const top of body) walkStmtsDeep(top, (s) => (s.kind === "return" ? returns++ : 0));
  return returns > (body.at(-1)?.kind === "return" ? 1 : 0);
}

/** Runs `body` over `fields`, which hold no value of the body's yet, through every
 *  operation, function, derived value and fold of `host` it reaches. */
function bodyEffect<S extends AnyStmt>(
  host: BodyHost,
  body: readonly S[],
  exprsOf: OwnExprs<S>,
  fields: readonly string[],
): CreateBodyEffect {
  const raised = new Set<string>();
  const readEarly = new Set<string>();
  const targets = new Set<string>();
  let callsOperation = false;
  /** The members being run, so a recursive one is entered once. */
  const running = new Set<string>();

  const enter = (member: string, run: () => void): void => {
    if (running.has(member)) return;
    running.add(member);
    run();
    running.delete(member);
  };

  /** Runs member `name` of the host; answers whether it has one. */
  const call = (name: string, open: Set<string>): boolean => {
    const op = host.operations.find((o) => o.name === name);
    if (op) {
      callsOperation = true;
      enter(`operation ${name}`, () => {
        if (op.when) read(op.when, open);
        const after = run(op.statements, open, stmtExprs);
        // One that answers early may stop short of its later assignments.
        if (!answersEarly(op.statements)) settle(open, after);
      });
      return true;
    }
    const fn = host.functions.find((f) => f.name === name);
    if (!fn) return false;
    enter(`function ${name}`, () => {
      if ("expr" in fn.body) read(fn.body.expr, open);
      else run(fn.body.stmts, open, stmtExprs);
    });
    return true;
  };

  /** Narrows `open` to `after`, in place. */
  const settle = (open: Set<string>, after: ReadonlySet<string>): void => {
    for (const f of [...open]) if (!after.has(f)) open.delete(f);
  };

  const read = (e: ExprIR, open: Set<string>): void => {
    if (e.kind === "ref" && e.refKind === "this-prop" && open.has(e.name)) readEarly.add(e.name);
    // The whole row, handed on: whoever gets it may read any field.
    if (e.kind === "this") for (const f of open) readEarly.add(f);
    const ownMember = e.kind === "method-call" && e.receiver.kind === "this";
    const branches = branchesOf(e);
    if (branches) {
      for (const c of branches.always) read(c, open);
      const after = branches.paths.map((path) => {
        const left = new Set(open);
        for (const c of path) read(c, left);
        return left;
      });
      if (after.length > 0) settle(open, new Set(after.flatMap((left) => [...left])));
    } else {
      walkExprChildren(e, {
        expr: (c) => {
          if (!(ownMember && c === e.receiver)) read(c, open);
        },
        // A lambda may run for no element at all.
        stmt: (s) => void run([s], open, stmtExprs),
      });
    }
    if (e.kind === "ref" && e.refKind === "this-derived") {
      const derived = host.derived.find((d) => d.name === e.name);
      if (derived) enter(`derived ${e.name}`, () => read(derived.expr, open));
    }
    if (
      e.kind === "call" &&
      (e.callKind === "function" ||
        e.callKind === "workflow-fn" ||
        e.callKind === "private-operation")
    ) {
      call(e.name, open);
    }
    if (ownMember && !call(e.member, open)) for (const f of open) readEarly.add(f);
  };

  /** Folds event `name` onto the record. */
  const fold = (name: string, open: Set<string>): void => {
    raised.add(name);
    const applier = host.appliers.find((a) => a.event === name);
    if (!applier) return;
    enter(`apply ${name}`, () => settle(open, run(applier.statements, open, stmtExprs)));
  };

  /** Runs `body` with `before` still unset; answers what is unset after it. */
  function run<T extends AnyStmt>(
    body: readonly T[],
    before: ReadonlySet<string>,
    exprsOf: OwnExprs<T>,
    late = false,
  ): Set<string> {
    let open = new Set(before);
    for (const s of body) {
      exprsOf(s, (e) => read(e, late ? new Set(fields) : open));
      if (abandons(s)) return new Set();
      if (s.kind === "call") call(s.name, open);
      if (s.kind === "emit") fold(s.eventName, open);
      const store = storeOf(s);
      if (store) {
        const [field, ...inner] = store.segments;
        targets.add(field!);
        if (store.replaces && inner.length === 0) open.delete(field!);
        else if (open.has(field!)) readEarly.add(field!);
      }
      const paths = pathsOf<T>(s);
      if (paths) {
        const at = open;
        open = new Set(paths.flatMap((b) => [...run(b, at, exprsOf, late)]));
      }
    }
    return open;
  }

  const unassigned = run(body, new Set(fields), exprsOf, host.foldsAfter);
  return { unassigned, readEarly, targets, callsOperation, raised };
}

/** What the create body of a state-stored aggregate does to `fields`. */
export function createBodyEffect(
  agg: CreateBodyAggregate,
  fields: Iterable<string>,
): CreateBodyEffect {
  return bodyEffect({ ...hostOf(agg), appliers: [] }, createBodyStatements(agg), stmtExprs, [
    ...fields,
  ]);
}

const hostOf = (agg: Pick<AggregateIR, "operations" | "functions" | "derived">) => ({
  operations: agg.operations,
  functions: agg.functions,
  derived: agg.derived,
});

/** What each `create` of an event-sourced aggregate does to `fields`.  An `emit` folds
 *  its event at once, so the statement behind it reads what the `apply` assigned. */
export function eventLogCreateEffects(
  agg: Pick<AggregateIR, "operations" | "functions" | "derived" | "creates" | "appliers">,
  fields: readonly string[],
): { create: OperationIR; effect: CreateBodyEffect }[] {
  const host = { ...hostOf(agg), appliers: agg.appliers ?? [] };
  return agg.creates.map((create) => ({
    create,
    effect: bodyEffect(host, create.statements, stmtExprs, fields),
  }));
}

/** What each `create` of a workflow does to `fields` of its state.  An event-sourced
 *  one stores the events its body emits and folds them on the next load. */
export function workflowCreateEffects(
  wf: Pick<WorkflowIR, "creates" | "functions" | "appliers" | "eventSourced">,
  fields: readonly string[],
): { create: CreateIR; effect: CreateBodyEffect }[] {
  const host: BodyHost = {
    operations: [],
    functions: wf.functions ?? [],
    derived: [],
    appliers: wf.eventSourced ? wf.appliers : [],
    foldsAfter: wf.eventSourced,
  };
  return wf.creates.map((create) => ({
    create,
    effect: bodyEffect(host, create.statements, workflowExprs, fields),
  }));
}

/** Whether the create body calls an operation of the aggregate. */
export function createBodyCallsOperation(agg: CreateBodyAggregate): boolean {
  return createBodyEffect(agg, []).callsOperation;
}

/** The params the create reads, in its gates or its body, a restatement
 *  (`name := name`) included. */
export function createReadParams(agg: CreateBodyHost): Set<string> {
  const out = new Set<string>();
  for (const s of canonicalCreate(agg)?.statements ?? []) {
    walkStmtExprsDeep(s, (e) => {
      if (e.kind === "ref" && e.refKind === "param") out.add(e.name);
    });
  }
  return out;
}

/** The fields of `inputs` whose request value the body throws away: it assigns
 *  them on every path, and neither it nor a gate reads what the caller sent. */
export function overwrittenInputs(agg: CreateBodyAggregate, inputs: readonly string[]): string[] {
  const { unassigned, readEarly } = createBodyEffect(agg, inputs);
  const read = createReadParams(agg);
  return inputs.filter((f) => !unassigned.has(f) && !readEarly.has(f) && !read.has(f));
}
