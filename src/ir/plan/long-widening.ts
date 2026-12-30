// The implicit numeric widenings a target must write out.
//
// `int` flows into a `long` slot and `long` into a `decimal` one without a
// word in the model (`isAssignable`).  A target whose three types share one
// host type, or whose host widens by itself, renders nothing there.  A target
// that holds a `long` in a type of its own (node and React: `bigint` beside
// `number`) must convert, and a conversion it misses is a value of the wrong
// type.  This view answers where they are: a copy of the system in which every
// such value sits under an explicit `convert`, `optional` when an absent value
// stays absent.
//
// Two operands of one operator are not slots: their types are on the `binary`
// node, and the target's own operator arm brings them together.
//
// Only a live target reads the view (`src/system/deployable-view.ts`); a model
// with no `long` is returned as it is.

import { COPY_WITH, LIST_PLUS_ITEM } from "../../util/collection-ops.js";
import { bodyTypeOf } from "../../util/expr-body-type.js";
import { intrinsicFor } from "../../util/intrinsics.js";
import { variantTag } from "../stdlib/unions.js";
import type { BoundedContextIR, ExprIR, TypeIR } from "../types/loom-ir.js";
import { portCallOf } from "./ports.js";

type Named = { readonly name: string; readonly type: TypeIR; readonly optional?: boolean };
type Sig = readonly (TypeIR | undefined)[];

const present = (t: TypeIR): TypeIR => (t.kind === "optional" ? t.inner : t);
const slotOf = (f: Named): TypeIR =>
  f.optional && f.type.kind !== "optional" ? { kind: "optional", inner: f.type } : f.type;

const RANK: Readonly<Record<string, number>> = { int: 0, long: 1, decimal: 2 };
type Wide = "int" | "long" | "decimal";
const numeric = (t: TypeIR | undefined): Wide | undefined => {
  const p = t && present(t);
  return p?.kind === "primitive" && p.name in RANK ? (p.name as Wide) : undefined;
};

/** The declarations a body can name, by the reference and the context the body
 *  stands in.  A slot it answers names the context of every type in it, so it can
 *  be read from anywhere. */
interface Scope {
  readonly fields: (owner: string, context?: string) => Slots | undefined;
  /** The parameters of `member` on `owner` (an aggregate, part, value object,
   *  domain service, port, workflow). */
  readonly params: (owner: string, member: string, context?: string) => Sig | undefined;
  readonly event: (name: string) => Slots | undefined;
  readonly record: (name: string, context?: string) => Slots | undefined;
  readonly read: (aggregate: string, method: string) => Sig | undefined;
  readonly retrieval: (name: string) => Sig | undefined;
}
type Slots = ReadonlyMap<string, TypeIR>;

/** `t`, written in context `home`, naming the context of each type. */
function namedFrom(home: string, t: TypeIR): TypeIR {
  switch (t.kind) {
    case "array":
      return { ...t, element: namedFrom(home, t.element) };
    case "optional":
      return { ...t, inner: namedFrom(home, t.inner) };
    case "union":
      return { ...t, variants: t.variants.map((v) => namedFrom(home, v)) };
    case "entity":
    case "valueobject":
      return { context: home, ...t };
    default:
      return t;
  }
}

/** What one context declares, by name. */
interface Declared {
  readonly fields: ReadonlyMap<string, Slots>;
  readonly params: ReadonlyMap<string, Sig>;
  readonly events: ReadonlyMap<string, Slots>;
  readonly records: ReadonlyMap<string, Slots>;
  readonly reads: ReadonlyMap<string, Sig>;
  readonly retrievals: ReadonlyMap<string, Sig>;
}

