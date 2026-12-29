// Two declarations of one name in one deployable.
//
// Generated code holds one enum, value object, id type and event per name, so a
// deployable that holds `Sales.Kind` beside `Billing.Kind` needs two names.
// This view gives them, once, for the backend, its OpenAPI document and the
// frontend generated against it:
//
//   - enum, value object: the bare name goes to the root declaration, then to the
//     hosted contexts in the order `contexts:` lists them, then to what those
//     reach elsewhere.  Every later one is `<Context><Name>`;
//   - id: the same, except that a hosted aggregate always has the bare name (two
//     hosted of one name are refused).  Only the id TYPE is renamed
//     (`typeName`): the target is still found by its own name and context;
//   - event: where two share a name, BOTH are `<Context>.<Event>`, the type the
//     broker envelope has.  That text is stored, so it does not depend on an order.
//
// `<Context><Name>` may be a declared name itself.  Then there is no name left
// to give, and the model is refused (`refused`, `loom.foreign-name-clash`).
//
// What a name in the model decides (a field, a route, a table, a message id, an
// event stream's `type`) reads the declared name: `declaredName` and
// `declaredEvent` (`src/ir/util/view-names.ts`).
//
// Only a live target reads the view (`src/system/deployable-view.ts`); a frozen
// one refuses the model.  Without a clash the system is returned as it is.

import { genericInstanceName } from "../stdlib/generics.js";
import { unionInstanceName, variantTag } from "../stdlib/unions.js";
import type {
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  FromContext,
  SystemIR,
  TypeIR,
} from "../types/loom-ir.js";
import { eventKey, heardIn, relayedTo } from "../util/event-key.js";
import { eventIdent, qualifiedEvent } from "../util/view-names.js";
import { brokerChannelBindings } from "./channel-bindings.js";

/** A declaration, by the context that holds it. */
export interface NamedDecl {
  readonly context: string;
  readonly name: string;
}

export interface SharedNames {
  /** The new names, by `<Context>.<Name>`. */
  readonly values: ReadonlyMap<string, string>;
  readonly ids: ReadonlyMap<string, string>;
  readonly events: ReadonlyMap<string, string>;
  /** Declarations whose new name `taken` already has. */
  readonly refused: readonly { decl: NamedDecl; name: string; taken: NamedDecl }[];
}

type Node = Record<string, unknown>;
type Named = { readonly name: string };
const nodeOf = (v: unknown): Node | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Node) : undefined;

/** `<Context>.<Name>`, the key of a declaration that is no root one. */
const keyOf = (d: NamedDecl): string => `${d.context}.${d.name}`;

/** Two names are one where a case-insensitive file system merges them. */
const fold = (name: string): string => name.toLowerCase();

const isRoot = (d: { readonly systemLevel?: boolean; readonly builtin?: true }): boolean =>
  d.systemLevel === true || d.builtin === true;

/** The context `n` holds declarations of: `n` is that context, or a group of
 *  its declarations another one reaches (`foreignTypes`). */
function contextNameOf(n: Node): string | undefined {
  if (!Array.isArray(n.valueObjects) || !Array.isArray(n.enums)) return undefined;
  return (n.context ?? n.name) as string | undefined;
}

/** What each context declares, for a name read in it. */
interface Index {
  readonly value: (context: string, name: string) => object | undefined;
  readonly contexts: ReadonlyMap<string, BoundedContextIR>;
}

