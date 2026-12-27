// ---------------------------------------------------------------------------
// The per-target symbol plan — the one place a DOMAIN construct's emitted
// identifier is decided.
//
// A `.ddd` name is spelled in generated code at its definition and at every
// use.  When each site formats the name itself, the copies drift: the TS
// domain-service function is DEFINED as `calcBase` while a sibling call
// spells `base`; a python method is escaped to `raise_` at its `def` while a
// caller spells `raise`.  The plan computes each spelling once, from the IR
// plus the target's tables, and both sides read it.
//
// What the plan decides, per target:
//   - escaping — reserved words, builtins a class body or module rebinds
//     (`src/util/target-identifiers.ts` holds the tables; the plan is their
//     only reader for domain constructs);
//   - in-scope resolution — a bare call inside a domain-service body naming a
//     sibling operation resolves to that operation's function;
//   - ambient collisions — a domain type whose name a namespace the unit
//     imports also exports (`.NET`: `TaskStatus`, `ServiceProvider`) is
//     bound to the domain type by an alias in each unit that sees both, and a
//     platform type the .NET emitters name (`DateTime`, the generated
//     `DomainException`) is spelled `global::` in a project with a domain
//     type of its simple name (`dotnetPlatformNameTaken`); a
//     Java domain type whose simple name `java.lang` or a framework import
//     owns in a unit (`String`, `Record`, `Page`, `Instant`) is spelled fully
//     qualified there (`javaAmbientClash`, read by the Java import finalizer);
//     a TypeScript module that binds a model type's name and also needs the
//     library or runtime symbol of that name imports the symbol under an
//     alias (`tsClashAlias`, read by the TypeScript import finalizer).
//
// Every rule moves ONLY a colliding name: a model without collisions emits
// exactly what it emitted before the plan existed.
// ---------------------------------------------------------------------------

import type { DomainServiceIR } from "../../ir/types/loom-ir.js";
import { servedPerContext } from "../../util/builtin-aggregates.js";
import {
  elixirLocal,
  escapeCsharpIdent,
  escapeJavaIdent,
  escapeTsIdent,
  lowerFirst,
  plural,
  pythonIdent,
  pythonModuleFn,
  snake,
  upperFirst,
} from "../../util/naming.js";
import { escapeTargetFieldMember, escapeTargetMember } from "../../util/target-identifiers.js";
import { DOTNET_IMPLICIT_USING_NAMESPACES, DOTNET_NAMESPACE_TYPES } from "./ambient-dotnet.js";
import { JAVA_LANG_TYPES } from "./ambient-java.js";
import { authorLocal } from "./ts-locals.js";

/** The targets whose domain layer spells names through the plan. */
export type SymbolTarget = "ts" | "csharp" | "java" | "python" | "elixir";

// ---------------------------------------------------------------------------
// Members and bindings
// ---------------------------------------------------------------------------

/** The names the node emitters write by hand into a function that also holds
 *  the author's bindings: their parameters, their locals, and the helpers they
 *  import by hand.  The names sweep (`test/sweeps/names.ts`) harvests every
 *  name of the generated modules, so one missing here fails there.
 *
 *  The names of `src/util/reserved-type-names.ts` are refused as type names on
 *  every target; these are accepted, and numbered in a scope that clashes. */
const TS_EMITTER_NAMES: ReadonlySet<string> = new Set([
  "body",
  "db",
  "deferredDispatcher",
  "events",
  "params",
  "requestLog",
  "requireJsonContentType",
  "result",
  "state",
  "tx",
  "x",
]);

/** The functions a repository module builds from a name of the model:
 *  `titledCriterion`, `orderFromDoc`. */
const TS_EMITTER_BUILT = /(?:Criterion|FromDoc)$/;

/** An author's binding as the node backend writes it, at its declaration and at
 *  every read: escaped where it is a reserved word, and marked where an emitter
 *  writes the same name, for `spellLocals` to settle per scope. */
export function tsBinding(name: string): string {
  return TS_EMITTER_NAMES.has(name) || TS_EMITTER_BUILT.test(name)
    ? authorLocal(name)
    : escapeTsIdent(name);
}

