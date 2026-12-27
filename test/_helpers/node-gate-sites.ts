// Which gates a generated node backend applies: read from what its code calls.
//
// A gate counts where a body the app reaches runs it: as its own guard
// (`if (!(…)) throw new ForbiddenError("Forbidden: …")`) or by awaiting a gated
// function (`await closeTicket(caller, db, ticket)`), whose guards are read from
// the function itself.  An early check (`mayCloseTicket`) judges nothing about
// the act that follows, so it is not one.
//
// Beside the sites, every ACT is judged where it happens: a body that runs a
// gated operation, creates or deletes a row on its own has that act's guards
// above it.  So a gated call swapped for the bare act is named, and so is a
// gated function that lost its guard.

import ts from "typescript";
import { lowerFirst } from "../../src/util/naming.js";
import {
  type Body,
  bare,
  type Call,
  isFunction,
  type NodeCalls,
  nodeCalls,
  nodeRoots,
} from "./node-calls.js";

/** A gate of one act, as the IR states it. */
export interface ActGate {
  /** `operation Ticket.close`, `create Ticket`, `destroy Ticket`. */
  readonly act: string;
  /** The 403 detail its guard throws. */
  readonly detail: string;
  /** The model wrote `requires true`: a guard that refuses nobody is right. */
  readonly open: boolean;
  /** The folder of the context whose rows the act writes, for a built-in
   *  aggregate several contexts hold. */
  readonly holder?: string;
}

/** A refusal a caller has passed. */
export interface Refusal {
  readonly detail: string;
  /** Its condition is constant: it refuses nobody. */
  readonly vacuous: boolean;
  /** The condition as written, which tells apart two guards with one detail. */
  readonly when: string;
}

export interface NodeGateSite extends Refusal {
  /** Path in the emission. */
  readonly file: string;
  readonly line: number;
  /** The body that runs the gate. */
  readonly body: Body;
  /** The gated function it runs it through. */
  readonly through?: string;
}

const isGates = (file: string): boolean => file.endsWith(".gates.ts");
const lineOf = (n: ts.Node): number =>
  n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;

export interface Guard extends Refusal {
  readonly at: ts.IfStatement;
}

