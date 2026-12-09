// Where a backend's generated code lives: one folder per bounded context.
//
// Every backend lays its generated project out as shared units (`host`,
// `platform`, `kernel`) beside one folder per hosted context, named after the
// context alone (no subdomain folder).  Which context a piece of code belongs
// to, and whether it is published — every aggregate's id type and the
// context's events, the only code another context may import — are
// decisions: two backends answering them differently would put one
// declaration in different contexts, and the import census over generated
// code reads the same answer.  So they are made here, once.  How a context
// folder is organised inside is each target's own idiom, spelled by that
// target's layout module.
//
//   - `codeLayout(input).contexts` — the hosted contexts, in the deployable's
//     order, with the path segments a backend spells for each;
//   - `homeOf(kind, name)` — the context that declares a type, or the kernel
//     for a root-level declaration;
//   - `placeOf(role, home, name)` — the context (or kernel), and whether the
//     declaration `name` playing that role is published;
//   - `sharedPlace(role)` — the unit for code no context owns;
//   - `apis` — one unit per served api, holding every route of that api, and
//     the contexts each exposes: an api unit imports only those contexts'
//     entry points (`entryPoint`), a context holds no HTTP code;
//   - `publishedTypes(ctx)` / `publishedGroups` — what a context publishes,
//     and the contexts whose published parts name each other, which a target
//     that compiles each published part on its own merges into one.
//
// `test/system/code-layout-census.test.ts` keeps emitters from spelling a
// layout folder outside their backend's layout module.

import { isBuiltinShared } from "../../util/builtin-type-names.js";
import type {
  ApiIR,
  BoundedContextIR,
  DeployableIR,
  PayloadIR,
  SubdomainIR,
  TypeIR,
} from "../types/loom-ir.js";
import { apiSubdomains } from "../util/api-scope.js";
import { declaringContext } from "./gathered-read.js";
import { isPublishedDecl, type PublishableDeclIR } from "./published-part.js";

/** The units no single context owns. */
/** A value object or enum the kernel declares rather than a context: a
 *  root-level declaration, or a built-in (`Money`, `Currency`) that every
 *  context naming it carries the same copy of. */
export function isKernelDecl(d: { readonly name: string; readonly systemLevel: boolean }): boolean {
  return d.systemLevel || isBuiltinShared(d.name);
}

export type SharedUnit = "host" | "platform" | "kernel";

/** Where a piece of code lives: a shared unit, or one hosted context.  Inside
 *  a context the folder a role lands in is the target's own idiom; what every
 *  target agrees on is the context and whether the code is PUBLISHED — the
 *  only code another context may import. */
export type Placement =
  | { readonly unit: SharedUnit }
  /** One served `api`: every route of that api, the routes derived for each
   *  context it exposes included.  A context holds no HTTP code. */
  | { readonly unit: "api"; readonly api: string }
  | {
      readonly unit: "context";
      readonly context: string;
      readonly role: CodeRole;
      readonly published: boolean;
      /** An api unit may import this code of the contexts its api exposes. */
      readonly entryPoint: boolean;
    };

/** Where a declaration is declared: a hosted context, or the kernel for a
 *  root-level `valueobject` / `enum` / `payload`. */
export type Home =
  | { readonly unit: "kernel" }
  | { readonly unit: "context"; readonly context: string };

/** One role a piece of context-owned code plays.  A declaration usually has
 *  several (an aggregate has its class, its id, its repository port, its
 *  repository, its routes, …); each target files each role in its own idiom. */
export type CodeRole =
  | "aggregate"
  | "entity-part"
  | "aggregate-id"
  | "event"
  | "enum"
  | "value-object"
  | "criterion"
  | "domain-service"
  | "repository-port"
  | "domain-test"
  | "record"
  | "command-handler"
  | "query-handler"
  | "workflow"
  | "projection"
  | "event-handler"
  | "channel-consumer"
  | "timer"
  | "repository"
  | "table-mapping"
  | "seed"
  | "migration"
  | "routes"
  | "wire-model";

/** The roles a publishable declaration itself plays; whether it is published
 *  is `isPublishedDecl`'s answer for that declaration. */
const DECL_ROLES: ReadonlySet<CodeRole> = new Set<CodeRole>([
  "event",
  "enum",
  "value-object",
  "record",
]);

/** What an api unit may import from a context its api exposes: the command
 *  and query entry points and the records they take and return. */
const ENTRY_POINT_ROLES: ReadonlySet<CodeRole> = new Set<CodeRole>([
  "command-handler",
  "query-handler",
  "workflow",
  "record",
]);

/** Code no context owns, by what it does. */
export type SharedRole =
  /** The entrypoint and the composition root: boot, wiring of every hosted
   *  context, the mounting of each api unit, the served OpenAPI document. */
  | "composition"
  /** Technical runtime: database connection and migration runner, error
   *  mapping, middleware, observability, auth, the in-process event bus. */
  | "runtime"
  /** Domain base types every context builds on (domain error, event base,
   *  paging carrier) and the root-level declarations. */
  | "kernel";

