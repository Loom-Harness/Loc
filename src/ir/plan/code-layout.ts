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
//   - `placeOf(role, home)` — the context (or kernel) and the published flag
//     for one role of that home;
//   - `sharedPlace(role)` — the unit for code no context owns.
//
// `test/system/code-layout-census.test.ts` keeps emitters from spelling a
// layout folder outside their backend's layout module.

import type { BoundedContextIR, DeployableIR, PayloadIR, SubdomainIR } from "../types/loom-ir.js";
import { declaringContext } from "./gathered-read.js";

/** The units no single context owns. */
export type SharedUnit = "host" | "platform" | "kernel";

/** Where a piece of code lives: a shared unit, or one hosted context.  Inside
 *  a context the folder a role lands in is the target's own idiom; what every
 *  target agrees on is the context and whether the code is PUBLISHED — the
 *  only code another context may import. */
export type Placement =
  | { readonly unit: SharedUnit }
  | {
      readonly unit: "context";
      readonly context: string;
      readonly role: CodeRole;
      readonly published: boolean;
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

/** What another context may import from a context: every aggregate's id type
 *  and the context's events.  Everything else is internal to its context. */
const PUBLISHED_ROLES: ReadonlySet<CodeRole> = new Set<CodeRole>(["aggregate-id", "event"]);

/** Code no context owns, by what it does. */
export type SharedRole =
  /** The entrypoint and the composition root: boot, wiring of every hosted
   *  context, the router, the served OpenAPI document. */
  | "composition"
  /** A system-level `api`'s routes: they dispatch into several contexts. */
  | "system-api"
  /** Technical runtime: database connection and migration runner, error
   *  mapping, middleware, observability, auth, the in-process event bus. */
  | "runtime"
  /** Domain base types every context builds on (domain error, event base,
   *  paging carrier) and the root-level declarations. */
  | "kernel";

const UNIT_OF_SHARED: Readonly<Record<SharedRole, SharedUnit>> = {
  composition: "host",
  "system-api": "host",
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

export interface CodeLayout {
  readonly contexts: readonly HostedContext[];
  homeOf(kind: TypeKind, name: string): Home | undefined;
  placeOf(role: CodeRole, home: Home): Placement;
}

export interface CodeLayoutInput {
  readonly deployable: DeployableIR;
  /** The contexts the deployable hosts, as the backend receives them
   *  (enriched: root-level value objects, enums and payloads folded in). */
  readonly contexts: readonly BoundedContextIR[];
  readonly subdomains: readonly SubdomainIR[];
  /** The model's root-level payloads: enrichment folds them into every
   *  context, so their identity is how a folded copy is told from a
   *  context's own declaration. */
  readonly rootPayloads?: readonly PayloadIR[];
}

/** Whether code of `role` is part of its context's published surface. */
export function isPublished(role: CodeRole): boolean {
  return PUBLISHED_ROLES.has(role);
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
        return e ? (e.systemLevel ? "root" : "own") : undefined;
      }
      case "value-object": {
        const v = c.valueObjects.find((x) => x.name === name);
        return v ? (v.systemLevel ? "root" : "own") : undefined;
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

  return {
    contexts,
    homeOf(kind, name) {
      let root = false;
      for (const c of ordered) {
        const d = declares(c, kind, name);
        if (d === "own") return { unit: "context", context: c.name };
        if (d === "root") root = true;
      }
      return root ? { unit: "kernel" } : undefined;
    },
    placeOf(role, home) {
      return home.unit === "kernel"
        ? { unit: "kernel" }
        : { unit: "context", context: home.context, role, published: PUBLISHED_ROLES.has(role) };
    },
  };
}
