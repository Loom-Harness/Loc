// Renaming declarations and every reference to them, and the renaming that gives
// each enum, value object and event of a system one name of its own.
//
// Which names a deployable gives is decided in `src/ir/plan/shared-names.ts`; the
// phases before a deployable is chosen read `withUniqueNames`.

import { genericInstanceName } from "../stdlib/generics.js";
import { unionInstanceName } from "../stdlib/unions.js";
import type { BoundedContextIR, FromContext, TypeIR } from "../types/loom-ir.js";
import { eventKey } from "./event-key.js";
import { declaredEvent, declaredName } from "./view-names.js";

/** A declaration, by the context that holds it. */
export interface NamedDecl {
  readonly context: string;
  readonly name: string;
}

/** The new names, by `<Context>.<Name>`. */
export interface NewNames {
  readonly values: ReadonlyMap<string, string>;
  readonly ids: ReadonlyMap<string, string>;
  readonly events: ReadonlyMap<string, string>;
}

export type Node = Record<string, unknown>;
type Named = { readonly name: string };
const nodeOf = (v: unknown): Node | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Node) : undefined;

/** `<Context>.<Name>`, the key of a declaration that is no root one. */
export const keyOf = (d: NamedDecl): string => `${d.context}.${d.name}`;

export const isRoot = (d: { readonly systemLevel?: boolean; readonly builtin?: true }): boolean =>
  d.systemLevel === true || d.builtin === true;

/** The context `n` holds declarations of: `n` is that context, or a group of
 *  its declarations another one reaches (`foreignTypes`). */
function contextNameOf(n: Node): string | undefined {
  if (!Array.isArray(n.valueObjects) || !Array.isArray(n.enums)) return undefined;
  return (n.context ?? n.name) as string | undefined;
}

/** What each context declares, for a name read in it. */
export interface Index {
  readonly value: (context: string, name: string) => object | undefined;
  readonly contexts: ReadonlyMap<string, BoundedContextIR>;
}

export function indexOf(contexts: readonly BoundedContextIR[]): Index {
  const values = new Map<string, object>();
  for (const c of contexts)
    for (const d of [...c.enums, ...c.valueObjects])
      if (!isRoot(d)) values.set(keyOf({ context: c.name, name: d.name }), d);
  return {
    value: (context, name) => values.get(keyOf({ context, name })),
    contexts: new Map(contexts.map((c) => [c.name, c])),
  };
}

// ---------------------------------------------------------------------------
// One name per value type and event in the whole system
// ---------------------------------------------------------------------------

/** What stands between the context and the name of a value type that shares its
 *  name: no declared name holds it, and no key of the compiler splits at it. */
const APART = "$";

const uniqueValueViews = new WeakMap<object, object>();
const uniqueViews = new WeakMap<object, object>();
const declaredViews = new WeakMap<object, object>();

/** The contexts that declare each name more than one of them does. */
function shared(
  sys: Contexts,
  of: (c: BoundedContextIR) => readonly { readonly name: string }[],
): NamedDecl[] {
  const homes = new Map<string, Set<string>>();
  for (const c of sys.subdomains.flatMap((s) => s.contexts))
    for (const d of of(c)) homes.set(d.name, (homes.get(d.name) ?? new Set()).add(c.name));
  return [...homes].flatMap(([name, contexts]) =>
    contexts.size > 1 ? [...contexts].map((context) => ({ context, name })) : [],
  );
}

/** `sys` with every enum and value object two contexts declare under one name
 *  told apart, for the schema, which looks a type up by its name alone.  An event
 *  keeps its name: a stream stores it, and holds its own context's only. */
export function withUniqueValues<S extends Contexts>(sys: S): S {
  const known = uniqueValueViews.get(sys);
  if (known) return known as S;
  const values = new Map(
    shared(sys, (c) => [...c.enums, ...c.valueObjects].filter((d) => !isRoot(d))).map(
      (d) => [keyOf(d), `${d.context}${APART}${d.name}`] as const,
    ),
  );
  const view =
    values.size === 0 ? sys : renamed(sys, { values, ids: NONE, events: NONE }, ANYWHERE);
  uniqueValueViews.set(sys, view);
  return view;
}

/** The same with the events, for the other phases that look a declaration up by
 *  its name alone: enrichment and validation.  An event is `<Context>.<Event>`
 *  there.  {@link withDeclaredNames} takes both back. */
export function withUniqueNames<S extends Contexts>(sys: S): S {
  const known = uniqueViews.get(sys);
  if (known) return known as S;
  const events = new Map(shared(sys, (c) => c.events).map((d) => [keyOf(d), keyOf(d)] as const));
  const apart = withUniqueValues(sys);
  const view =
    events.size === 0 ? apart : renamed(apart, { values: NONE, ids: NONE, events }, ANYWHERE);
  uniqueViews.set(sys, view);
  return view;
}

const NONE: ReadonlyMap<string, string> = new Map();
const ANYWHERE = (): boolean => true;