function declaredBy(c: BoundedContextIR): Declared {
  const slot = (f: Named): TypeIR => namedFrom(c.name, slotOf(f));
  const slots = (fs: readonly Named[]): Slots => new Map(fs.map((f) => [f.name, slot(f)]));
  const sig = (ps: readonly Named[]): Sig => ps.map(slot);
  const fields = new Map<string, Slots>();
  const params = new Map<string, Sig>();
  const reads = new Map<string, Sig>();
  type Callable = { readonly name: string; readonly params: readonly Named[] };
  const callables = (owner: string, list: readonly Callable[] | undefined): void => {
    for (const m of list ?? []) params.set(`${owner}.${m.name}`, sig(m.params));
  };
  for (const a of c.aggregates) {
    fields.set(a.name, slots(a.fields));
    callables(a.name, a.functions);
    callables(a.name, a.operations);
    for (const p of a.parts) {
      fields.set(p.name, slots(p.fields));
      callables(p.name, p.functions);
      callables(p.name, p.operations);
    }
  }
  for (const v of c.valueObjects) {
    fields.set(v.name, slots(v.fields));
    callables(v.name, v.functions);
  }
  for (const s of c.domainServices) callables(s.name, s.operations);
  for (const p of c.ports) callables(p.name, p.operations);
  for (const w of c.workflows) callables(w.name, w.functions);
  for (const r of c.repositories)
    for (const f of r.finds) reads.set(`${r.aggregateName}.${f.name}`, sig(f.params));
  return {
    fields,
    params,
    reads,
    events: new Map(c.events.map((e) => [e.name, slots(e.fields)])),
    records: new Map(c.payloads.map((p) => [p.name, slots(p.fields)])),
    retrievals: new Map(c.retrievals.map((r) => [r.name, sig(r.params)])),
  };
}

/** The scope of a body in the context `here`.  Outside every context (a page, a
 *  test) a bare name is the one declaration of that name, since two are refused
 *  there; the built-in ones every context carries are all alike. */
