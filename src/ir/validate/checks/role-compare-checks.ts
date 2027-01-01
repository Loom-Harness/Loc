// `loom.role-unknown` on a string that reaches a compare with the caller's role through a
// parameter or a local: `policy Is(r: string): bool = currentUser.role == r` called as
// `Is("boss")`.  The string written beside the role itself is refused where it stands
// (`src/language/validators/roles.ts`).
//
// Each body is read as the pairs of values it compares.  A callable's pairs name its
// parameters, and a call puts the arguments in their place, so a compare is followed
// through functions, called operations and domain services at any depth.

import { diagMessage } from "../../../diagnostics/messages.js";
import { PRINCIPAL_ROLE } from "../../../util/principal.js";
import type { ExprIR, LoomModel, ParamIR, StmtIR, WorkflowStmtIR } from "../../types/loom-ir.js";
import { type Body, eachBody } from "../../util/bodies.js";
import { calledKey, isOpCallExpr, isOpCallStmt } from "../../util/operation-calls.js";
import { catalogueRoleNames } from "../../util/role-names.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkStmtsDeep,
  walkWorkflowStmtExprsDeep,
  walkWorkflowStmtsDeep,
} from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** What a compared value may be: the caller's role, a string, or a parameter. */
type Source = { is: "role" } | { is: "string"; value: string } | { is: "param"; name: string };
type Pair = readonly [Source, Source];

interface Read {
  params: readonly ParamIR[];
  exprs: readonly ExprIR[];
  /** The locals one `let` alone binds.  A name bound again in another block is not
   *  followed: which of them a use means is not read here. */
  lets: ReadonlyMap<string, ExprIR>;
  /** The calls of an operation that stand as a statement. */
  calls: readonly { key: string; args: readonly ExprIR[] }[];
}

/** The claims a role name belongs beside. */
const ROLE_CLAIMS: ReadonlySet<string> = new Set([PRINCIPAL_ROLE, "roles"]);

const CALLABLE: ReadonlySet<Body["kind"]> = new Set([
  "function",
  "operation",
  "part-operation",
  "domain-service",
]);

export function validateRoleCompares(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const bodies: Body[] = [];
  const states = "a test states what it expects";
  eachBody(loom, { test: states, "e2e-test": states }, (b) => bodies.push(b));
  const pairs = new Pairs(bodies.filter((b) => CALLABLE.has(b.kind)));
  const reported = new Set<string>();
  for (const b of bodies) {
    if (!b.system) continue;
    const roles = catalogueRoleNames(b.system);
    for (const name of pairs.of(b).flatMap(besideRole)) {
      const key = `${b.system.name} ${b.source} ${name}`;
      if (roles.includes(name) || reported.has(key)) continue;
      reported.add(key);
      const { origin } = b.decl as Pick<LoomDiagnostic, "origin">;
      diags.push({
        severity: "error",
        code: "loom.role-unknown",
        message: diagMessage("loom.role-unknown", {
          name,
          known:
            roles.length === 0
              ? "Declare it in a `roles { … }` block of the system."
              : `The system declares: ${roles.join(", ")}.`,
        }),
        source: b.source,
        ...(origin ? { origin } : {}),
      });
    }
  }
}

/** The string a pair holds beside the caller's role. */
function besideRole([x, y]: Pair): string[] {
  if (x.is === "role" && y.is === "string") return [y.value];
  return y.is === "role" && x.is === "string" ? [x.value] : [];
}

function readOf(b: Body): Read {
  const exprs: ExprIR[] = [];
  const lets = new Map<string, ExprIR>();
  const bound = new Set<string>();
  const binds = (n: StmtIR | WorkflowStmtIR): void => {
    const name = "var" in n ? n.var : "name" in n ? n.name : undefined;
    if (name === undefined) return;
    if (bound.has(name)) lets.delete(name);
    else if (n.kind === "let" || n.kind === "expr-let") lets.set(name, n.expr);
    bound.add(name);
  };
  const calls: { key: string; args: readonly ExprIR[] }[] = [];
  const see = (e: ExprIR): void => void exprs.push(e);
  if (b.form === "expr") walkExprDeep(b.expr, see);
  if (b.form === "stmts")
    for (const s of b.stmts) {
      walkStmtExprsDeep(s, see);
      walkStmtsDeep(s, (n) => {
        binds(n);
        if (isOpCallStmt(n)) calls.push({ key: calledKey(n), args: n.args });
      });
    }
  if (b.form === "workflow")
    for (const s of b.stmts) {
      walkWorkflowStmtExprsDeep(s, see);
      walkWorkflowStmtsDeep(s, binds);
    }
  const { params = [] } = b.decl as { params?: readonly ParamIR[] };
  return { params, exprs, lets, calls };
}

