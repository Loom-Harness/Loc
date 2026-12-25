// Ports (target-language.md §10): the decisions every target shares about a
// `port` and the calls a body makes on one.
//
//   portContract   — the port a context declares under a name.
//   bodyPorts      — the port operations a body calls, at any depth: the
//                    ports a body uses are derived, never declared.
//   portBinding    — the adapter a backend deployable binds to each port of
//                    the contexts it hosts: one, none, or more than one.
//   adapterSettings — each adapter setting with the environment variable it
//                    is read from (`STRIPE_GATEWAY_API_KEY`) and whether it
//                    may be unset; compose, k8s and the boot check list these.
//   outsideCallClass — whether a call reaches outside the system, and whether
//                    it is a `read` (no outside effect) or an `effect`.  One
//                    answer for resource verbs, typed api calls and port
//                    operations, so the effect-in-query error, the
//                    effect-in-transaction hint and the effect key agree.
//
// `test/system/port-plan-census.test.ts` keeps these the only readers of a
// port call's `portRef`/kind outside the expression dispatchers.

import { resourceEnvBase, resourceEnvUrlVar } from "../../util/resource-env.js";
import { findVerb } from "../../util/resource-verbs.js";
import type {
  AdapterIR,
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  ExprIR,
  PortIR,
  PortRefIR,
  TypeIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import { walkExprDeep, walkWorkflowStmtExprsDeep } from "../util/walk.js";

/** The port `name` declared in `ctx`. */
export function portContract(ctx: BoundedContextIR, name: string): PortIR | undefined {
  return ctx.ports.find((p) => p.name === name);
}

/** The port a call expression invokes, or undefined when it is not a port call. */
export function portCallOf(e: ExprIR): PortRefIR | undefined {
  return e.kind === "call" && e.callKind === "port-op" ? e.portRef : undefined;
}

/** Every port operation `statements` (and `extra` expressions, such as a
 *  handler's `return` value) call, at any depth, in source order without
 *  repeats. */
export function bodyPorts(
  statements: readonly WorkflowStmtIR[],
  extra: readonly (ExprIR | undefined)[] = [],
): PortRefIR[] {
  const out = new Map<string, PortRefIR>();
  const visit = (e: ExprIR): void => {
    const ref = portCallOf(e);
    if (ref) out.set(`${ref.port}.${ref.op}`, ref);
  };
  for (const st of statements) walkWorkflowStmtExprsDeep(st, visit);
  for (const e of extra) if (e) walkExprDeep(e, visit);
  return [...out.values()];
}

/** An outside call: what it is called in a diagnostic, and whether it reads
 *  or causes an effect. */
export interface OutsideCall {
  kind: "read" | "effect";
  /** What the call reaches: a raw resource verb, a typed call on another
   *  Loom service, or a port operation. */
  via: "resource" | "api" | "port";
  /** The call as the author wrote it (`files.put(…)`, `orders POST /orders`,
   *  `PaymentGateway.charge(…)`). */
  label: string;
}

/** Whether `e` is a call that reaches outside the system: a resource verb
 *  (its verb's read/effect flag), a typed call on another service (a `GET` is
 *  a read, every other method an effect) or a port operation (as declared).
 *  Undefined for every other expression. */
export function outsideCallClass(e: ExprIR): OutsideCall | undefined {
  if (e.kind !== "call") return undefined;
  if (e.callKind === "resource-op" && e.resourceOp) {
    const op = e.resourceOp;
    return {
      kind: findVerb(op.resourceKind, op.verb)?.effect ? "effect" : "read",
      via: "resource",
      label: `${op.resourceName}.${op.verb}(…)`,
    };
  }
  if (e.callKind === "remote-api-op" && e.remoteApiOp) {
    const op = e.remoteApiOp;
    const method = op.method.toUpperCase();
    return {
      kind: method === "GET" ? "read" : "effect",
      via: "api",
      label: `${op.resourceName} ${method} ${op.path}`,
    };
  }
  if (e.callKind === "port-op") {
    return { kind: e.portRef.kind, via: "port", label: `${e.portRef.port}.${e.portRef.op}(…)` };
  }
  return undefined;
}

/** How one hosted port is bound in a deployable. */
export interface PortBinding {
  context: string;
  port: PortIR;
  /** The adapters the deployable lists for this port: exactly one when bound. */
  adapters: AdapterIR[];
}

/** Every port of every context `d` hosts, with the adapters `d` binds to it
 *  (`adapters:`), in context then declaration order. */
export function portBinding(sys: DeclaredSystemIR, d: DeployableIR): PortBinding[] {
  const listed = (d.adapterNames ?? [])
    .map((n) => (sys.adapters ?? []).find((a) => a.name === n))
    .filter((a): a is AdapterIR => a !== undefined);
  const out: PortBinding[] = [];
  for (const sd of sys.subdomains)
    for (const ctx of sd.contexts) {
      if (!d.contextNames.includes(ctx.name)) continue;
      for (const port of ctx.ports)
        out.push({
          context: ctx.name,
          port,
          adapters: listed.filter((a) => a.context === ctx.name && a.port === port.name),
        });
    }
  return out;
}

/** One adapter setting and where it is read from. */
export interface AdapterSetting {
  name: string;
  type: TypeIR;
  /** `STRIPE_GATEWAY_API_KEY`: the adapter's name, then the setting's. */
  env: string;
  secret: boolean;
  /** An optional (`string?`) setting may be unset; any other fails boot. */
  optional: boolean;
}

/** The settings of `a`, each with its environment variable. */
export function adapterSettings(a: AdapterIR): AdapterSetting[] {
  return a.params.map((p) => ({
    name: p.name,
    type: p.type,
    env: `${resourceEnvBase(a.name)}_${resourceEnvBase(p.name)}`,
    secret: p.secret,
    optional: p.type.kind === "optional",
  }));
}

/** The base URL an adapter with `use: <storage>` receives: the storage's
 *  `<STORAGE>_URL` when set, else its declared `baseUrl`. */
export function adapterBaseUrl(
  a: AdapterIR,
  sys: DeclaredSystemIR,
): { env: string; fallback: string } | undefined {
  if (!a.use) return undefined;
  const storage = sys.storages.find((s) => s.name === a.use);
  const declared = storage?.config.find((c) => c.key === "baseUrl")?.value.value;
  return { env: resourceEnvUrlVar(a.use), fallback: declared ?? "" };
}

/** How long one port call may run before it counts as a failure. */
export const PORT_CALL_TIMEOUT_MS = 10_000;

/** Where the base of a port effect's key comes from, in the order a body
 *  takes the first one it has (target-language.md §7): the id of the message
 *  that started it, else its request's `Idempotency-Key`, else a fresh id for
 *  the one execution; `effectKeyBase` says what each is told apart by.  The key
 *  is then `<base>:<Port>.<op>:<position>` (`effectKeyOf`), the position counting
 *  the body's port effects from 0. */
export const PORT_EFFECT_KEY_BASES = ["message", "request-key", "execution"] as const;

/** The step part of a port effect's key: `<Port>.<op>`. */
export function portEffectStep(ref: PortRefIR): string {
  return `${ref.port}.${ref.op}`;
}

/** The answer to a call on an outside system that failed: a port call in a way
 *  its operation does not declare (it threw, or it ran past
 *  `PORT_CALL_TIMEOUT_MS`), or a mail that was refused or not delivered.  A declared `E`
 *  is a value the body matches; this is the request's answer. */
export const UPSTREAM_FAILED = {
  status: 502,
  title: "Bad Gateway",
  code: "problem.upstream-failed",
  detail: "An outside system this request depends on failed.",
} as const;