const UNIT_OF_SHARED: Readonly<Record<SharedRole, SharedUnit>> = {
  composition: "host",
  runtime: "platform",
  kernel: "kernel",
};

export interface HostedContext {
  readonly name: string;
  /** The subdomain declaring it; absent for a context declared outside any. */
  readonly subdomain?: string;
  /** The source names a backend spells, outermost first, for this context's
   *  folder (cased per backend). */
  readonly segments: readonly string[];
}

export type TypeKind = "aggregate" | "entity-part" | "event" | "enum" | "value-object" | "record";

export interface ServedApi {
  readonly name: string;
  /** The hosted contexts its routes dispatch into, in the deployable's order. */
  readonly exposes: readonly string[];
}

/** Contexts whose published parts render as ONE unit where a target compiles
 *  each published part separately (a .NET project): the strongly connected
 *  components of "a published type of A names a type of B".  A context that
 *  names no one back is a group of its own. */
export interface PublishedGroup {
  /** The member context names joined in alphabetical order (`Orders` alone;
   *  `CustomersOrders` for a two-context cycle) — independent of the order
   *  the deployable lists them. */
  readonly name: string;
  readonly contexts: readonly string[];
}

export interface CodeLayout {
  readonly contexts: readonly HostedContext[];
  readonly apis: readonly ServedApi[];
  /** Every type name in `context`'s published part: each aggregate (standing
   *  for its id type) and each declaration `isPublishedDecl` admits. */
  publishedTypes(context: string): ReadonlySet<string>;
  /** The published groups, ordered by their first member's position. */
  readonly publishedGroups: readonly PublishedGroup[];
  /** The other hosted contexts whose types `context`'s published part
   *  names, in the deployable's order: the edges `publishedGroups` closes
   *  into components, and the references a group's own unit needs. */
  publishedReach(context: string): readonly string[];
  /** The api unit holding the routes DERIVED today for `context`'s
   *  aggregates: the first served api exposing it, else the first served
   *  api; undefined when the deployable serves none.  An interim rule: once
   *  an api declares its routes, each api unit holds its own. */
  derivedRoutesApi(context: string): string | undefined;
  homeOf(kind: TypeKind, name: string): Home | undefined;
  /** `name` is the declaration playing `role` (the aggregate, for
   *  `aggregate-id`); without it nothing but an id is published. */
  placeOf(role: CodeRole, home: Home, name?: string): Placement;
}

export interface CodeLayoutInput {
  readonly deployable: Pick<DeployableIR, "contextNames" | "serves">;
  /** The contexts the deployable hosts, as the backend receives them
   *  (enriched: root-level value objects, enums and payloads folded in). */
  readonly contexts: readonly BoundedContextIR[];
  readonly subdomains: readonly SubdomainIR[];
  /** The model's root-level payloads: enrichment folds them into every
   *  context, so their identity is how a folded copy is told from a
   *  context's own declaration. */
  readonly rootPayloads?: readonly PayloadIR[];
  /** The system's apis; the ones the deployable `serves` get a unit each. */
  readonly apis?: readonly ApiIR[];
}

/** The unit holding code no context owns. */
export function sharedPlace(role: SharedRole): Placement {
  return { unit: UNIT_OF_SHARED[role] };
}

