// The built-in libraries: declarations Loom ships as AST held OUTSIDE every
// user model, each seen by the contexts that use it.
//
//   LoomTextParsing  ParseTarget, ParseFailure, ParseError, TextParser
//                    — seen by a context that calls a parse method
//                      (`builtin-parse.ts`)
//   LoomSharing      enum ShareGranteeKind { Partner, User }
//                    — seen by a context holding an aggregate `has sharing`
//                      (the `<X>Share` aggregates that macro emits type their
//                      `granteeKind` by it)
//   LoomMoney        enum Currency { <ISO 4217> }, valueObject Money
//                    — seen by a context that names either
//                    (`builtin-money.ts`)
//   LoomPermissionQueries  payload CanResult { allowed: bool }
//                    — seen by a context that names it
//                    (`builtin-permission-query.ts`)
//   LoomQueueStats   payload QueueStats { depth: int, consumers: int }
//                    — seen by a context that calls a queue's `stats()`
//                    (`builtin-queue-stats.ts`)
//   LoomDeadLetters  aggregate DeadLetter, repository DeadLetterRepository,
//                    response DeadLetterResponse — seen by a context that
//                    declares a durable channel; tenant-owned under a
//                    tenancy (`builtin-dead-letters.ts`)
//   LoomAccessRecords aggregate AccessRecord, repository AccessRecordRepository,
//                    response AccessRecordResponse — seen by the tenancy
//                    registry's context where the registry rung lets a caller
//                    switch into a foreign tenant; tenant-owned
//                    (`builtin-access-records.ts`)
//   LoomAuditEntries enum AuditKind, aggregate AuditEntry (append-only),
//                    repository AuditEntryRepository, response AuditEntryResponse —
//                    seen by a context that names the audit store; tenant-owned
//                    under a system with a tenancy (`builtin-audit-entries.ts`)
//
// Name resolution (the scope provider, the typing pass's `DeclIndex`, the name
// gate, and the lowering's context lookups) answers these names for such a
// context through `contextMembers` / `builtinDecl`, and the lowering emits them
// into that context's IR after its own members, so every backend renders them
// through its ordinary emission.  Their names are reserved built-in names
// (`src/util/builtin-type-names.ts`): an authored declaration of any of them is
// refused with `loom.parse-error#built-in-name`, so a built-in never competes
// with a user declaration.

import { type AstNode, AstUtils, type LangiumDocument, URI } from "langium";
import { mkAst } from "../macros/api/_mk.js";
import { _withOrigin } from "../macros/api/factories-internals.js";
import { enumDecl } from "../macros/api/index.js";
import { ACCESS_RECORD_AGGREGATE, DEAD_LETTER_AGGREGATE } from "../util/builtin-aggregates.js";
import {
  RESERVED_BUILTIN_NAMES,
  SHARE_GRANTEE_KIND,
  SHARE_GRANTEE_KINDS,
  SHAREABLE_CAPABILITY,
} from "../util/builtin-type-names.js";
import { recordsAccess } from "./builtin-access-records.js";
import { auditStoreMembers, usesAuditStore } from "./builtin-audit-entries.js";
import { builtinAggregateMembers, underTenancy, usesDeadLetters } from "./builtin-dead-letters.js";
import { moneyMembers, namesMoney } from "./builtin-money.js";
import { callsParseMethod, parseMembers, wire } from "./builtin-parse.js";
import { namesCanResult, permissionQueryMembers } from "./builtin-permission-query.js";
import { callsQueueStats, queueStatsMembers } from "./builtin-queue-stats.js";
import { contextsAmong } from "./composed-roots.js";
import { headerCalls } from "./decl-header.js";
import {
  type BoundedContext,
  isAggregate,
  isBoundedContext,
  isEnumDecl,
  isModel,
  type Model,
} from "./generated/ast.js";
import type { BoundDecl } from "./tenancy-scope.js";
import { setLibraryRegistry, tenantRegistryAt } from "./tenant-type.js";