/** How one target spells a `.ddd` name in each identifier position.  Each
 *  slot is the target's single funnel for that position — casing and escaping
 *  both — so a definition and every use that read the same slot agree.
 *
 *  `binding` / `method` / `field` take the name as the target already cases
 *  it (python and elixir fold their snake casing in; ts / csharp / java
 *  leave the `.ddd` spelling).  `op` / `prop` / `type` / `stem` take the
 *  `.ddd` name as declared and own the casing too. */
export interface DomainNamer {
  /** A parameter, local or other plain binding. */
  readonly binding: (name: string) => string;
  /** A method or function member, at its declaration and every call. */
  readonly method: (name: string) => string;
  /** The instance member a field is read and written through. */
  readonly field: (name: string) => string;
  /** An aggregate / part operation or function, as the member the domain
   *  class DEFINES and every caller outside it (a workflow step, a handler,
   *  an application service) invokes. */
  readonly op: (name: string) => string;
  /** A field as the member a consumer outside the class reads or sets: the
   *  C# property, the java record component / accessor, the python attribute,
   *  the elixir struct key, the TS getter. */
  readonly prop: (name: string) => string;
  /** A `.ddd` name as the leading segment of a type-level identifier the
   *  target derives from it (`<Type>State`, `load<Type>`, a module segment). */
  readonly type: (name: string) => string;
  /** A `.ddd` name as the leading segment of a value-level identifier the
   *  target derives from it: a repository or service handle, a function
   *  (`<stem>Routes`, `run_<stem>`), a module file stem.  Unescaped — the
   *  site appends or prepends its own affix. */
  readonly stem: (name: string) => string;
}

/** The domain namer of every target.  The domain emitters (aggregate, part,
 *  value-object, enum, event and domain-service classes) and the workflow /
 *  handler emitters spell names only through these slots;
 *  `test/system/symbol-plan-census.test.ts` keeps the raw funnels and the
 *  casing helpers out of those files. */
export const DOMAIN_NAMES: Readonly<Record<SymbolTarget, DomainNamer>> = {
  ts: {
    binding: tsBinding,
    method: (n) => escapeTargetMember("ts", n),
    field: (n) => escapeTargetFieldMember("ts", n),
    op: (n) => escapeTargetMember("ts", lowerFirst(n)),
    prop: (n) => escapeTargetFieldMember("ts", n),
    type: upperFirst,
    stem: lowerFirst,
  },
  csharp: {
    binding: escapeCsharpIdent,
    method: escapeCsharpIdent,
    field: escapeCsharpIdent,
    op: upperFirst,
    prop: upperFirst,
    type: upperFirst,
    stem: lowerFirst,
  },
  java: {
    binding: escapeJavaIdent,
    method: escapeJavaIdent,
    field: escapeJavaIdent,
    op: escapeJavaIdent,
    prop: escapeJavaIdent,
    type: upperFirst,
    stem: lowerFirst,
  },
  python: {
    binding: pythonIdent,
    method: pythonIdent,
    field: pythonIdent,
    op: pythonIdent,
    prop: pythonIdent,
    type: upperFirst,
    stem: snake,
  },
  elixir: {
    binding: elixirLocal,
    method: elixirLocal,
    field: elixirLocal,
    op: snake,
    prop: snake,
    type: upperFirst,
    stem: snake,
  },
};

/** The private slot a TypeScript entity class keeps a declared field or
 *  containment in: `_<name>`.  The class also keeps members of its own under
 *  an underscore (`_events`, `_parentId`, `_streamVersion`, `_apply<Event>`,
 *  …), and repositories call several of them, so the class's own spelling
 *  stands and the author's slot moves (`events` → `_events_`).  Every site
 *  that declares, reads or writes a slot spells it here. */
export function tsBackingSlot(name: string): string {
  return TS_CLASS_SLOTS.has(name) || /^apply[A-Z]/.test(name) ? `_${name}_` : `_${name}`;
}

/** The entity class's own `_<word>` members (`typescript/emit/aggregate.ts`),
 *  without the underscore.  `_apply<Event>` / `_applyVersion` / `_apply*Stamps`
 *  are the `apply…` prefix above.  `_assertInvariants`, `_createBody` and
 *  `_supplied` step aside for the author's slot instead: nothing outside the
 *  class names them. */