function scopesOf(contexts: readonly BoundedContextIR[]): (here: string | undefined) => Scope {
  const all = new Map(contexts.map((c) => [c.name, declaredBy(c)]));
  const scopeIn = (here: string | undefined): Scope => {
    const from = <T>(home: string | undefined, get: (d: Declared) => T | undefined) => {
      if (home !== undefined) {
        const declared = all.get(home);
        return declared && get(declared);
      }
      for (const d of all.values()) {
        const found = get(d);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    return {
      fields: (owner, context) => from(context ?? here, (d) => d.fields.get(owner)),
      params: (owner, member, context) =>
        from(context ?? here, (d) => d.params.get(`${owner}.${member}`)),
      event: (name) => from(here, (d) => d.events.get(name)),
      record: (name, context) => from(context ?? here, (d) => d.records.get(name)),
      read: (aggregate, method) => from(here, (d) => d.reads.get(`${aggregate}.${method}`)),
      retrieval: (name) => from(here, (d) => d.retrievals.get(name)),
    };
  };
  const scopes = new Map<string | undefined, Scope>();
  return (here) => {
    const scope = scopes.get(here) ?? scopeIn(here);
    scopes.set(here, scope);
    return scope;
  };
}

// ---------------------------------------------------------------------------
// Rebuilding, with every untouched node kept as the object it was.
// ---------------------------------------------------------------------------

function patch<T extends object>(n: T, changes: Partial<T>): T {
  for (const k of Object.keys(changes) as (keyof T)[])
    if (changes[k] !== n[k]) return { ...n, ...changes };
  return n;
}

function mapSame<T>(xs: readonly T[], f: (x: T, i: number) => T): T[] {
  const out = xs.map(f);
  return out.every((x, i) => x === xs[i]) ? (xs as T[]) : out;
}

// ---------------------------------------------------------------------------
// A value in its slot.
// ---------------------------------------------------------------------------

/** `e` under the conversion its slot needs, or `e`. */
function convertTo(e: ExprIR, slot: TypeIR): ExprIR {
  const to = numeric(slot);
  const type = bodyTypeOf(e);
  const from = numeric(type);
  if (!to || !from || RANK[from]! >= RANK[to]!) return e;
  // `int` and `decimal` share a host type.
  if (from === "int" && to === "decimal") return e;
  if (e.kind === "literal") return { ...e, lit: to };
  return {
    kind: "convert",
    target: to,
    from,
    value: e,
    ...(slot.kind === "optional" && type?.kind === "optional" ? { optional: true as const } : {}),
    ...(e.origin ? { origin: e.origin } : {}),
  };
}

/** `e` as a value of `slot`: the conversion sits where the value is made, in
 *  each branch, element and field. */
function toSlot(e: ExprIR, slot: TypeIR | undefined, scope: Scope): ExprIR {
  if (!slot) return e;
  const inSlot = (x: ExprIR): ExprIR => toSlot(x, slot, scope);
  const t = present(slot);
  // A result that is one of several variants holds at most one number.
  if (t.kind === "union") {
    const numbers = t.variants.filter((v) => numeric(v));
    return numbers.length === 1 ? toSlot(e, numbers[0], scope) : e;
  }
  // An argument in a gate is a value of its parameter's type, whatever stands around it.
  if (e.kind === "paren" && !e.typed) return patch(e, { inner: inSlot(e.inner) });
  if (e.kind === "ternary")
    // biome-ignore lint/suspicious/noThenProperty: `then` is the IR ternary's branch field, not a thenable.
    return patch(e, { then: inSlot(e.then), otherwise: inSlot(e.otherwise) });
  if (e.kind === "coalesce")
    return patch(e, {
      left: toSlot(e.left, { kind: "optional", inner: t }, scope),
      fallback: inSlot(e.fallback),
    });
  if (e.kind === "match")
    return patch(e, {
      arms: mapSame(e.arms, (a) => patch(a, { value: inSlot(a.value) })),
      variantArms: mapSame(e.variantArms, (a) => patch(a, { value: inSlot(a.value) })),
      ...(e.otherwise ? { otherwise: inSlot(e.otherwise) } : {}),
    });
  if (e.kind === "list" && t.kind === "array")
    return patch(e, { elements: mapSame(e.elements, (x) => toSlot(x, t.element, scope)) });
  if (e.kind === "object" && (t.kind === "entity" || t.kind === "valueobject"))
    return patch(e, {
      fields: named(
        e.fields,
        scope.record(t.name, t.context) ?? scope.fields(t.name, t.context),
        scope,
      ),
    });
  return convertTo(e, slot);
}

function named<F extends { readonly name: string; readonly value: ExprIR }>(
  fields: readonly F[],
  slots: Slots | undefined,
  scope: Scope,
): F[] {
  return mapSame(fields, (f) =>
    patch(f, { value: toSlot(f.value, slots?.get(f.name), scope) } as Partial<F>),
  );
}

const positional = (args: readonly ExprIR[], sig: Sig | undefined, scope: Scope): ExprIR[] =>
  mapSame(args, (a, i) => toSlot(a, sig?.[i], scope));

/** The widest numeric type among `branches`, when they differ. */
function joined(branches: readonly ExprIR[]): TypeIR | undefined {
  const known = branches.map((b) => numeric(bodyTypeOf(b))).filter((t) => t !== undefined);
  if (new Set(known).size < 2) return undefined;
  const widest = known.reduce((a, b) => (RANK[b]! > RANK[a]! ? b : a));
  const inner: TypeIR = { kind: "primitive", name: widest };
  return branches.some((b) => bodyTypeOf(b)?.kind === "optional")
    ? { kind: "optional", inner }
    : inner;
}

// ---------------------------------------------------------------------------
// The slots of one node, its children already done.
// ---------------------------------------------------------------------------

/** The parameters of the declaration a call names. */
function callSig(
  e: Extract<ExprIR, { kind: "call" }>,
  owner: string,
  scope: Scope,
): Sig | undefined {
  const port = portCallOf(e);
  if (port) return scope.params(port.port, port.op, port.context);
  switch (e.callKind) {
    case "domain-service":
      return scope.params(e.serviceRef.service, e.serviceRef.op);
    case "value-object-ctor": {
      const slots = scope.fields(e.name);
      const order = [...(slots?.keys() ?? [])];
      return e.args.map((_, i) => slots?.get(e.argNames?.[i] ?? order[i] ?? ""));
    }
    case "page-api-op":
      return e.pageApiOp.params.map((p) => p.type);
    case "part-operation":
      return scope.params(e.part, e.name);
    default:
      return scope.params(owner, e.name);
  }
}

function methodSig(e: Extract<ExprIR, { kind: "method-call" }>, scope: Scope): Sig | undefined {
  // `expect(v).toBe(5)` compares with a value of `v`'s type.
  if (e.isIntrinsicMatcher) return e.args.map(() => e.receiverType);
  const recv = present(e.receiverType);
  if (recv.kind === "array")
    return e.member === "contains" || e.member === LIST_PLUS_ITEM ? [recv.element] : undefined;
  if (recv.kind === "primitive")
    return intrinsicFor(recv.name, e.member)?.params.map((p) =>
      p === "long" || p === "decimal" ? { kind: "primitive", name: p } : undefined,
    );
  return recv.kind === "entity" || recv.kind === "valueobject"
    ? scope.params(recv.name, e.member, recv.context)
    : undefined;
}

type Node = Record<string, unknown>;

/** The rewrite reads every IR node by its keys; these two are its only steps
 *  between that record and the node's own type. */
const typed = <T extends object>(n: Node): T => n as unknown as T;
const record = (e: object): Node => e as Node;
type Fields = readonly { readonly name: string; readonly value: ExprIR }[];

/** What a body answers and what its bare calls resolve against. */
interface At {
  readonly owner: string;
  /** The context the node stands in; absent outside every context. */
  readonly here?: string;
  readonly answers?: TypeIR;
}

function widenNode(n: Node, at: At, scope: Scope): Node {
  // Other nodes carry a `kind` too: one without the slots is not that statement.
  const holds = (key: string): boolean => Array.isArray(n[key]);
  const value = (key: string, slot: TypeIR | undefined): Node =>
    patch(n, n[key] ? { [key]: toSlot(n[key] as ExprIR, slot, scope) } : {});
  const args = (key: string, sig: Sig | undefined): Node =>
    holds(key) ? patch(n, { [key]: positional(n[key] as ExprIR[], sig, scope) }) : n;
  const fields = (key: string, slots: Slots | undefined): Node =>
    holds(key) ? patch(n, { [key]: named(n[key] as Fields, slots, scope) }) : n;
  const name = (key: string): string => n[key] as string;
  const branches = (...es: (ExprIR | undefined)[]): Node => {
    const type = joined(es.filter((e) => e !== undefined));
    return record(toSlot(typed<ExprIR>(n), type, scope));
  };
  switch (n.kind) {
    case "call": {
      if ("target" in n) return args("args", scope.params(at.owner, name("name")));
      const call = typed<Extract<ExprIR, { kind: "call" }>>(n);
      return args("args", callSig(call, at.owner, scope));
    }
    case "method-call": {
      const call = typed<Extract<ExprIR, { kind: "method-call" }>>(n);
      // `x with { … }` over a computed `x` builds its copy in a lambda.
      if (call.member === COPY_WITH)
        return patch(n, {
          args: mapSame(call.args, (a) =>
            a.kind === "lambda" && a.body
              ? patch(a, { body: toSlot(a.body, call.resultType, scope) })
              : a,
          ),
        });
      const [input] = call.args;
      if (call.member !== "create" || input?.kind !== "object" || call.receiver.kind !== "ref")
        return args("args", methodSig(call, scope));
      const slots = scope.fields(call.receiver.name);
      return patch(n, {
        args: mapSame(call.args, (a) =>
          a === input ? patch(input, { fields: named(input.fields, slots, scope) }) : a,
        ),
      });
    }
    case "paren":
      return n.typed ? value("inner", n.typed as TypeIR) : n;
    case "new":
      return fields("fields", scope.fields(name("partName")));
    case "ternary":
      return branches(n.then as ExprIR, n.otherwise as ExprIR);
    case "coalesce":
      return branches(n.left as ExprIR, n.fallback as ExprIR);
    case "match": {
      if (!holds("variantArms")) return n;
      const m = typed<Extract<ExprIR, { kind: "match" }>>(n);
      return branches(...[...m.arms, ...m.variantArms].map((a) => a.value), m.otherwise);
    }
    case "list": {
      if (!holds("elements")) return n;
      const list = typed<Extract<ExprIR, { kind: "list" }>>(n);
      const element = joined(list.elements);
      return patch(n, {
        elements: mapSame(list.elements, (e) => toSlot(e, element, scope)),
      });
    }
    case "assign":
      return value("value", n.targetType as TypeIR);
    case "add":
    case "remove":
      return value("value", n.elementType as TypeIR);
    case "emit":
      return fields("fields", scope.event(name("eventName")));
    case "send":
      return fields("fields", scope.record(name("record"), n.context as string | undefined));
    case "factory-let":
      return fields("fields", scope.fields(name("aggName")));
    case "append":
      return fields("args", scope.fields(name("aggName")));
    case "op-call":
      return args("args", scope.params(name("aggName"), name("op")));
    case "repo-let":
      return args("args", scope.read(name("aggName"), name("method")));
    case "repo-run":
      return args("retrievalArgs", scope.retrieval(name("retrievalName")));
    case "return": {
      const a = at.answers && present(at.answers);
      const variant =
        a?.kind === "union"
          ? a.variants.find((v) => "name" in v && variantTag(v) === n.variantTag)
          : undefined;
      return value("value", variant ?? at.answers);
    }
    default:
      return declared(n, scope);
  }
}

/** A declaration that holds a value beside the type it declares for it: a
 *  derived field, a default, a page's state, a `let`, a body's answer. */
function declared(n: Node, scope: Scope): Node {
  const type = n.type as TypeIR | undefined;
  const changes: Node = {};
  if (type) {
    const slot = slotOf(typed<Named>(n));
    for (const key of ["expr", "default", "init"])
      if (n[key]) changes[key] = toSlot(n[key] as ExprIR, slot, scope);
  }
  const answers = n.returnType as TypeIR | undefined;
  if (answers) {
    if (n.returnValue) changes.returnValue = toSlot(n.returnValue as ExprIR, answers, scope);
    const body = n.body as Node | undefined;
    if (body && !Array.isArray(body) && body.expr)
      changes.body = patch(body, { expr: toSlot(body.expr as ExprIR, answers, scope) });
  }
  return patch(n, changes);
}

// ---------------------------------------------------------------------------
// The view.
// ---------------------------------------------------------------------------

/** Where a value sits in the source: no value, and it points back up. */
const NOT_A_VALUE: ReadonlySet<string> = new Set(["origin"]);

/** Whether `root` declares or computes a `long` anywhere. */
export function holdsLong(root: unknown): boolean {
  const seen = new Set<unknown>();
  const found = (v: unknown): boolean => {
    if (typeof v !== "object" || v === null || seen.has(v)) return false;
    seen.add(v);
    const n = v as Node;
    if (n.kind === "primitive" && n.name === "long") return true;
    return Object.entries(n).some(([k, x]) => !NOT_A_VALUE.has(k) && found(x));
  };
  return found(root);
}

/** `e` as a value of `slot`, for a value whose slot is not on the IR node that
 *  holds it (an argument of a test's request). */
export function inSlot(e: ExprIR, slot: TypeIR, contexts: readonly BoundedContextIR[]): ExprIR {
  return toSlot(e, slot, scopesOf(contexts)(undefined));
}

/** The context `n` holds declarations of: `n` is that context, or a group of
 *  its declarations another one reaches (`foreignTypes`). */
function contextNameOf(n: Node): string | undefined {
  if (!Array.isArray(n.valueObjects) || !Array.isArray(n.enums)) return undefined;
  return (n.context ?? n.name) as string | undefined;
}

const views = new WeakMap<object, object>();

/** `sys` with every implicit widening from or to `long` written as a
 *  `convert`. */
export function withLongWidenings<
  S extends { readonly subdomains: readonly { readonly contexts: readonly BoundedContextIR[] }[] },
>(sys: S): S {
  const known = views.get(sys);
  if (known) return known as S;
  const view = holdsLong(sys) ? widened(sys) : sys;
  views.set(sys, view);
  return view;
}

function widened<
  S extends { readonly subdomains: readonly { readonly contexts: readonly BoundedContextIR[] }[] },
>(sys: S): S {
  const scopeIn = scopesOf(sys.subdomains.flatMap((s) => s.contexts));
  // One node has one view, wherever it is listed.
  const done = new Map<unknown, unknown>();
  const visit = (v: unknown, at: At): unknown => {
    if (typeof v !== "object" || v === null) return v;
    if (v instanceof Map || v instanceof Set) return v;
    if (done.has(v)) return done.get(v);
    done.set(v, v);
    let out: unknown;
    if (Array.isArray(v)) out = mapSame(v, (x) => visit(x, at));
    else {
      const n = v as Node;
      const here = contextNameOf(n) ?? at.here;
      const inner: At = {
        ...(here === undefined ? {} : { here }),
        owner: typeof n.name === "string" && (n.functions || n.operations) ? n.name : at.owner,
        ...(n.returnType ? { answers: n.returnType as TypeIR } : { answers: at.answers }),
      };
      const children: Node = {};
      for (const [k, x] of Object.entries(n))
        if (!NOT_A_VALUE.has(k)) children[k] = visit(x, inner);
      out = widenNode(patch(n, children), inner, scopeIn(here));
    }
    done.set(v, out);
    return out;
  };
  return visit(sys, { owner: "" }) as S;
}