export function codeLayout(input: CodeLayoutInput): CodeLayout {
  const subdomainOf = new Map<string, string>();
  for (const s of input.subdomains) {
    // Lowering groups contexts declared outside any subdomain under this name.
    if (s.name === "_default") continue;
    for (const c of s.contexts) subdomainOf.set(c.name, s.name);
  }
  const byName = new Map(input.contexts.map((c) => [c.name, c]));
  const ordered = input.deployable.contextNames
    .map((n) => byName.get(n))
    .filter((c): c is BoundedContextIR => c !== undefined);
  for (const c of input.contexts) if (!ordered.includes(c)) ordered.push(c);

  const contexts: HostedContext[] = ordered.map((c) => {
    const subdomain = subdomainOf.get(c.name);
    return { name: c.name, ...(subdomain ? { subdomain } : {}), segments: [c.name] };
  });

  const rootPayloads = new Set(input.rootPayloads ?? []);
  const declares = (
    c: BoundedContextIR,
    kind: TypeKind,
    name: string,
  ): "own" | "root" | undefined => {
    switch (kind) {
      case "aggregate":
        return declaringContext(name, c, [c]) ? "own" : undefined;
      case "entity-part":
        return c.aggregates.some((a) => a.parts.some((p) => p.name === name)) ? "own" : undefined;
      case "event":
        return c.events.some((e) => e.name === name) ? "own" : undefined;
      case "enum": {
        const e = c.enums.find((x) => x.name === name);
        return e ? (isKernelDecl(e) ? "root" : "own") : undefined;
      }
      case "value-object": {
        const v = c.valueObjects.find((x) => x.name === name);
        return v ? (isKernelDecl(v) ? "root" : "own") : undefined;
      }
      case "record": {
        const p = c.payloads.find((x) => x.name === name);
        return p ? (rootPayloads.has(p) ? "root" : "own") : undefined;
      }
      default: {
        const never: never = kind;
        return never;
      }
    }
  };

  const homeOf = (kind: TypeKind, name: string): Home | undefined => {
    let root = false;
    for (const c of ordered) {
      const d = declares(c, kind, name);
      if (d === "own") return { unit: "context", context: c.name };
      if (d === "root") root = true;
    }
    return root ? { unit: "kernel" } : undefined;
  };

  const hosted = new Set(ordered.map((c) => c.name));
  const apis: ServedApi[] = (input.apis ?? [])
    .filter((a) => input.deployable.serves.includes(a.name))
    .map((a) => {
      const subs = new Set(apiSubdomains(a, input.subdomains));
      const named = new Set(a.routes.map((r) => r.binding.context));
      const exposes = ordered
        .map((c) => c.name)
        .filter((n) => named.has(n) || (subs.has(subdomainOrDefault(n)) && hosted.has(n)));
      return { name: a.name, exposes };
    });
  function subdomainOrDefault(ctx: string): string {
    for (const s of input.subdomains) if (s.contexts.some((c) => c.name === ctx)) return s.name;
    return "";
  }

  // The context-owned type a type name resolves to, and that context.
  const ownerOf = (name: string): string | undefined => {
    for (const kind of [
      "aggregate",
      "entity-part",
      "event",
      "enum",
      "value-object",
      "record",
    ] as const) {
      const h = homeOf(kind, name);
      if (h?.unit === "context") return h.context;
      if (h) return undefined;
    }
    return undefined;
  };
  const published = new Map<string, Set<string>>();
  const reaches = new Map<string, Set<string>>();
  for (const c of ordered) {
    const own = new Set<string>(c.aggregates.map((a) => a.name));
    const out = new Set<string>();
    // Root-level declarations folded into the context are the kernel's.
    const decls: PublishableDeclIR[] = [
      ...c.events,
      ...c.enums.filter((d) => !isKernelDecl(d)),
      ...c.valueObjects.filter((d) => !isKernelDecl(d)),
      ...c.payloads.filter((d) => !rootPayloads.has(d)),
    ];
    for (const d of decls.filter(isPublishedDecl)) {
      own.add(d.name);
      const fields: readonly { type: TypeIR }[] = "fields" in d ? d.fields : [];
      for (const f of fields)
        for (const n of namedTypes(f.type)) {
          const owner = ownerOf(n);
          if (owner !== undefined && owner !== c.name) out.add(owner);
        }
    }
    published.set(c.name, own);
    reaches.set(c.name, out);
  }

  return {
    contexts,
    apis,
    publishedTypes: (context) => published.get(context) ?? new Set(),
    publishedGroups: stronglyConnected(
      ordered.map((c) => c.name),
      (n) => [...(reaches.get(n) ?? [])],
    ).map((members) => ({ name: [...members].sort().join(""), contexts: members })),
    publishedReach: (context) =>
      ordered.map((c) => c.name).filter((n) => reaches.get(context)?.has(n) ?? false),
    derivedRoutesApi: (context) => (apis.find((a) => a.exposes.includes(context)) ?? apis[0])?.name,
    homeOf,
    placeOf(role, home, name) {
      return home.unit === "kernel"
        ? { unit: "kernel" }
        : {
            unit: "context",
            context: home.context,
            role,
            published:
              role === "aggregate-id" ||
              (DECL_ROLES.has(role) &&
                name !== undefined &&
                (published.get(home.context)?.has(name) ?? false)),
            entryPoint: ENTRY_POINT_ROLES.has(role),
          };
    },
  };
}

/** The named types `t` mentions: `X id` names X; a value object, enum or
 *  record names itself. */
export function namedTypes(t: TypeIR): string[] {
  switch (t.kind) {
    case "id":
      return [t.targetName];
    case "enum":
    case "valueobject":
    case "entity":
      return [t.name];
    case "array":
      return namedTypes(t.element);
    case "optional":
      return namedTypes(t.inner);
    case "genericInstance":
      return namedTypes(t.arg);
    case "union":
      return t.variants.flatMap(namedTypes);
    case "action":
      return t.arg ? namedTypes(t.arg) : [];
    case "primitive":
    case "none":
    case "slot":
      return [];
    default: {
      const never: never = t;
      return never;
    }
  }
}

/** Tarjan's strongly connected components over `nodes`, each component in
 *  `nodes` order, the components ordered by their first member. */
function stronglyConnected(
  nodes: readonly string[],
  next: (n: string) => readonly string[],
): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];
  let i = 0;
  const visit = (v: string): void => {
    index.set(v, i);
    low.set(v, i);
    i++;
    stack.push(v);
    onStack.add(v);
    for (const w of next(v)) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v) as number, low.get(w) as number));
      } else if (onStack.has(w)) low.set(v, Math.min(low.get(v) as number, index.get(w) as number));
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop() as string;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      out.push(comp);
    }
  };
  for (const n of nodes) if (!index.has(n)) visit(n);
  const pos = new Map(nodes.map((n, k) => [n, k]));
  for (const c of out) c.sort((a, b) => (pos.get(a) as number) - (pos.get(b) as number));
  return out.sort((a, b) => (pos.get(a[0]) as number) - (pos.get(b[0]) as number));
}