/** Whether a condition is decided without looking at anyone: `!(true)`. */
function constant(e: ts.Expression): boolean | undefined {
  const x = bare(e);
  if (x.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (x.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPrefixUnaryExpression(x) && x.operator === ts.SyntaxKind.ExclamationToken) {
    const v = constant(x.operand);
    return v === undefined ? undefined : !v;
  }
  if (ts.isBinaryExpression(x)) {
    const [l, r] = [constant(x.left), constant(x.right)];
    if (x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      return l === false || r === false ? false : l && r;
    if (x.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      return l === true || r === true ? true : l === false && r === false ? false : undefined;
  }
  return undefined;
}

/** The refusal a statement always ends in: `throw new ForbiddenError("…")`, a log
 *  line before it at most. */
function refusal(s: ts.Statement): string | undefined {
  const steps = ts.isBlock(s) ? s.statements : [s];
  const last = steps.at(-1);
  if (!last || !ts.isThrowStatement(last)) return undefined;
  if (!steps.slice(0, -1).every(ts.isExpressionStatement)) return undefined;
  const e = last.expression;
  if (!ts.isNewExpression(e) || e.expression.getText() !== "ForbiddenError") return undefined;
  const detail = e.arguments?.[0];
  if (!detail) return undefined;
  // A refusal that names a value is known by how it starts.
  if (ts.isTemplateExpression(detail)) return detail.head.text;
  return ts.isStringLiteralLike(detail) ? detail.text : undefined;
}

const GUARDS = new WeakMap<Body, Guard[]>();
export function guardsOf(body: Body, calls: NodeCalls): Guard[] {
  const hit = GUARDS.get(body);
  if (hit) return hit;
  const out: Guard[] = [];
  const visit = (n: ts.Node): void => {
    if (n !== body.node && calls.bodyOf(n)) return;
    if (ts.isIfStatement(n)) {
      const detail = refusal(n.thenStatement);
      if (detail !== undefined)
        out.push({
          at: n,
          detail,
          vacuous: constant(n.expression) === false,
          when: n.expression.getText(),
        });
    }
    ts.forEachChild(n, visit);
  };
  visit(body.node);
  GUARDS.set(body, out);
  return out;
}

/** The one condition a gated create's guards may sit under. */
const UNLESS_REACTION = 'work.caller.kind !== "reaction"';

/** What a closure run as someone else calls whom it runs for
 *  (`runAsPrincipal(…, async (currentUser) => …)`, which a workflow's body calls). */
const ACTS_AS = /^(?:currentUser|caller)$/;
/** The two blocks that hand their body the `work` of another caller.  A transaction
 *  hands one on for the same caller. */
const SWITCHES = /^(?:inTenant|asPrincipal)$/;
const forAnother = (fn: ts.SignatureDeclaration): boolean =>
  fn.parameters.some((p) => ACTS_AS.test(p.name.getText())) ||
  (ts.isCallExpression(fn.parent) && SWITCHES.test(fn.parent.expression.getText()));

/** The guards every path to `at` has passed: above it, in a block around it. */
function guardsAbove(body: Body, at: ts.Node, calls: NodeCalls): Guard[] {
  const around = new Set<ts.Node>();
  for (let n = at; n !== body.node.parent; n = n.parent) {
    around.add(n);
    // Another caller acts from here on: a guard outside judged someone else.
    if (n !== body.node && isFunction(n) && forAnother(n)) break;
  }
  return guardsOf(body, calls).filter((g) => {
    if (g.at.end > at.getStart()) return false;
    if (around.has(g.at.parent)) return true;
    const wrapper = g.at.parent.parent;
    return (
      isGates(body.file) &&
      ts.isIfStatement(wrapper) &&
      wrapper.expression.getText() === UNLESS_REACTION &&
      around.has(wrapper.parent)
    );
  });
}

/** The act a call runs by itself, off the declaration it resolves to: a domain
 *  class's operation or factory, or a repository's delete.  A domain class is one
 *  that has a repository. */
function bareAct(call: Call, rows: ReadonlySet<string>): string | undefined {
  for (const d of call.targets) {
    if (!d.parent || !(ts.isMethodDeclaration(d) || ts.isMethodSignature(d))) continue;
    if (!ts.isClassDeclaration(d.parent) && !ts.isInterfaceDeclaration(d.parent)) continue;
    const declared = d.parent.name?.text ?? "";
    // An aggregate with an `extern` operation is split: `Order extends OrderBase`.
    const split = /^(\w+)Base$/.exec(declared)?.[1];
    const owner = split && !rows.has(declared) && rows.has(split) ? split : declared;
    const name = d.name.getText();
    const named = REPOSITORY.exec(owner)?.[1];
    // A body holds the repository of `Order` as `HandedOrderRepository`.
    const store = named && !rows.has(named) ? named.replace(/^Handed/, "") : named;
    if (store !== undefined) {
      if (name === "delete" || name === "remove") return `destroy ${store}`;
    } else if (rows.has(owner) && !name.startsWith("_") && name !== "pullEvents") {
      const isStatic = ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Static;
      return isStatic && name === "create" ? `create ${owner}` : `operation ${owner}.${name}`;
    }
  }
  return undefined;
}
const REPOSITORY = /^(\w+?)Repository(?:Port)?$/;

/** What a gated function does: the act it runs, and the guards above it. */
interface Gated {
  readonly name: string;
  readonly act: string;
  readonly passes: readonly Refusal[];
}

function gatedOf(body: Body, calls: NodeCalls, rows: ReadonlySet<string>): Gated | undefined {
  const fn = body.node;
  if (!isGates(body.file) || !ts.isFunctionDeclaration(fn) || !fn.body) return undefined;
  // One that hands nothing back is an early check: no store takes its word.
  const answer = fn.type?.getText() ?? "";
  // The act is the last call: a guard above it may ask the row too.
  const run = body.calls.filter((c) => bareAct(c, rows) !== undefined).at(-1);
  if (run) {
    const act = bareAct(run, rows)!;
    return { name: body.label, act, passes: guardsAbove(body, run.node, calls) };
  }
  if (!/^Promise<Removed\w*>$/.test(answer)) return undefined;
  const row = [...rows].find((r) => body.file.endsWith(`/${lowerFirst(r)}.gates.ts`));
  if (!row) return undefined;
  const passes = guardsAbove(body, fn.body.statements.at(-1)!, calls);
  return { name: body.label, act: `destroy ${row}`, passes };
}

/** Whether the caller waits for the call: a gate nobody awaits refuses nobody. */
function awaited(call: ts.CallExpression): boolean {
  let n: ts.Node = call;
  while (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent)) n = n.parent;
  return ts.isAwaitExpression(n.parent) || ts.isReturnStatement(n.parent) || isFunction(n.parent);
}

/** One act where the code runs it. */
interface ActSite {
  readonly act: string;
  readonly body: Body;
  /** The refusals a caller has passed when it runs. */
  readonly passed: readonly Refusal[];
}

export interface NodeGates {
  /** Every gate a reached body applies. */
  readonly sites: readonly NodeGateSite[];
  /** Every act a caller can reach, and every act of a gates module. */
  readonly acts: readonly ActSite[];
  /** The acts each reached body runs, bare or through a gated function. */
  readonly runs: ReadonlyMap<Body, ReadonlySet<string>>;
}

/** First-boot rows are written before anyone can call. */
const SEEDS = /^host\/seed(?:-cli)?\.ts$/;

export function nodeGates(calls: NodeCalls): NodeGates {
  const sites: NodeGateSite[] = [];
  const acts: ActSite[] = [];
  const runs = new Map<Body, Set<string>>();
  const rows = new Set(
    calls.bodies.flatMap((b) => {
      const row = b.owner === b.label ? REPOSITORY.exec(b.owner ?? "")?.[1] : undefined;
      return row ? [row] : [];
    }),
  );
  for (const body of calls.bodies) {
    const reached = calls.reached(body);
    const inGates = isGates(body.file);
    if (inGates) {
      const gated = gatedOf(body, calls, rows);
      if (gated) acts.push({ act: gated.act, body, passed: gated.passes });
      continue;
    }
    if (!reached) continue;
    const ran = new Set<string>();
    runs.set(body, ran);
    for (const g of guardsOf(body, calls))
      sites.push({
        file: calls.root + body.file,
        line: lineOf(g.at),
        detail: g.detail,
        vacuous: g.vacuous,
        when: g.when,
        body,
      });
    const through: { readonly gated: Gated; readonly call: ts.CallExpression }[] = [];
    for (const { node, targets } of body.calls) {
      for (const d of targets) {
        const target = calls.bodyOf(d);
        const gated = target && gatedOf(target, calls, rows);
        if (!gated || !awaited(node)) continue;
        ran.add(gated.act);
        through.push({ gated, call: node });
        for (const { detail, vacuous, when } of gated.passes)
          sites.push({
            file: calls.root + body.file,
            line: lineOf(node),
            detail,
            vacuous,
            when,
            body,
            through: gated.name,
          });
      }
    }
    for (const call of body.calls) {
      const act = bareAct(call, rows);
      if (!act) continue;
      ran.add(act);
      // The class runs its own operations and a repository its own delete; a seed
      // has no caller to judge.
      const row = act.split(/[ .]/)[1]!;
      const own = [row, `${row}Base`, `${row}Repository`].includes(body.owner ?? "");
      if (own || SEEDS.test(body.file)) continue;
      const passed = [
        ...guardsAbove(body, call.node, calls),
        // A gate that asks nothing of the application is the operation's own.
        ...call.targets.flatMap((d) => {
          const target = calls.bodyOf(d);
          return target ? guardsOf(target, calls) : [];
        }),
        // `remove(await destroyOrder(…))`: the row it takes went through the gate.
        ...through
          .filter((t) => act.startsWith("destroy ") && t.gated.act === act)
          .filter((t) => t.call.getStart() < call.node.end)
          .flatMap((t) => t.gated.passes),
      ];
      acts.push({ act, body, passed });
    }
  }
  return { sites, acts, runs };
}

/** The acts that run without a gate the model gives them. */
export function unguardedActs(found: NodeGates, gates: readonly ActGate[]): string[] {
  const out = new Set<string>();
  for (const { act, body, passed } of found.acts) {
    const named = gates.filter((g) => g.act === act);
    // A built-in two contexts hold is one act under two gates: the folder the
    // body stands in says whose rows it writes.  A body in no holder's folder
    // answers for every gate of the act.
    const own = named.filter((g) => g.holder && body.file.split("/").includes(g.holder));
    for (const g of own.length > 0 ? own : named) {
      if (!passed.some((r) => r.detail === g.detail && (g.open || !r.vacuous)))
        out.add(`${act} in ${body.file}#${body.label}: ${g.detail}`);
    }
  }
  return [...out].sort();
}

const APPS = new WeakMap<ReadonlyMap<string, string>, NodeCalls[]>();
/** The node backends of an emission, resolved once per file map. */
export function nodeAppsOf(files: ReadonlyMap<string, string>): NodeCalls[] {
  const hit = APPS.get(files);
  if (hit) return hit;
  const made = nodeRoots(files).map((r) => nodeCalls(files, r));
  APPS.set(files, made);
  return made;
}