/** `sys` with the names {@link withUniqueNames} gave taken back. */
export function withDeclaredNames<S extends Contexts>(sys: S): S {
  const known = declaredViews.get(sys);
  if (known) return known as S;
  const values = new Map<string, string>();
  const events = new Map<string, string>();
  for (const c of sys.subdomains.flatMap((s) => s.contexts)) {
    for (const d of [...c.enums, ...c.valueObjects])
      if (d.name.includes(APART) && d.declaredAs)
        values.set(keyOf({ context: c.name, name: d.name }), d.declaredAs);
    for (const e of c.events)
      if (declaredEvent(e.name) !== e.name) events.set(e.name, declaredEvent(e.name));
  }
  const view =
    values.size + events.size === 0 ? sys : renamed(sys, { values, ids: NONE, events }, ANYWHERE);
  declaredViews.set(sys, view);
  return view;
}

const APART_NAME = /\b(\w+)\$(\w+)\b/g;

/** The declared name of a value type, from the one {@link withUniqueValues} gives. */
export const bareValueName = (name: string): string => name.slice(name.indexOf(APART) + 1);

/** The unique name of the value type `name` of `context`, in a system told apart. */
export function uniqueValueName(sys: Contexts, context: string, name: string): string {
  const unique = `${context}${APART}${name}`;
  const home = sys.subdomains.flatMap((s) => s.contexts).find((c) => c.name === context);
  return [...(home?.enums ?? []), ...(home?.valueObjects ?? [])].some((d) => d.name === unique)
    ? unique
    : name;
}

/** A sentence written from the unique names, as the model spells them. */
export const spelledAsDeclared = (text: string): string => text.replace(APART_NAME, "$1.$2");

/** A path of the model written from them. */
export const pathAsDeclared = (path: string): string => path.replace(APART_NAME, "$2");

/** Where a node stands: the context it is written in; absent outside every one. */
interface At {
  readonly here?: string;
}

/** The contexts of a system, as declared or as one tenancy sees it. */
type Contexts = {
  readonly subdomains: readonly { readonly contexts: readonly BoundedContextIR[] }[];
};