function indexOf(contexts: readonly BoundedContextIR[]): Index {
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
// The names
// ---------------------------------------------------------------------------

/** The deployable whose code decides the names of `d`'s: the backend a frontend
 *  is generated against, else `d` itself. */
const namedBy = (sys: Pick<SystemIR, "deployables">, d: DeployableIR): DeployableIR =>
  sys.deployables.find((b) => b.name === d.targetName) ?? d;

/** One name to one declaration, first come. */
class Claims {
  readonly names = new Map<string, NamedDecl>();
  claim(name: string, decl: NamedDecl): NamedDecl | undefined {
    const holder = this.names.get(fold(name));
    if (!holder) this.names.set(fold(name), decl);
    return holder;
  }
}

/** The names the declarations of `dep` go by, where the bare ones clash. */
export function sharedNames(sys: SystemIR, dep: DeployableIR): SharedNames {
  sys = withDeclaredValues(sys);
  const d = namedBy(sys, dep);
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  const index = indexOf(contexts);
  const hosted = d.contextNames.flatMap((n) => index.contexts.get(n) ?? []);
  const reach = reached(sys, d, hosted, index);

  // Every name of generated code a new one must keep clear of, with its holder.
  const taken = new Claims();
  for (const c of hosted)
    for (const x of [
      ...c.aggregates,
      ...c.aggregates.flatMap((a) => a.parts),
      ...c.enums,
      ...c.valueObjects,
      ...c.events,
      ...c.payloads,
      ...c.workflows,
      ...c.projections,
      ...c.domainServices,
    ])
      taken.claim(x.name, { context: c.name, name: x.name });

  const refused: { decl: NamedDecl; name: string; taken: NamedDecl }[] = [];
  const rename = (decl: NamedDecl, name: string, into: Map<string, string>, given: string) => {
    const holder = taken.claim(name, decl);
    if (holder && keyOf(holder) !== keyOf(decl)) refused.push({ decl, name: given, taken: holder });
    into.set(keyOf(decl), given);
  };

  // Enums and value objects.
  const values = new Map<string, string>();
  const bare = new Map<string, string>();
  const root = { context: "", name: "" };
  for (const c of contexts)
    for (const x of [...c.enums, ...c.valueObjects])
      if (isRoot(x)) bare.set(fold(x.name), keyOf(root));
  const own = hosted.flatMap((c) =>
    [...c.enums, ...c.valueObjects]
      .filter((x) => !isRoot(x))
      .map((x) => ({ context: c.name, name: x.name })),
  );
  for (const [i, decl] of [...own, ...reach.values].entries()) {
    const holder = bare.get(fold(decl.name));
    if (holder === keyOf(decl)) continue;
    // A type of a context the deployable does not host also gives way to every
    // other declaration of the ones it does.
    const other = i < own.length ? undefined : taken.names.get(fold(decl.name));
    if (holder === undefined && (!other || keyOf(other) === keyOf(decl))) {
      bare.set(fold(decl.name), keyOf(decl));
      taken.claim(decl.name, decl);
      continue;
    }
    // One context's own `kind` and `Kind`: never told apart by the context.
    if (holder !== undefined && holder.startsWith(`${decl.context}.`)) continue;
    const name = `${decl.context}${decl.name}`;
    rename(decl, name, values, name);
  }

  // Ids.  A hosted target has the bare name.
  const ids = new Map<string, string>();
  const idNames = new Claims();
  for (const c of hosted)
    for (const a of c.aggregates)
      for (const x of [a, ...a.parts]) idNames.claim(x.name, { context: c.name, name: x.name });
  for (const decl of reach.ids) {
    if (d.contextNames.includes(decl.context)) continue;
    const holder = idNames.claim(decl.name, decl);
    if (!holder || keyOf(holder) === keyOf(decl)) continue;
    const name = `${decl.context}${decl.name}`;
    const second = idNames.claim(name, decl);
    if (second && keyOf(second) !== keyOf(decl)) refused.push({ decl, name, taken: second });
    ids.set(keyOf(decl), name);
  }

  // Events: every one of a shared name is written with its context.
  const events = new Map<string, string>();
  const byName = new Map<string, NamedDecl[]>();
  for (const e of reach.events) {
    const same = byName.get(fold(e.name)) ?? [];
    if (!same.some((x) => keyOf(x) === keyOf(e))) byName.set(fold(e.name), [...same, e]);
  }
  for (const same of byName.values()) {
    if (new Set(same.map((e) => e.context)).size < 2) continue;
    for (const e of same) {
      const name = qualifiedEvent(e.context, e.name);
      rename(e, eventIdent(name), events, name);
    }
  }
  return { values, ids, events, refused };
}

interface Reached {
  readonly values: readonly NamedDecl[];
  readonly ids: readonly NamedDecl[];
  /** Raised by a hosted context, heard by one, or by a browser it serves. */
  readonly events: readonly NamedDecl[];
}

/** What the code of `d` names in the contexts it does not host, in the order it
 *  is reached, and every event it holds. */
function reached(
  sys: SystemIR,
  d: DeployableIR,
  hosted: readonly BoundedContextIR[],
  index: Index,
): Reached {
  const values = new Map<string, NamedDecl>();
  const ids = new Map<string, NamedDecl>();
  const seen = new Map<string, Set<unknown>>();
  const visit = (v: unknown, here: string): void => {
    if (typeof v !== "object" || v === null) return;
    const inHere = seen.get(here) ?? new Set();
    seen.set(here, inHere);
    if (inHere.has(v)) return;
    inHere.add(v);
    if (Array.isArray(v)) {
      for (const x of v) visit(x, here);
      return;
    }
    const n = v as Node & FromContext;
    const context = n.context ?? here;
    if ((n.kind === "enum" || n.kind === "valueobject") && typeof n.name === "string") {
      const decl = index.value(context, n.name);
      if (decl && !d.contextNames.includes(context)) {
        values.set(keyOf({ context, name: n.name }), { context, name: n.name });
        visit(decl, context);
      }
    }
    if (n.kind === "id" && typeof n.targetName === "string") {
      const target = { context, name: n.targetName };
      ids.set(keyOf(target), target);
    }
    // `foreignTypes` is the closure of these references, so it adds nothing.
    for (const [k, x] of Object.entries(n))
      if (k !== "origin" && k !== "foreignTypes") visit(x, here);
  };
  for (const c of hosted) visit(c, c.name);

  const events: NamedDecl[] = hosted.flatMap((c) =>
    c.events.map((e) => ({ context: c.name, name: e.name })),
  );
  for (const c of hosted)
    for (const h of heardIn(c)) events.push({ context: h.eventContext ?? c.name, name: h.event });
  for (const h of relayedTo(sys, d)) events.push({ context: h.eventContext, name: h.event });
  const carried = brokerChannelBindings(d, sys).flatMap((b) =>
    b.events.map((name) => ({ context: b.contextName, name })),
  );
  for (const e of [...events, ...carried]) {
    if (d.contextNames.includes(e.context)) continue;
    visit(
      index.contexts.get(e.context)?.events.find((x) => x.name === e.name),
      e.context,
    );
  }
  return { values: [...values.values()], ids: [...ids.values()], events };
}

// ---------------------------------------------------------------------------
// The view
// ---------------------------------------------------------------------------

const views = new WeakMap<object, Map<string, object>>();

/** `sys` with the declarations of `dep` that share a name renamed, and every
 *  reference to them with them. */
export function withSharedNames<S extends SystemIR>(sys: S, dep: DeployableIR): S {
  const known = views.get(sys)?.get(dep.name);
  if (known) return known as S;
  const names = sharedNames(sys, dep);
  const hosted = new Set(namedBy(sys, dep).contextNames);
  const view =
    names.values.size + names.ids.size + names.events.size === 0
      ? sys
      : renamed(sys, names, (c) => hosted.has(c));
  const mine = views.get(sys) ?? new Map<string, object>();
  mine.set(dep.name, view);
  views.set(sys, mine);
  return view;
}

// ---------------------------------------------------------------------------
// One name per value type in the whole system
// ---------------------------------------------------------------------------

/** What stands between the context and the name of a value type that shares its
 *  name: no declared name holds it, and no key of the compiler splits at it. */
const APART = "$";

const uniqueViews = new WeakMap<object, object>();
const declaredViews = new WeakMap<object, object>();

/** `sys` with every enum and value object two contexts declare under one name
 *  told apart, for the phases that look a type up by its name alone: enrichment,
 *  validation and the schema.  {@link withDeclaredValues} takes it back. */
export function withUniqueValues<S extends Contexts>(sys: S): S {
  const known = uniqueViews.get(sys);
  if (known) return known as S;
  const homes = new Map<string, Set<string>>();
  for (const c of sys.subdomains.flatMap((s) => s.contexts))
    for (const d of [...c.enums, ...c.valueObjects])
      if (!isRoot(d)) homes.set(d.name, (homes.get(d.name) ?? new Set()).add(c.name));
  const values = new Map<string, string>();
  for (const [name, contexts] of homes)
    if (contexts.size > 1)
      for (const context of contexts)
        values.set(keyOf({ context, name }), `${context}${APART}${name}`);
  const view = values.size === 0 ? sys : renamed(sys, { values, ids: NONE, events: NONE });
  uniqueViews.set(sys, view);
  return view;
}

const NONE: ReadonlyMap<string, string> = new Map();

/** `sys` with the names {@link withUniqueValues} gave taken back. */
export function withDeclaredValues<S extends Contexts>(sys: S): S {
  const known = declaredViews.get(sys);
  if (known) return known as S;
  const values = new Map<string, string>();
  for (const c of sys.subdomains.flatMap((s) => s.contexts))
    for (const d of [...c.enums, ...c.valueObjects])
      if (d.name.includes(APART) && d.declaredAs)
        values.set(keyOf({ context: c.name, name: d.name }), d.declaredAs);
  const view = values.size === 0 ? sys : renamed(sys, { values, ids: NONE, events: NONE });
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

/** Where a node stands. */
interface At {
  /** The context it is written in; absent outside every context. */
  readonly here?: string;
  /** The new tag of each variant the body around it may answer. */
  readonly tags?: ReadonlyMap<string, string>;
}

/** The contexts of a system, as declared or as one tenancy sees it. */
type Contexts = {
  readonly subdomains: readonly { readonly contexts: readonly BoundedContextIR[] }[];
};

function renamed<S extends Contexts>(
  sys: S,
  names: Pick<SharedNames, "values" | "ids" | "events">,
  /** The contexts a name read outside every context is looked for in. */
  isHosted: (context: string) => boolean = () => true,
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
    const answers = n.returnType as TypeIR | undefined;
    const inner: At = { here, tags: answers ? tagsOf(answers, here) : at.tags };
    const children: Node = {};
    for (const [k, x] of Object.entries(n)) {
      if (k === "origin") continue;
      const op = k === "pageApiOp" ? nodeOf(x) : undefined;
      children[k] = visit(x, op ? { here: apiHome(op) } : inner);
    }
    return patch(patch(n, children), own(n, here, inner.tags));
  };

  /** `T or E`'s variants, by the tag each has and gets. */
  const tagsOf = (t: TypeIR, here: string | undefined): ReadonlyMap<string, string> | undefined => {
    const inside = t.kind === "optional" ? t.inner : t;
    if (inside.kind !== "union") return undefined;
    return new Map(
      inside.variants.map((v) => [variantTag(v), variantTag(visit(v, { here }) as TypeIR)]),
    );
  };

  /** The names `n` itself holds.  Its children are done already. */
  const own = (n: Node, here: string | undefined, tags: At["tags"]): Node => {
    const out: Node = {};
    const tag = (t: string): string => tags?.get(t) ?? t;
    switch (n.kind) {
      case "enum":
      case "valueobject":
        out.name = valueName(n as unknown as Named & FromContext, here);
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
        if ((n as unknown as ExprIR & { callKind: string }).callKind === "value-object-ctor")
          out.name = valueName(n as unknown as Named & FromContext, here);
        break;
      case "emit":
        if (typeof n.eventName === "string") out.eventName = eventName(n.eventName, here);
        break;
      case "return":
      case "fail":
        if (typeof n.variantTag === "string") out.variantTag = tag(n.variantTag);
        break;
      default:
    }
    if (Array.isArray(n.returnTags)) out.returnTags = mapSame(n.returnTags, (t) => retag(t, tag));
    if (Array.isArray(n.armVariants))
      out.armVariants = mapSame(n.armVariants, (t) => retag(t, tag));
    // A listener, a stream's applier, a timer.
    if (typeof n.event === "string" && ("param" in n || "cadence" in n))
      out.event = eventName(n.event, ((n.eventContext ?? n.context) as string | undefined) ?? here);
    if (typeof n.eventRef === "string")
      out.eventRef = eventName(n.eventRef, (n.eventContext as string | undefined) ?? here);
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
      if (name === undefined) return x;
      const { declaredAs, ...rest } = x;
      const declared = declaredAs ?? x.name;
      return name === declared ? { ...rest, name } : { ...x, name, declaredAs: declared };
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

/** A return tag, a branching body's list of them, or a variant named by one. */
const retag = (t: unknown, tag: (t: string) => string): unknown => {
  if (typeof t === "string") return tag(t);
  if (Array.isArray(t)) return mapSame(t, (x) => retag(x, tag));
  const n = nodeOf(t);
  return typeof n?.variantTag === "string" ? patch(n, { variantTag: tag(n.variantTag) }) : t;
};

function patch<T extends object>(n: T, changes: Partial<T>): T {
  for (const k of Object.keys(changes) as (keyof T)[])
    if (changes[k] !== n[k]) return { ...n, ...changes };
  return n;
}

function mapSame<T>(xs: readonly T[], f: (x: T) => T): T[] {
  const out = xs.map(f);
  return out.every((x, i) => x === xs[i]) ? (xs as T[]) : out;
}
