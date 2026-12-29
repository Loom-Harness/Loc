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

import type { BoundedContextIR, DeployableIR, FromContext, SystemIR } from "../types/loom-ir.js";
import { heardIn, relayedTo } from "../util/event-key.js";
import {
  type Index,
  indexOf,
  isRoot,
  keyOf,
  type NamedDecl,
  type NewNames,
  type Node,
  renamed,
  withDeclaredNames,
} from "../util/renamed-declarations.js";
import { eventIdent, qualifiedEvent } from "../util/view-names.js";
import { brokerChannelBindings } from "./channel-bindings.js";

export interface SharedNames extends NewNames {
  /** Declarations whose new name `taken` already has. */
  readonly refused: readonly { decl: NamedDecl; name: string; taken: NamedDecl }[];
}

/** Two names are one where a case-insensitive file system merges them. */
const fold = (name: string): string => name.toLowerCase();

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
  sys = withDeclaredNames(sys);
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
  // A heard event has its class here too, wherever it is declared.  A value type
  // stands in another module, so its bare name does not give way to one.
  const heard = new Set<NamedDecl>();
  for (const e of reach.events) if (taken.claim(e.name, e) === undefined) heard.add(e);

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
    const free = !other || heard.has(other) || keyOf(other) === keyOf(decl);
    if (holder === undefined && free) {
      bare.set(fold(decl.name), keyOf(decl));
      taken.claim(decl.name, decl);
      continue;
    }
    // One context's own `kind` and `Kind`: never told apart by the context.
    if (holder?.startsWith(`${decl.context}.`)) continue;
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
  const declared = withDeclaredNames(sys);
  const names = sharedNames(declared, dep);
  const hosted = new Set(namedBy(sys, dep).contextNames);
  const view =
    names.values.size + names.ids.size + names.events.size === 0
      ? declared
      : renamed(declared, names, (c) => hosted.has(c));
  const mine = views.get(sys) ?? new Map<string, object>();
  mine.set(dep.name, view);
  views.set(sys, mine);
  return view;
}