export function renamed<S extends Contexts>(
  sys: S,
  names: NewNames,
  /** The contexts a name read outside every context is looked for in. */
  isHosted: (context: string) => boolean,
): S {
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const index = indexOf(contexts);
  const hosted = contexts.filter((c) => isHosted(c.name));

  /** The context of the value type `name` read in `here`. */
  const valueHome = (ref: { name: string } & FromContext, here?: string): string | undefined => {
    const home = ref.context ?? here;
    if (home !== undefined) return home;
    // Outside every context a bare name is the one declaration of it, since two
    // are refused there (`loom.ambiguous-ui-type`).
    return hosted.find((c) => index.value(c.name, ref.name))?.name;
  };
  const valueName = (ref: { name: string } & FromContext, here?: string): string => {
    const context = valueHome(ref, here);
    return (context && names.values.get(keyOf({ context, name: ref.name }))) ?? ref.name;
  };
  const eventName = (event: string, context: string | undefined): string =>
    context === undefined ? event : (names.events.get(eventKey(context, event)) ?? event);

  /** The enum a bare value belongs to: its type says where that names one. */
  const enumOf = (n: Node, here?: string): string => {
    const name = n.enumName as string;
    const type = n.type as TypeIR | undefined;
    if (type?.kind === "enum" && type.context !== undefined)
      return valueName({ name, context: type.context }, here);
    if (here === undefined || index.value(here, name)) return valueName({ name }, here);
    // A value of an enum another context declares, where nothing says which.
    const home = contexts.find((c) =>
      c.enums.some((e) => !isRoot(e) && e.name === name && e.values.includes(n.name as string)),
    );
    return home ? valueName({ name, context: home.name }) : name;
  };

  /** The context of the operation a page calls. */
  const apiHome = (op: Node): string | undefined =>
    hosted.find(
      (c) =>
        c.aggregates.some((a) => a.name === op.aggregate) ||
        [...(c.commandHandlers ?? []), ...(c.queryHandlers ?? [])].some(
          (h) => h.name === op.operationId,
        ),
    )?.name;

  const done = new Map<unknown, Map<string, unknown>>();
  const visit = (v: unknown, at: At): unknown => {
    if (typeof v !== "object" || v === null || v instanceof Map || v instanceof Set) return v;
    const memo = done.get(v) ?? new Map<string, unknown>();
    done.set(v, memo);
    const slot = at.here ?? "";
    if (memo.has(slot)) return memo.get(slot);
    memo.set(slot, v);
    const out = Array.isArray(v) ? mapSame(v, (x) => visit(x, at)) : node(v as Node, at);
    memo.set(slot, out);
    return out;
  };

  const node = (n: Node, at: At): Node => {
    const here = contextNameOf(n) ?? at.here;
    const children: Node = {};
    for (const [k, x] of Object.entries(n)) {
      if (k === "origin") continue;
      const op = k === "pageApiOp" ? nodeOf(x) : undefined;
      children[k] = visit(x, op ? { here: apiHome(op) } : { here });
    }
    return patch(patch(n, children), own(n, here));
  };

  /** The names `n` itself holds.  Its children are done already. */
  const own = (n: Node, here: string | undefined): Node => {
    const out: Node = {};
    switch (n.kind) {
      case "enum":
      case "valueobject":
        Object.assign(
          out,
          named(n as Named & { declaredAs?: string }, valueName(n as never, here)),
        );
        break;
      case "entity":
        if (n.declKind === "event")
          out.name = eventName(n.name as string, (n.context as string | undefined) ?? here);
        break;
      case "id": {
        const context = (n.context as string | undefined) ?? here;
        const typeName = context && names.ids.get(keyOf({ context, name: n.targetName as string }));
        if (typeName) out.typeName = typeName;
        break;
      }
      case "ref":
        if (n.refKind === "enum-value") out.enumName = enumOf(n, here);
        break;
      case "call":
        if (n.callKind === "value-object-ctor") out.name = valueName(n as never, here);
        break;
      case "emit":
        if (typeof n.eventName === "string") out.eventName = eventName(n.eventName, here);
        break;
      default:
    }
    // A listener, a stream's applier, a timer.
    if (typeof n.event === "string" && ("param" in n || "cadence" in n))
      out.event = eventName(n.event, ((n.eventContext ?? n.context) as string | undefined) ?? here);
    if (typeof n.eventRef === "string")
      out.eventRef = eventName(n.eventRef, (n.eventContext as string | undefined) ?? here);
    if (typeof n.registryName === "string" && typeof n.registryContext === "string") {
      const name = names.ids.get(keyOf({ context: n.registryContext, name: n.registryName }));
      if (name) out.registryTypeName = name;
    }
    if (typeof n.eventType === "string" && typeof n.contextName === "string")
      out.eventType = eventName(n.eventType, n.contextName);
    if (Array.isArray(n.carries))
      out.carries = mapSame(n.carries as string[], (e) => eventName(e, here));
    if (typeof n.targetAgg === "string") {
      const context = (n.targetContext as string | undefined) ?? here;
      const typeName = context && names.ids.get(keyOf({ context, name: n.targetAgg }));
      if (typeName) out.targetTypeName = typeName;
    }
    const context = contextNameOf(n);
    if (context !== undefined) Object.assign(out, declarations(n, context, visit));
    return out;
  };

  /** The declarations of `context`, by their new names. */
  const declarations = (n: Node, context: string, seen: typeof visit): Node => {
    const at = { here: context };
    const list = <T extends object>(key: string, f: (x: T) => T): Node => {
      const xs = n[key] as readonly T[] | undefined;
      return xs ? { [key]: mapSame(xs, (x) => memoized(f, seen(x, at) as T)) } : {};
    };
    const value = (x: Named & { systemLevel?: boolean; builtin?: true; declaredAs?: string }) => {
      const name = isRoot(x) ? undefined : names.values.get(keyOf({ context, name: x.name }));
      return name === undefined ? x : patch(x, named(x, name));
    };
    return {
      ...list("enums", value),
      ...list("valueObjects", value),
      ...list("events", (e: Named) => patch(e, { name: eventName(e.name, context) })),
      ...list("payloads", (p: BoundedContextIR["payloads"][number]) => {
        if (p.kind === "event") return patch(p, { name: eventName(p.name, context) });
        if (!p.synthesized) return p;
        if (p.generic)
          return patch(p, { name: genericInstanceName(p.generic.ctor, p.generic.arg) });
        return p.variants ? patch(p, { name: unionInstanceName(p.variants) }) : p;
      }),
    };
  };

  // One declaration stays one object, wherever it is listed.
  const copies = new Map<object, object>();
  const memoized = <T extends object>(f: (x: T) => T, x: T): T => {
    const known = copies.get(x) ?? f(x);
    copies.set(x, known);
    return known as T;
  };
  return visit(sys, {}) as S;
}

/** The name `n` gets, and the one it is declared under where that differs. */
function named(n: Named & { readonly declaredAs?: string }, name: string) {
  if (name === n.name) return {};
  const declared = declaredName(n);
  return { name, declaredAs: name === declared ? undefined : declared };
}

/** `n` with `changes`; a member changed to `undefined` is gone. */
function patch<T extends object>(n: T, changes: Partial<T>): T {
  for (const k of Object.keys(changes) as (keyof T)[])
    if (changes[k] !== n[k]) {
      const out = { ...n, ...changes };
      if ("declaredAs" in out && out.declaredAs === undefined) delete out.declaredAs;
      return out;
    }
  return n;
}

function mapSame<T>(xs: readonly T[], f: (x: T) => T): T[] {
  const out = xs.map(f);
  return out.every((x, i) => x === xs[i]) ? (xs as T[]) : out;
}