const TS_CLASS_SLOTS: ReadonlySet<string> = new Set([
  "adoptStreamTenant",
  "apply",
  "events",
  "foldOrdinal",
  "foldPartId",
  "init",
  "parentId",
  "provTraces",
  "raiseEvent",
  "runtimeEffect",
  "streamVersion",
]);

/** A python MODULE-LEVEL function for a `.ddd` name — the member spelling,
 *  further escaped when it would rebind a builtin for the whole module. */
export const pythonModuleFnName: (name: string) => string = pythonModuleFn;

// ---------------------------------------------------------------------------
// OpenAPI operationIds
// ---------------------------------------------------------------------------

export type { OpIdTokens } from "../../util/openapi-ids.js";
/** The operationId every backend stamps on an operation is decided once, as
 *  an ordered token array (`src/util/openapi-ids.ts`, which the language
 *  layer's typing pass reads too), and each backend renders it in its own
 *  idiom with `camelId` / `snakeId`.  The emitters read the deciders from
 *  here; `test/system/symbol-plan-census.test.ts` refuses an operationId
 *  spelled by hand. */
export {
  camelId,
  opCreate,
  opDestroy,
  opFind,
  opGetById,
  opHandler,
  opList,
  opOperation,
  opProjection,
  opProjectionGet,
  opProjectionList,
  opUpdate,
  opWorkflowInstanceById,
  opWorkflowInstances,
  snakeId,
} from "../../util/openapi-ids.js";

// ---------------------------------------------------------------------------
// OpenAPI schema component names
// ---------------------------------------------------------------------------

/** The schema names derived from a domain name.  Each one is at once a class
 *  or type every backend emits, the component its published spec names, and
 *  the type the frontend clients import, so the three agree only when they
 *  read one decider, which the validator reads too. */
export { COMPONENT_NAMES as SCHEMA_NAMES } from "../../ir/util/component-names.js";

// ---------------------------------------------------------------------------
// Domain-service operations
// ---------------------------------------------------------------------------

/** The TS function a domain-service operation is DEFINED as, and the
 *  spelling every call from inside its own service body uses.  TS emits
 *  every service of a context into one module of free functions, so the
 *  operation is qualified by its service (`pricingQuote`): two services may
 *  declare the same operation name.  Where the joined words of two services
 *  meet (`Tax.rateFor`, `TaxRate.for`), an underscore keeps them apart.
 *  Reserved spelling, settled by `spellLocals`: `Rating.quote` may bind a
 *  `let ratingPremium = premium(x)` of its own. */
export function tsServiceOpFn(
  services: readonly Pick<DomainServiceIR, "name" | "operations">[],
  service: string,
  op: string,
): string {
  const join = (s: string, o: string): string => `${lowerFirst(s)}${upperFirst(o)}`;
  const name = join(service, op);
  const wanted = services.flatMap((s) => s.operations.filter((o) => join(s.name, o.name) === name));
  return `__${wanted.length > 1 ? `${lowerFirst(service)}_${lowerFirst(op)}` : name}__0`;
}

/** Resolves a bare call name inside one of `service`'s TS operation bodies:
 *  a sibling operation's name → its {@link tsServiceOpFn}; anything else →
 *  `undefined` (the caller spells it as written). */
export function tsServiceSiblingScope(
  services: readonly Pick<DomainServiceIR, "name" | "operations">[],
  service: Pick<DomainServiceIR, "name" | "operations">,
): (name: string) => string | undefined {
  const ops = new Map(
    service.operations.map((o) => [o.name, tsServiceOpFn(services, service.name, o.name)]),
  );
  return (name) => ops.get(name);
}

// ---------------------------------------------------------------------------
// Database tables and repositories (TypeScript)
// ---------------------------------------------------------------------------

/** The drizzle column and table builders a schema module calls. */
const DRIZZLE_BUILDERS = [
  "pgTable",
  "pgSchema",
  "text",
  "integer",
  "bigint",
  "bigserial",
  "numeric",
  "boolean",
  "timestamp",
  "date",
  "uuid",
  "index",
  "uniqueIndex",
  "primaryKey",
  "jsonb",
  "customType",
] as const;