/** The pairs each body compares, itself or in what it calls. */
class Pairs {
  private readonly known = new Map<Body, readonly Pair[]>();
  constructor(private readonly callable: readonly Body[]) {}

  of(b: Body): readonly Pair[] {
    const seen = this.known.get(b);
    if (seen) return seen;
    // A body that calls itself compares nothing more by it.
    this.known.set(b, []);
    const read = readOf(b);
    const pairs = [
      ...read.exprs.flatMap((e) => this.compared(e, b, read)),
      ...read.calls.flatMap((c) => this.through(this.operation(c.key, b), c.args, read)),
    ];
    this.known.set(b, pairs);
    return pairs;
  }

  private compared(e: ExprIR, b: Body, read: Read): Pair[] {
    if (e.kind === "binary" && (e.op === "==" || e.op === "!="))
      return across(sourcesOf(e.left, read), sourcesOf(e.right, read));
    if (e.kind === "method-call" && e.member === "contains" && e.args[0])
      return across(sourcesOf(e.receiver, read), sourcesOf(e.args[0], read));
    return e.kind === "call" ? this.through(this.called(e, b), e.args, read) : [];
  }

  /** The pairs of `callee` that name a parameter, with the arguments in its place.  The
   *  others are its own, and reported there. */
  private through(callee: Body | undefined, args: readonly ExprIR[], read: Read): Pair[] {
    if (!callee) return [];
    const { params } = readOf(callee);
    const given = (s: Source): Source[] => {
      if (s.is !== "param") return [s];
      const arg = args[params.findIndex((p) => p.name === s.name)];
      return arg ? sourcesOf(arg, read) : [];
    };
    return this.of(callee)
      .filter((p) => p.some((s) => s.is === "param"))
      .flatMap(([x, y]) => across(given(x), given(y)));
  }

  private called(e: Extract<ExprIR, { kind: "call" }>, from: Body): Body | undefined {
    if (isOpCallExpr(e)) return this.operation(calledKey(e), from);
    if (e.callKind === "domain-service") {
      const { service, op } = e.serviceRef;
      return this.callable.find(
        (b) =>
          b.kind === "domain-service" &&
          b.system === from.system &&
          b.source.endsWith(`/${service}/${op}`),
      );
    }
    if (e.callKind !== "function" && e.callKind !== "workflow-fn") return undefined;
    return this.callable.find(
      (b) =>
        b.kind === "function" &&
        b.decl.name === e.name &&
        b.aggregate === from.aggregate &&
        b.workflow === from.workflow,
    );
  }

  /** The operation `key` (`calledKey`) names in the aggregate of `from`. */
  private operation(key: string, from: Body): Body | undefined {
    const path = `/${key.replace(".", "/")}`;
    return this.callable.find(
      (b) =>
        (b.kind === "operation" || b.kind === "part-operation") &&
        b.aggregate === from.aggregate &&
        b.source.endsWith(path),
    );
  }
}

const across = (xs: readonly Source[], ys: readonly Source[]): Pair[] =>
  xs.flatMap((x) => ys.map((y): Pair => [x, y]));

/** The values `e` may be, or hold as a list. */
function valuesOf(e: ExprIR): ExprIR[] {
  if (e.kind === "paren") return valuesOf(e.inner);
  if (e.kind === "ternary") return [...valuesOf(e.then), ...valuesOf(e.otherwise)];
  return e.kind === "list" ? e.elements.flatMap(valuesOf) : [e];
}

/** What `e` may be, as far as its text says: `seen` are the locals being followed. */
const sourcesOf = (e: ExprIR, read: Read, seen: ReadonlySet<string> = new Set()): Source[] =>
  valuesOf(e).flatMap((v): Source[] => {
    if (v.kind === "literal" && v.lit === "string") return [{ is: "string", value: v.value }];
    if (v.kind === "member") return isRoleClaim(v) ? [{ is: "role" }] : [];
    if (v.kind !== "ref") return [];
    const bound = v.refKind === "let" && !seen.has(v.name) ? read.lets.get(v.name) : undefined;
    if (bound) return sourcesOf(bound, read, new Set([...seen, v.name]));
    // A lambda's own parameter may have the name of one.
    return v.refKind === "param" && read.params.some((p) => p.name === v.name)
      ? [{ is: "param", name: v.name }]
      : [];
  });

const isRoleClaim = (e: Extract<ExprIR, { kind: "member" }>): boolean =>
  e.receiver.kind === "ref" && e.receiver.refKind === "current-user" && ROLE_CLAIMS.has(e.member);
