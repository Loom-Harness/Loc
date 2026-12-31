// What a state-based canonical `create` body sets, and in what order.
//
// A required field the parameter list leaves out has no value until the body
// assigns it: the factory builds the row with a placeholder there.  So every
// path through the body must assign it, and nothing may read it first.

import { typeKey } from "../stdlib/unions.js";
import type { AggregateIR, ExprIR, StmtIR } from "../types/loom-ir.js";
import { canonicalCreate } from "../util/canonical-lifecycle.js";
import { type CreateBodyHost, createBodyStatements } from "../util/op-gates.js";
import {
  walkExprChildren,
  walkStmtChildren,
  walkStmtExprsDeep,
  walkStmtsDeep,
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
}

type VariantMatch = Extract<StmtIR, { kind: "variant-match" }>;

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
function storeOf(s: StmtIR): { segments: readonly string[]; replaces: boolean } | undefined {
  if (s.kind !== "assign" && s.kind !== "add" && s.kind !== "remove") return undefined;
  return s.target.into ? undefined : { segments: s.target.segments, replaces: s.kind === "assign" };
}

/** The bodies a branching statement may run, one of them; an empty one where it
 *  may run none. */
function pathsOf(s: StmtIR): (readonly StmtIR[])[] | undefined {
  if (s.kind === "if") return [s.thenBody, s.elseBody ?? []];
  if (s.kind === "for-each") return [s.body, []];
  if (s.kind !== "variant-match") return undefined;
  const arms = s.arms.map((a) => a.body);
  return s.elseBody || !coversSubject(s) ? [...arms, s.elseBody ?? []] : arms;
}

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

/** Runs the create body over `fields`, which hold no value of the body's yet,
 *  through every operation, function and derived value it reaches. */
export function createBodyEffect(
  agg: CreateBodyAggregate,
  fields: Iterable<string>,
): CreateBodyEffect {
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

  /** Runs member `name` of the aggregate; answers whether it has one. */
  const call = (name: string, open: Set<string>): boolean => {
    const op = agg.operations.find((o) => o.name === name);
    if (op) {
      callsOperation = true;
      enter(`operation ${name}`, () => {
        if (op.when) read(op.when, open);
        const after = run(op.statements, open);
        // One that answers early may stop short of its later assignments.
        if (!answersEarly(op.statements)) settle(open, after);
      });
      return true;
    }
    const fn = agg.functions.find((f) => f.name === name);
    if (!fn) return false;
    enter(`function ${name}`, () => {
      if ("expr" in fn.body) read(fn.body.expr, open);
      else run(fn.body.stmts, open);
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
        stmt: (s) => void run([s], open),
      });
    }
    if (e.kind === "ref" && e.refKind === "this-derived") {
      const derived = agg.derived.find((d) => d.name === e.name);
      if (derived) enter(`derived ${e.name}`, () => read(derived.expr, open));
    }
    if (e.kind === "call" && (e.callKind === "function" || e.callKind === "private-operation")) {
      call(e.name, open);
    }
    if (ownMember && !call(e.member, open)) for (const f of open) readEarly.add(f);
  };

  /** Runs `body` with `before` still unset; answers what is unset after it. */
  function run(body: readonly StmtIR[], before: ReadonlySet<string>): Set<string> {
    let open = new Set(before);
    for (const s of body) {
      walkStmtChildren(s, (e) => read(e, open));
      if (s.kind === "call") call(s.name, open);
      const store = storeOf(s);
      if (store) {
        const [field, ...inner] = store.segments;
        targets.add(field!);
        if (store.replaces && inner.length === 0) open.delete(field!);
        else if (open.has(field!)) readEarly.add(field!);
      }
      const paths = pathsOf(s);
      if (paths) {
        const at = open;
        open = new Set(paths.flatMap((b) => [...run(b, at)]));
      }
    }
    return open;
  }

  const unassigned = run(createBodyStatements(agg), new Set(fields));
  return { unassigned, readEarly, targets, callsOperation };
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