const SCHEMA_MODULE_NAMES: ReadonlySet<string> = new Set([
  ...DRIZZLE_BUILDERS,
  "sql",
  "requireCurrentUser",
]);

/** The constant a context's `schema.ts` declares for the table of `owner` (an
 *  aggregate, part, workflow or projection), which every query reads as
 *  `schema.<const>`: its plural, escaped where that is a reserved word
 *  (`New` → `new_`), a name the module calls (`Text` → `text_`) or the form of
 *  a `tsPgSchemaConst` (`SalesSchema` → `salesSchema_`).  The database table
 *  keeps its name. */
export function tsTableConst(owner: string): string {
  const name = lowerFirst(plural(owner));
  return SCHEMA_MODULE_NAMES.has(name) || name.endsWith(PG_SCHEMA_SUFFIX)
    ? `${name}_`
    : escapeTsIdent(name);
}

/** The constant for the table of `agg` as context `ctx` declares it.  A built-in
 *  several contexts hold has one per holder (`auditEntriesOfSales`): the host's
 *  schema re-exports every context's, and drops a name two of them export. */
export function tsHeldTableConst(
  agg: { readonly name: string; readonly builtin?: boolean },
  ctx: { readonly name: string },
): string {
  const table = tsTableConst(agg.name);
  return servedPerContext(agg) ? `${table}Of${upperFirst(ctx.name)}` : table;
}

const PG_SCHEMA_SUFFIX = "Schema";

/** The constant `schema.ts` declares for the Postgres schema `schemaName`
 *  (`sales_eu` → `salesEuSchema`).  No table constant ends in the suffix, so a
 *  context `Orders` and its aggregate `Order` keep two names. */
export function tsPgSchemaConst(schemaName: string): string {
  const camel = lowerFirst(
    schemaName
      .split(/[^a-zA-Z0-9]/)
      .filter(Boolean)
      .map((part, i) => (i === 0 ? part : part[0]!.toUpperCase() + part.slice(1)))
      .join(""),
  );
  return `${camel}${PG_SCHEMA_SUFFIX}`;
}

/** The members every node repository class holds beside its finds. */
const REPOSITORY_MEMBERS: ReadonlySet<string> = new Set([
  "_loadAll",
  "_writeAppended",
  "all",
  "constructor",
  "delete",
  "findAll",
  "findById",
  "findManyByIds",
  "findPage",
  "getById",
  "hydrate",
  "insert",
  "readEventStream",
  "remove",
  "save",
  "toWire",
  "toWireMasked",
  "work",
]);

/** The repository method that runs query-time projection `projection`. */
export function tsProjectionFind(projection: string): string {
  const name = lowerFirst(projection);
  return REPOSITORY_MEMBERS.has(name) ? `${name}_` : name;
}

/** The repository method that runs one page of it. */
export function tsProjectionPageFind(projection: string): string {
  return `${lowerFirst(projection)}Page`;
}

/** The variable or parameter a function holds the repository `repoName` in.  A
 *  repository is named by its aggregate's plural, which may be a reserved word. */
export function tsRepoHandle(repoName: string): string {
  return tsBinding(lowerFirst(repoName));
}

/** A method's name in an interface: `new(…)` there is a constructor signature,
 *  so that name is quoted.  Classes and calls spell it bare. */
export function tsSignatureName(name: string): string {
  return name === "new" ? JSON.stringify(name) : name;
}

// ---------------------------------------------------------------------------
// Ambient type collisions (.NET)
// ---------------------------------------------------------------------------

/** The namespaces a C# compilation unit imports by simple name: the Web SDK's
 *  implicit usings plus every top-level `using N;` it writes (aliases and
 *  `using static` import no simple names of a namespace). */
export function dotnetImportedNamespaces(src: string): string[] {
  const explicit = [...src.matchAll(/^using[ \t]+([A-Za-z_][\w.]*)[ \t]*;/gm)].map((m) => m[1]);
  return [...DOTNET_IMPLICIT_USING_NAMESPACES, ...explicit];
}