interface LibrarySpec {
  /** The name of the context holding the declarations. */
  readonly name: string;
  /** The document a declaration's scope description names.  A library is never
   *  a workspace document, so this is an address, not a file. */
  readonly document: LangiumDocument;
  /** The declarations, built fresh.  `registry` is the registry whose tenants own
   *  the rows of a tenant-owned library, which is built once per registry. */
  members(registry: string): AstNode[];
  /** Its aggregates are tenant data. */
  readonly tenantOwned?: true;
  /** Does `ctx` use the library, and so see its declarations? */
  usedBy(ctx: BoundedContext): boolean;
}

const builtinDocument = (path: string): LangiumDocument =>
  ({ uri: URI.parse(`builtin:///loom/${path}`) }) as LangiumDocument;

/** The header items of an aggregate with shares: the macro, and the capability
 *  it leaves on its host once it is unfolded. */
const SHARING: ReadonlySet<string> = new Set(["sharing", SHAREABLE_CAPABILITY]);

const SPECS: readonly LibrarySpec[] = [
  {
    name: "LoomTextParsing",
    document: builtinDocument("text-parsing.ddd"),
    members: parseMembers,
    usedBy: callsParseMethod,
  },
  {
    name: "LoomSharing",
    document: builtinDocument("sharing.ddd"),
    members: () => [enumDecl(SHARE_GRANTEE_KIND, SHARE_GRANTEE_KINDS)],
    usedBy: (ctx) =>
      (ctx.members ?? []).some(
        (m) => isAggregate(m) && headerCalls(m.header).some((c) => SHARING.has(c.name)),
      ),
  },
  {
    name: "LoomMoney",
    document: builtinDocument("money.ddd"),
    members: moneyMembers,
    usedBy: namesMoney,
  },
  {
    name: "LoomPermissionQueries",
    document: builtinDocument("permission-queries.ddd"),
    members: permissionQueryMembers,
    usedBy: namesCanResult,
  },
  {
    name: "LoomQueueStats",
    document: builtinDocument("queue-stats.ddd"),
    members: queueStatsMembers,
    usedBy: callsQueueStats,
  },
  {
    name: "LoomDeadLetters",
    document: builtinDocument("dead-letters.ddd"),
    members: () => builtinAggregateMembers(DEAD_LETTER_AGGREGATE),
    usedBy: (ctx) => usesDeadLetters(ctx) && !underTenancy(ctx),
  },
  {
    name: "LoomTenantDeadLetters",
    document: builtinDocument("tenant-dead-letters.ddd"),
    tenantOwned: true,
    members: (registry) => builtinAggregateMembers(DEAD_LETTER_AGGREGATE, registry),
    usedBy: (ctx) => usesDeadLetters(ctx) && underTenancy(ctx),
  },
  {
    name: "LoomAuditEntries",
    document: builtinDocument("audit-entries.ddd"),
    members: () => auditStoreMembers(),
    usedBy: (ctx) => usesAuditStore(ctx) && !underTenancy(ctx),
  },
  {
    name: "LoomTenantAuditEntries",
    document: builtinDocument("tenant-audit-entries.ddd"),
    tenantOwned: true,
    members: (registry) => auditStoreMembers(registry),
    usedBy: (ctx) => usesAuditStore(ctx) && underTenancy(ctx),
  },
  {
    name: "LoomAccessRecords",
    document: builtinDocument("access-records.ddd"),
    tenantOwned: true,
    members: (registry) => builtinAggregateMembers(ACCESS_RECORD_AGGREGATE, registry),
    usedBy: recordsAccess,
  },
];

interface Library {
  readonly spec: LibrarySpec;
  readonly ctx: BoundedContext;
}

/** The libraries built so far: a tenant-owned one per registry, every other
 *  one once. */
const builtLibraries = new Map<string, Library>();
/** The library a built context belongs to. */
const libraryOf = new WeakMap<BoundedContext, Library>();

/** `spec`'s library, built on first use.  Each sits in a model of its own, so its
 *  bodies type against each other and nothing else.  The first use may come from
 *  inside a macro expansion; the declarations belong to no model, so they are
 *  built with no macro origin, or every later model would be traced to that call. */