/** True when one of `imported` brings a framework type named `name` into
 *  scope — so a domain type of that name, imported into the same unit, is
 *  ambiguous (CS0104: `TaskStatus` against `System.Threading.Tasks`,
 *  `ServiceProvider` against `Microsoft.Extensions.DependencyInjection`). */
export function dotnetAmbientClash(name: string, imported: readonly string[]): boolean {
  return imported.some((ns) => AMBIENT_BY_NS.get(ns)?.has(name) ?? false);
}

/** True when any imported namespace could clash with `name` — the cheap
 *  project-wide prefilter for {@link dotnetAmbientClash}. */
export function isDotnetAmbientTypeName(name: string): boolean {
  return ALL_AMBIENT.has(name);
}

/** True when a platform type the generated code references by `name` (a BCL
 *  type such as `DateTime`, or a type the project generates for itself such as
 *  `DomainException`) must be spelled `global::`-qualified because a domain type
 *  of the project — `projectTypes`, its declared simple names — takes that
 *  name.  The domain type keeps the bare name. */
export function dotnetPlatformNameTaken(name: string, projectTypes: ReadonlySet<string>): boolean {
  return projectTypes.has(name);
}

/** True when `name` is the root namespace of an assembly the generated
 *  projects reference (`System`, `Microsoft`, `OpenTelemetry`): the global
 *  namespace's member of that name is found before any `using`, so a domain
 *  type of the name is reached through an alias in each unit that names it,
 *  and that unit spells the namespace `global::` (`dotnet/bcl-collision.ts`). */
export function isDotnetRootNamespace(name: string): boolean {
  return ROOT_NAMESPACES.has(name);
}

const ROOT_NAMESPACES: ReadonlySet<string> = new Set(
  [...Object.keys(DOTNET_NAMESPACE_TYPES), ...DOTNET_IMPLICIT_USING_NAMESPACES].map(
    (ns) => ns.split(".")[0]!,
  ),
);

const AMBIENT_BY_NS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(DOTNET_NAMESPACE_TYPES).map(([ns, names]) => [ns, new Set(names)]),
);
const ALL_AMBIENT: ReadonlySet<string> = new Set(Object.values(DOTNET_NAMESPACE_TYPES).flat());

// ---------------------------------------------------------------------------
// Ambient type collisions (Java)
// ---------------------------------------------------------------------------

/** True when a domain type named `name`, referenced from a unit whose
 *  single-type imports bind `imported` (simple name → fully-qualified name),
 *  must be spelled fully qualified there: `java.lang` is implicit and cannot be
 *  un-imported (`String`, `Record`, `Error`), and a framework type the unit
 *  imports by name (`Page`, `Instant`, `Column`) owns the simple name.  The
 *  bare name then keeps meaning the platform type in that unit.  `fqn` is the
 *  domain type's own name, which never clashes with itself. */
export function javaAmbientClash(
  name: string,
  fqn: string,
  imported: ReadonlyMap<string, string>,
): boolean {
  if (JAVA_LANG.has(name)) return true;
  const bound = imported.get(name);
  return bound !== undefined && bound !== fqn;
}

/** True when `name` is a `java.lang` type — in scope in every Java unit. */
export function isJavaLangTypeName(name: string): boolean {
  return JAVA_LANG.has(name);
}

const JAVA_LANG: ReadonlySet<string> = new Set(JAVA_LANG_TYPES);

// ---------------------------------------------------------------------------
// Import clashes (TypeScript)
// ---------------------------------------------------------------------------

/** The local name a TypeScript module imports a library or runtime symbol
 *  under when a model type of the same name is bound in that module: the
 *  symbol's name behind an underscore (`HTTPException` → `_HTTPException`),
 *  repeated until it is free in the module.  The model type keeps its name;
 *  only the module that meets both spells the alias, so a model without such a
 *  clash emits exactly what it emitted before. */
export function tsClashAlias(name: string, taken: ReadonlySet<string>): string {
  let alias = `_${name}`;
  while (taken.has(alias)) alias = `_${alias}`;
  return alias;
}

// ---------------------------------------------------------------------------
// Runtime names
// ---------------------------------------------------------------------------

export * from "./runtime-names.js";