function library(spec: LibrarySpec, registry: BoundDecl | undefined): Library {
  // A library stands in no context, so it names the registry with its own.
  const named = registry ? `${registry.context}.${registry.name}` : "";
  const key = spec.tenantOwned ? `${spec.name} ${named}` : spec.name;
  const known = builtLibraries.get(key);
  if (known) return known;
  const built = _withOrigin(undefined, (): Library => {
    const ctx = mkAst<BoundedContext>({
      $type: "BoundedContext",
      name: spec.name,
      members: spec.members(named) as BoundedContext["members"],
    });
    const root = mkAst<Model>({ $type: "Model", members: [ctx] } as never);
    return { spec, ctx: wire(root).members[0] as BoundedContext };
  });
  if (spec.tenantOwned && registry) setLibraryRegistry(built.ctx, registry);
  builtLibraries.set(key, built);
  libraryOf.set(built.ctx, built);
  return built;
}

const usedLibraries = new WeakMap<BoundedContext, readonly LibrarySpec[]>();

/** The libraries `ctx` sees: the one it is, or the ones it uses.  Its registry may be
 *  declared in another document, which can change under an unchanged `ctx`, so it is
 *  asked each time. */
function librariesSeenFrom(ctx: BoundedContext | undefined): readonly Library[] {
  if (!ctx) return [];
  const self = libraryOf.get(ctx);
  if (self) return [self];
  let used = usedLibraries.get(ctx);
  if (!used) {
    used = SPECS.filter((s) => s.usedBy(ctx));
    usedLibraries.set(ctx, used);
  }
  if (used.length === 0) return [];
  const registry = used.some((s) => s.tenantOwned) ? tenantRegistryAt(ctx) : undefined;
  return used.map((s) => library(s, registry));
}

/** Decide again which libraries `ctx` uses: a macro may have written the first
 *  use of one into it. */
export function redecideBuiltins(ctx: BoundedContext): void {
  usedLibraries.delete(ctx);
}

/** The built-in declarations `ctx` sees from the libraries it uses (none for a
 *  library itself: its declarations are already its members). */
export function builtinsFor(ctx: BoundedContext | undefined): readonly AstNode[] {
  if (!ctx || libraryOf.has(ctx)) return [];
  return librariesSeenFrom(ctx).flatMap((l) => l.ctx.members);
}

/** `ctx`'s members followed by the built-in declarations it sees — the member
 *  list every by-name lookup inside a context reads. */
export function contextMembers(ctx: BoundedContext): readonly AstNode[] {
  const builtins = builtinsFor(ctx);
  return builtins.length === 0 ? ctx.members : [...ctx.members, ...builtins];
}

/** The document a built-in declaration's scope description names. */
export function builtinDocumentOf(node: AstNode): LangiumDocument | undefined {
  const ctx = AstUtils.getContainerOfType(node, isBoundedContext);
  return ctx && libraryOf.get(ctx)?.spec.document;
}

/** The built-in declaration named `name` visible from `from`: from inside its
 *  library, or from a context that uses the library. */
export function builtinDecl(name: string, from: AstNode | undefined): AstNode | undefined {
  if (!RESERVED_BUILTIN_NAMES.has(name)) return undefined;
  const ctx = from && AstUtils.getContainerOfType(from, isBoundedContext);
  for (const lib of librariesSeenFrom(ctx)) {
    const hit = lib.ctx.members.find((m) => (m as { name?: string }).name === name);
    if (hit) return hit;
  }
  return undefined;
}

/** The built-in enums declaring a value named `name`, visible from `from`. */
export function builtinEnumsDeclaring(name: string, from: AstNode | undefined): AstNode[] {
  const ctx = from && AstUtils.getContainerOfType(from, isBoundedContext);
  return librariesSeenFrom(ctx).flatMap((l) =>
    l.ctx.members.filter((m) => isEnumDecl(m) && m.values.some((v) => v.name === name)),
  );
}

/** The declarations of every library some context of `roots` uses, for a check
 *  that gathers every name the model can resolve. */
export function builtinsUsedIn(roots: readonly AstNode[]): readonly AstNode[] {
  const used = new Set<Library>();
  for (const ctx of contextsAmong(roots.flatMap((r) => (isModel(r) ? r.members : [r]))))
    for (const l of librariesSeenFrom(ctx)) used.add(l);
  return [...used].flatMap((l) => l.ctx.members);
}
