// Macro expander.
//
// Runs as a `DocumentState.IndexedContent` listener on the shared
// `DocumentBuilder` — same hook point that scaffold expansion uses
// today.  For every `with X(...)` clause attached to an aggregate
// or ui block, we:
//
//   1. Look up `X` in the macro registry.
//   2. Parse and type-check the call's arguments against the
//      macro's declared `params`, filling defaults.
//   3. Bind a fresh OriginToken keyed to this MacroCall's CST node.
//   4. Invoke `expand()` inside `_withOrigin(...)` so factory-
//      produced nodes auto-tag.
//   5. Splice the returned members into the host's members[] array
//      (wiring `$container`/`$containerProperty`/`$containerIndex`).
//   6. Collect `mark(...)` results out-of-band on a side-table the
//      lowerer reads to populate `AggregateIR.flags`.
//
// Validation diagnostics (unknown macro, bad arg type, target-kind
// mismatch) emit to the document's parseResult diagnostics so the
// validator surfaces them with the rest.
//
// Phase ordering after we mutate (same as scaffold expander):
//   IndexedContent (=2) ← we run here, after it
//   ComputedScopes (=3) — local scope walks the (expanded) members
//   Linked        (=4) — cross-references inside synthesised
//                          members resolve through standard machinery
//   Validated     (=6)

import type { AstNode, LangiumDocument } from "langium";
import { AstUtils, DocumentState } from "langium";
import type { LangiumSharedServices } from "langium/lsp";
import { diagMessage } from "../diagnostics/messages.js";
import { contextMembers, redecideBuiltins } from "../language/builtin-libraries.js";
import {
  composedFor,
  contextsAmong,
  declarationsIn,
  readingLastGood,
  rootToRead,
} from "../language/composed-roots.js";
import { callWord, headerCalls, hostHeader, wordedCalls } from "../language/decl-header.js";
import {
  type Aggregate,
  type Api,
  type BoundedContext,
  type Capability,
  type Create as CreateDecl,
  type Deployable,
  type EventDecl,
  isAggregate,
  isApi,
  isAppliedCapability,
  isBoundedContext,
  isCapability,
  isCriterion,
  isDeployable,
  isEventDecl,
  isFrameClause,
  isMemberSuffix,
  isNameRef,
  isObserveDecl,
  isPolicyDecl,
  isPostfixChain,
  isProjection,
  isProperty,
  isRetrieval,
  isRolesBlock,
  isSubdomain,
  isSystem,
  isTenancyBlock,
  isTenancyEntry,
  isUi,
  isUserBlock,
  isWorkflow,
  type MacroArg,
  type MacroArgCall,
  type MacroCall,
  type Model,
  type PrimitiveType,
  type Property,
  type TenancyEntry,
  type TypeRef,
  type Ui,
} from "../language/generated/ast.js";
import { projectLanguage } from "../language/language-terms.js";
import { originOf } from "../language/macro-origin.js";
import { REPLACED_PAGE_MACROS } from "../language/scaffold-api.js";
import {
  boundDecl,
  boundEntry,
  type DeclaredTenancy,
  declaredTenancies,
  isBoundDecl,
  projectMembers,
  spelledAt,
  type TenancyDecl,
  tenancyAt,
} from "../language/tenancy-scope.js";
import { ambiguity } from "../language/validators/ambiguous-names.js";
import { servedByLiveTargets } from "../platform/reads-through-apis.js";
import { CAPABILITIES_TAG, FILTER_ORIGIN_TAG } from "../util/capability-tag.js";
import { inLanguageOf, snake } from "../util/naming.js";
import { observesReads } from "../util/observe-ambient.js";
import { PLANNED_MACRO_NAMES } from "../util/planned-builtin-names.js";
import {
  ACCESS_RECORD_CAPABILITY,
  CURRENT_TENANT_ACCESSOR,
  FOUNDER_MUST_BE_ADDRESS,
  INVITE_EMAIL_SHAPE,
  NOT_BLANK_SHAPE,
} from "../util/principal.js";
import { ROW_VERSION_COLUMN, ROW_VERSION_FIELD } from "../util/row-version.js";
import { DEFAULT_TENANT_CLAIM, TENANT_FIELD } from "../util/tenant-names.js";
import { readArgBool, readArgInt, readArgRef, readArgRefs, readArgString } from "./api/_read.js";
import type {
  FieldsCall,
  MacroDefinition,
  MacroFacts,
  MacroTarget,
  OriginToken,
  ParamSpec,
  ParamType,
  RefKinds,
} from "./api/define.js";
import {
  _withOrigin,
  emitStmt,
  eventDecl,
  field,
  idRef,
  memberAccess,
  nameRef,
  nullLit,
  param,
  preconditionStmt,
  primType,
  selfId,
} from "./api/factories.js";
import { binaryExpr, stringLit } from "./api/ui-factories.js";
import { expandPageMacros } from "./page-macros.js";
import { builtinCapabilities } from "./prelude.js";
import { allMacros, lookupMacro } from "./registry.js";
import { aggregateRepositories, rewriteAggregateReads } from "./stdlib/aggregate-repositories.js";
import { eventStreamUnions } from "./stdlib/event-stream-union.js";
import { writeRegistrySearch } from "./stdlib/registry-search.js";
import { clearNamingScope, setNamingScope } from "./stdlib/scaffold/_operation-names.js";
import { tenancyFacts } from "./tenancy-facts.js";

// The deep-clone reference rebuilder `copyAstNode` expects — the
// language Linker's `buildReference`.  A capability's members are cloned
// once per implementing aggregate (the same AST node can't live under N
// parents), and each cloned cross-reference (e.g. a `createdBy: User`
// type ref) is rebuilt here so the Linked phase resolves it normally.
type BuildRef = Parameters<typeof AstUtils.copyAstNode>[1];

// Capability members are cloned with PLAIN `{ $refText }` references (the shape
// the macro factories' `makeRef` produces), NOT the Linker's `buildReference`.
// A plain reference resolves leniently — lowering reads `$refText` directly and
// the linker never surfaces a "could not resolve" diagnostic — matching the
// field/filter/stamp macros these capabilities replace.  A linker-built
// reference would instead report unresolved targets the macro silently tolerated
// (e.g. an `attributed` `createdBy: User id` in a model with no `User` aggregate).
const buildCapabilityRef: BuildRef = (_node, _property, _refNode, refText) =>
  ({ $refText: refText }) as never;

// Side-table mechanism removed: capabilities are now first-class
// AST members (FilterDecl / StampDecl / AppliedCapability) spliced into
// the host's `members[]` array, indistinguishable from user-written
// ones.  Lowering reads structurally — see `lowerAggregate` and
// `lowerContext` in `src/ir/lower/lower.ts`.

// ---------------------------------------------------------------------------
// Diagnostic accumulation — surfaced through document parseResult.
// ---------------------------------------------------------------------------

interface ExpansionDiagnostic {
  severity: "error" | "warning";
  /** `loom.*` diagnostic code.  REQUIRED — a codeless refusal reaches the user
   *  as `loom.unknown` (see `src/api/report.ts`), which the playground, the
   *  `--json` surfaces, the MCP catalog and the docs tables cannot key on.
   *  Typing it as required is the ratchet: a new expansion diagnostic will not
   *  compile until it names its code. */
  code: `loom.${string}`;
  message: string;
  node: object;
  property?: string;
}

/** The retired capability name; it answers with the split, whether the
 *  author applies, declares or bypasses it. */
export const RETIRED_AUDITABLE = "auditable";

/** The retired spelling of {@link OPTIMISTIC_CONCURRENCY}. */
const RETIRED_VERSIONED = "versioned";
const OPTIMISTIC_CONCURRENCY = "optimisticallyConcurrent";

/** Macro names the language dropped, each mapped to the name that replaces it. */
const RETIRED_MACRO_NAMES: Readonly<Record<string, string>> = {
  crudish: "crud",
  scaffoldHandlers: "handlers",
  scaffoldGet: "getHandler",
  scaffoldPaged: "pagedHandler",
  scaffoldApi: "routes",
  scaffoldGetApi: "getRoute",
  scaffoldPagedApi: "pagedRoute",
  scaffoldDashboard: "dashboard",
  shareable: "sharing",
  scaffoldDisclosures: "disclosuresHandler",
  scaffoldDisclosuresApi: "disclosuresRoute",
  softDeleteByDefault: "softDelete",
};

const _diagnosticsByRoot = new WeakMap<AstNode, ExpansionDiagnostic[]>();

/** What the macro expansion of `root` reported.  Kept for as long as the AST is: a
 *  document that is only linked again validates again, and does not expand again. */
export function macroDiagnostics(root: AstNode): readonly ExpansionDiagnostic[] {
  return _diagnosticsByRoot.get(root) ?? [];
}

function recordDiagnostic(doc: LangiumDocument, d: ExpansionDiagnostic): void {
  const root = doc.parseResult.value;
  let list = _diagnosticsByRoot.get(root);
  if (!list) {
    list = [];
    _diagnosticsByRoot.set(root, list);
  }
  list.push(d);
}

// ---------------------------------------------------------------------------
// Service registration
// ---------------------------------------------------------------------------

/** The document roots macro expansion has already written into.  Langium
 *  announces a phase again for every document resting at it, so a build
 *  cancelled between this phase and the next leaves its documents to be
 *  announced a second time by the next build — with the AST that already holds
 *  the synthesised members.  An edit parses a new root, which expands afresh. */
const _expandedRoots = new WeakSet<AstNode>();

/** The order of the expansion: when each call ran, and during which call each spliced
 *  node was written. */
let _clock = 0;
const _ranAt = new WeakMap<object, number>();
const _writtenAt = new WeakMap<object, number>();

/** Runs `body` over the project as it was when `call` expanded: what that call and the
 *  ones after it wrote is taken out, and put back afterwards.  A macro reads what it
 *  finds beside it, so a second run (`unfold`) writes the same only from the same
 *  start. */
export function asBefore<T>(call: MacroCall, body: () => T): T {
  const ran = _ranAt.get(call);
  if (ran === undefined) return body();
  const taken: { owner: Record<string, unknown>; key: string; list: unknown[] }[] = [];
  const root = AstUtils.findRootNode(call) as Model;
  for (const r of [root, ...composedFor(root)]) {
    const nodes: object[] = [...AstUtils.streamAst(r)];
    for (const node of nodes) {
      const owner = node as Record<string, unknown>;
      for (const key of ["members", "routes", "statuses"]) {
        const list = owner[key];
        if (!Array.isArray(list)) continue;
        const kept = list.filter((m) => (_writtenAt.get(m) ?? 0) < ran);
        if (kept.length === list.length) continue;
        taken.push({ owner, key, list });
        owner[key] = kept;
      }
    }
  }
  try {
    return body();
  } finally {
    for (const { owner, key, list } of taken) owner[key] = list;
  }
}

export function registerMacroExpander(shared: LangiumSharedServices): void {
  shared.workspace.DocumentBuilder.onBuildPhase(DocumentState.IndexedContent, async (docs) => {
    expandDocuments(docs, shared);
  });
}

/** Expand the macros of `docs`, once per parsed root.  Another file is read as it last
 *  parsed without an error (`readingLastGood`). */
export function expandDocuments(
  docs: readonly LangiumDocument[],
  shared: LangiumSharedServices,
): void {
  const expanded: { root: Model; doc: LangiumDocument }[] = [];
  const expand = (): void => {
    const late: (() => void)[] = [];
    for (const doc of docs) {
      const root = doc.parseResult.value as Model | undefined;
      // Macros name handlers and routes through `plural()`, so each sweep runs
      // in the dictionary of the document's own project.
      if (!root || _expandedRoots.has(root)) continue;
      _expandedRoots.add(root);
      expanded.push({ root, doc });
      const finish = inLanguageOf(projectLanguage(root), () => expandModel(root, doc, shared));
      late.push(() => inLanguageOf(projectLanguage(root), finish));
    }
    // A `late` macro (`routes(of: S)`, `home`) reads what the other
    // clauses wrote, which may sit in a document listed after its own.
    for (const run of late) run();
    // The macros inside page bodies come last: `pages` writes them, and they read
    // the finished aggregates.
    for (const { root, doc } of expanded)
      inLanguageOf(projectLanguage(root), () =>
        expandPageMacros(root, buildInventory(root, shared), (d) => recordDiagnostic(doc, d)),
      );
  };
  try {
    readingLastGood(expand);
  } finally {
    for (const { root } of expanded) clearNamingScope(root);
  }
}

// ---------------------------------------------------------------------------
// Per-document named-declaration inventory.
//
// Macro args of kind `ref` / `refList` reference declarations by
// name (`has pages(of: [SalesApi, StockApi])`).  By the
// IndexedContent phase — where the expander runs — Langium's
// linker hasn't resolved cross-references yet, so `ref.ref` is
// undefined.  We do our own lookup against this inventory built
// from a single AST walk.
//
// Built lazily per document and per expansion pass (not cached
// across builds) so that re-expansion after a user edit sees the
// fresh AST.

/** Every declaration of a kind by its name: two contexts may each hold one. */
type Declared = Map<string, AstNode[]>;

interface Inventory {
  Aggregate: Declared;
  Subdomain: Declared;
  BoundedContext: Declared;
  Workflow: Declared;
  Projection: Declared;
  ValueObject: Declared;
  EnumDecl: Declared;
  /** Reusable predicate specifications (`criterion X(...) of T = …`) keyed by
   * name — the `of:` target of `pagedHandler` / `pagedRoute`. */
  Criterion: Declared;
  /** Named query bundles (`retrieval X(...) of T { … }`) keyed by name — the
   * other `of:` target of `pagedHandler` / `pagedRoute`. */
  Retrieval: Declared;
  /** FUNCTION-form authorization predicates (`policy X(...): bool = …`) keyed
   * by name — the `requires:` target of `crud`.  The read-ladder form
   * (`policy { allow local on X }`) is deliberately excluded: it has no name
   * to call and is not a boolean gate, so a macro that splices
   * `requires <Name>()` must never resolve one. */
  Policy: Declared;
  /** Declared permissions (`permissions { ordersRead }`) keyed by name — the
   *  `manage:` target of `tenantMembership` and `partnership`. */
  Permission: Declared;
  /** The `roles { … }` catalogue's role names. */
  Role: Declared;
  /** Api declarations keyed by name — the `of:` target of the ui's `pages`. */
  Api: Declared;
  /** Typed capability declarations (typed-capabilities.md) keyed by name.
   * A `with <cap>` clause resolves against this when no macro matches. */
  Capability: Map<string, Capability>;
  /** The tenancies of the project the document belongs to, by their written
   *  names: macro expansion runs before linking. */
  tenancies: readonly DeclaredTenancy[];
  /** The `user { id: <T> }` field's type, when the workspace declares one. */
  userIdType?: TypeRef;
  /** The `user { … }` block's field names, when the workspace declares one. */
  userFields?: Set<string>;
  /** Every deployable, and each ui's own `framework:`, by name. */
  deployables: Map<string, Deployable>;
  uiFrameworks: Map<string, string | undefined>;
  /** The hosts this pass has already expanded.  A sibling a macro emits is
   *  expanded when it is spliced, and the first sweep's live AST stream then
   *  reaches it again; expanding it twice would apply its capabilities twice. */
  expanded: WeakSet<AstNode>;
}

function buildInventory(model: Model, shared?: LangiumSharedServices): Inventory {
  const inv: Inventory = {
    Aggregate: new Map(),
    Subdomain: new Map(),
    BoundedContext: new Map(),
    Workflow: new Map(),
    Projection: new Map(),
    ValueObject: new Map(),
    EnumDecl: new Map(),
    Criterion: new Map(),
    Retrieval: new Map(),
    Policy: new Map(),
    Permission: new Map(),
    Role: new Map(),
    Api: new Map(),
    Capability: new Map(),
    deployables: new Map(),
    uiFrameworks: new Map(),
    expanded: new WeakSet(),
    tenancies: [],
  };
  // What a file outside the project declares gives way to the project's own.
  const outside = new Set<AstNode>();
  // What a project states about itself (who it serves, its tenancy, its user).
  const stateFact = (node: AstNode): void => {
    if (isUi(node)) inv.uiFrameworks.set(node.name, node.framework);
    else if (isDeployable(node)) inv.deployables.set(node.name, node);
    else if (isUserBlock(node)) {
      const id = node.fields.find((f) => f.name === "id");
      if (id?.type) inv.userIdType = id.type;
      inv.userFields = new Set(node.fields.map((f) => f.name));
    }
  };
  const scan = (root: Model, own: boolean): void => {
    const declare = (into: Declared, name: string | undefined, node: AstNode): void => {
      if (name === undefined) return;
      const known = into.get(name) ?? [];
      if (!own) outside.add(node);
      into.set(name, [...(own ? known.filter((n) => !outside.has(n)) : known), node]);
    };
    for (const node of declarationsIn(root)) {
      if (own) stateFact(node);
      // Permissions and roles stand in a block of their own.
      if (isSubdomain(node))
        for (const p of node.permissions.flatMap((b) => b.decls))
          declare(inv.Permission, p.name, p);
      else if (isRolesBlock(node)) for (const r of node.decls) declare(inv.Role, r.name, r);
      const named = node as AstNode & { name?: string };
      if (typeof named.name !== "string") continue;
      if (isAggregate(node)) declare(inv.Aggregate, named.name, node);
      else if (isSubdomain(node)) declare(inv.Subdomain, named.name, node);
      else if (isBoundedContext(node)) declare(inv.BoundedContext, named.name, node);
      else if (isWorkflow(node)) declare(inv.Workflow, named.name, node);
      else if (isProjection(node)) declare(inv.Projection, named.name, node);
      else if (node.$type === "ValueObject") declare(inv.ValueObject, named.name, node);
      else if (node.$type === "EnumDecl") declare(inv.EnumDecl, named.name, node);
      else if (isCriterion(node)) declare(inv.Criterion, named.name, node);
      else if (isRetrieval(node)) declare(inv.Retrieval, named.name, node);
      // Function form only — `returnType` present discriminates
      // `policy X(): bool = …` from the read-ladder `policy X { … }`.
      else if (isPolicyDecl(node) && node.returnType) declare(inv.Policy, named.name, node);
      else if (node.$type === "Api") declare(inv.Api, named.name, node);
      else if (isCapability(node)) inv.Capability.set(named.name, node);
    }
  };
  // A later scan wins a name collision: the rest of the workspace first, then
  // the import closure, then this document.  Scanning the closure lets a macro
  // ref-list argument (e.g. `pages(of: [SalesApi])`) resolve a
  // `subdomain` declared in another file, which the implicit-system composition
  // then folds into the one project system.  A file outside the closure is no
  // part of the project, so it contributes no fact: a copy of the model would
  // otherwise apply its tenancy entries a second time.
  const project = composedFor(model);
  for (const doc of shared?.workspace.LangiumDocuments.all ?? []) {
    if (doc === model.$document) continue;
    const root = rootToRead(doc);
    if (root && !project.includes(root)) scan(root, false);
  }
  for (const root of [...project, model]) scan(root, true);
  inv.tenancies = declaredTenancies(projectMembers(model, project));
  return inv;
}

// ---------------------------------------------------------------------------
// Walk + expand
// ---------------------------------------------------------------------------

/** The first sweep of one document: every clause but the `late` ones.  Returns
 *  the second sweep, to run once every document of the build had its first. */
function expandModel(
  model: Model,
  doc: LangiumDocument,
  shared?: LangiumSharedServices,
): () => void {
  // Inventory shared across all macro expansions in this pass —
  // O(N) AST walk once, instead of once per ref-list arg.  Workspace-aware
  // so a macro ref-list can name a declaration in a sibling file.
  const inv = buildInventory(model, shared);
  setNamingScope(model, [...composedFor(model), model]);
  // Merge the built-in capability prelude into the inventory — a user-declared
  // capability of the same name already populated `inv` and wins (default, not
  // override).  Cheap and side-effect-free, so unconditional.
  for (const [name, cap] of builtinCapabilities()) {
    if (!inv.Capability.has(name)) inv.Capability.set(name, cap);
  }
  // A macro wins a name collision with a capability, so a capability named
  // like a macro would never be applied anywhere.
  for (const node of declarationsIn(model)) {
    if (isCapability(node) && lookupMacro(node.name)) {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.capability-shadowed-by-macro",
        message: diagMessage("loom.capability-shadowed-by-macro", { name: node.name }),
        node,
        property: "name",
      });
    } else if (isCapability(node) && PLANNED_MACRO_NAMES.has(node.name)) {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.capability-shadowed-by-macro",
        message: diagMessage("loom.capability-shadowed-by-macro#planned", { name: node.name }),
        node,
        property: "name",
      });
    }
  }
  // Every aggregate is read through its own name: give each one its repository
  // node and respell the reads, before any macro looks for a repository.
  if (!hasSyntaxErrors(doc)) {
    spliceAggregateRepositories(model);
    rewriteAggregateReads(model);
  }
  const buildRef = buildCapabilityRef;
  // streamAllContents walks the AST via `$container`-respecting
  // traversal — safe from cycle-via-parent-pointer recursion.
  for (const node of AstUtils.streamAllContents(model)) {
    if (isAggregate(node)) expandHost(node, "aggregate", doc, inv, buildRef);
    else if (isBoundedContext(node)) expandHost(node, "context", doc, inv, buildRef);
    else if (isApi(node)) expandHost(node, "api", doc, inv, buildRef);
    else if (isEventDecl(node)) checkEventHeader(node, doc, inv);
  }
  redecideContextBuiltins(model);
  return () => expandLate(model, doc, inv);
}

function expandLate(model: Model, doc: LangiumDocument, inv: Inventory): void {
  const buildRef = buildCapabilityRef;
  // A ui comes after the contexts it shows, those of other files included: its
  // scaffolded frame asks which handlers they carry (`stdlib/scaffold/_frame.ts`).
  for (const node of declarationsIn(model).filter(isUi)) {
    expandHost(node, "ui", doc, inv, buildRef);
  }
  // An aggregate the first sweep spliced in (a `<X>Share` of `has sharing`) is
  // read through its own name like any other, and a `late` macro serves only
  // the aggregates that have their repository.
  if (!hasSyntaxErrors(doc)) spliceAggregateRepositories(model);
  // Second sweep: `late` macros (they read the finished aggregate surface of
  // their scope), now that every aggregate's own `with` clause has spliced.
  for (const node of declarationsIn(model)) {
    const kind = isUi(node)
      ? "ui"
      : isBoundedContext(node)
        ? "context"
        : isApi(node)
          ? "api"
          : undefined;
    if (!kind) continue;
    for (const call of headerCalls(hostHeader(node))) {
      if (isLateCall(call, kind)) expandOneCall(call, node as never, kind, doc, inv, buildRef);
    }
    // A recovered AST (the document has a syntax error) can lack a member's
    // type, so no contract is derived from it; the syntax error is reported.
    if (kind === "context" && !hasSyntaxErrors(doc)) {
      const unions = eventStreamUnions(node as BoundedContext);
      if (unions.length > 0) spliceIntoTarget(node, unions);
    }
  }
  // Aggregates a macro spliced in (siblings) are read through their own name too.
  if (!hasSyntaxErrors(doc)) {
    spliceAggregateRepositories(model);
    rewriteAggregateReads(model);
  }
  redecideContextBuiltins(model);
  void isSystem; // imported for symmetry with future system-level macros
}

function redecideContextBuiltins(model: Model): void {
  for (const ctx of contextsAmong(model.members)) redecideBuiltins(ctx);
}

/** Give every aggregate that has none its repository node. */
function spliceAggregateRepositories(model: Model): void {
  for (const ctx of contextsAmong(model.members)) {
    const repos = aggregateRepositories(ctx);
    if (repos.length > 0) spliceIntoTarget(ctx, repos);
  }
}

function hasSyntaxErrors(doc: LangiumDocument): boolean {
  return doc.parseResult.lexerErrors.length > 0 || doc.parseResult.parserErrors.length > 0;
}

/** The macro each `tenancy using` entry kind applies to the aggregate it binds. */
const TENANCY_ENTRY_MACROS: Readonly<Record<string, string>> = {
  membership: "tenantMembership",
  partnership: "partnership",
};

/** The entry's binding as a call of its kind's macro: the written call
 *  (`Partner(manage: orgsLink)`) under the macro's name, so its arguments bind
 *  and its diagnostics land on the entry as they would on a `with` call. */
function tenancyEntryCall(entry: TenancyEntry): MacroCall | undefined {
  const macro = TENANCY_ENTRY_MACROS[entry.kind];
  if (!macro || !entry.binding) return undefined;
  return Object.assign(Object.create(Object.getPrototypeOf(entry.binding)), entry.binding, {
    name: macro,
  }) as MacroCall;
}

/** The `tenancy using` entries of `agg`'s tenancy that bind it, each as a call of its
 *  kind's macro. */
function entriesBinding(
  agg: Aggregate,
  tenancies: readonly DeclaredTenancy[],
): { entry: TenancyEntry; call: MacroCall }[] {
  const tenancy = tenancyAt(agg, tenancies);
  return (["membership", "partnership"] as const).flatMap((kind) => {
    const entry = isBoundDecl(agg, boundDecl(tenancy, kind))
      ? boundEntry(tenancy, kind)
      : undefined;
    const call = entry && tenancyEntryCall(entry);
    return entry && call ? [{ entry, call }] : [];
  });
}

/** True iff the call names a `late` macro of its host's kind (see
 * `MacroDefinition.late`) — deferred to the expander's second sweep.  One of another
 * kind stays in the first sweep, which refuses it: the second visits no aggregate. */
function isLateCall(call: MacroCall, hostKind: MacroTarget): boolean {
  const macro = call.name ? lookupMacro(call.name, hostKind) : undefined;
  return macro?.late === true && macro.target === hostKind;
}

/** An event's header takes `is` items only, each naming a declared capability.
 *  Nothing is spliced into the event: what a capability means on an event is
 *  the event's own tenancy rule, not a field splice.  The capability is
 *  recorded on the event (`tagCapability`), as a context-level application
 *  records it on every event of the context (`expandCapability`). */
function checkEventHeader(ev: EventDecl, doc: LangiumDocument, inv: Inventory): void {
  for (const { word, call } of wordedCalls(ev.header)) {
    const name = call.name ?? "";
    const at = { severity: "error", node: call, property: "name" } as const;
    if (word === "has") {
      recordDiagnostic(doc, {
        ...at,
        code: "loom.macro-word-mismatch",
        message: diagMessage("loom.macro-word-mismatch#event", { name }),
      });
    } else if (inv.Capability.has(name)) {
      tagCapability(ev, name);
    } else {
      recordDiagnostic(
        doc,
        lookupMacro(name)
          ? {
              ...at,
              code: "loom.macro-word-mismatch",
              message: diagMessage("loom.macro-word-mismatch#macro", { name }),
            }
          : {
              ...at,
              code: "loom.unknown-capability",
              message: diagMessage("loom.unknown-capability", { cap: name }),
            },
      );
    }
  }
}

function expandHost(
  host: Aggregate | Ui | import("../language/generated/ast.js").BoundedContext | Api,
  kind: "aggregate" | "ui" | "context" | "api",
  doc: LangiumDocument,
  inv: Inventory,
  buildRef: BuildRef,
): void {
  if (inv.expanded.has(host)) return;
  inv.expanded.add(host);
  // The items apply in source order; `capability` members a macro adds to its
  // host (`applyCapability`) apply after them, below.
  const inSourceOrder = wordedCalls(host.header);
  // `optimisticallyConcurrent` written as the last capability puts its counter
  // last: it applies after everything else that adds members.
  const lastCapability = inSourceOrder.filter((i) => i.word === "is").at(-1)?.call;
  const counter = (c: MacroCall) =>
    kind === "aggregate" && c === lastCapability && c.name === OPTIMISTIC_CONCURRENCY;
  for (const { call } of inSourceOrder) {
    if (isLateCall(call, kind) || counter(call)) continue;
    expandOneCall(call, host, kind, doc, inv, buildRef);
  }
  // A `tenancy using` entry binding this aggregate applies its binding's macro
  // to it, with the entry's arguments.
  if (kind === "aggregate") {
    for (const { entry, call } of entriesBinding(host as Aggregate, inv.tenancies)) {
      if (call && AstUtils.getDocument(entry) === doc) {
        expandOneCall(call, host, kind, doc, inv, buildRef);
      }
    }
  }
  // The `tenancy using <Registry>` block writes `is tenantRegistry` on its
  // registry, as a capability application with no source text.  It is the one
  // way to mark the registry: an authored application is refused
  // (`loom.tenant-registry-authored`), and `unfold` does not print the marker,
  // since the block writes it again.
  const tenancy = tenancyAt(host, inv.tenancies);
  if (kind === "aggregate" && isBoundDecl(host as Aggregate, boundDecl(tenancy, "registry"))) {
    writeRegistryMarker(host as Aggregate);
    if (boundDecl(tenancy, "membership")) {
      writeFounding(host as Aggregate);
      writeRegistrySearch(host as Aggregate);
    }
  }
  // A capability application a macro emitted on its host (`applyCapability`, an
  // `AppliedCapability` member with no source text) — the same application as an
  // `is <Cap>` item (typed-capabilities.md).  Snapshot the member list because aggregate-scope expansion splices
  // into it.  Only the aggregate / context hosts carry these members (an api /
  // ui does not).
  if (kind === "aggregate" || kind === "context") {
    const members = [...((host as { members?: AstNode[] }).members ?? [])];
    for (const m of members) {
      if (!isAppliedCapability(m) || !m.cap) continue;
      const capDecl = inv.Capability.get(m.cap);
      if (capDecl) {
        expandCapability(capDecl, host, kind, m, doc, buildRef, inv);
      } else {
        recordDiagnostic(doc, {
          severity: "error",
          code: "loom.unknown-capability",
          message: diagMessage("loom.unknown-capability", { cap: m.cap }),
          node: m,
          property: "cap",
        });
      }
    }
  }
  for (const { call } of inSourceOrder) {
    if (counter(call)) expandOneCall(call, host, kind, doc, inv, buildRef);
  }
  if (kind === "aggregate") tagWrittenCounter(host as Aggregate);
}

/** The capability the `tenancy using <Registry>` block writes on its registry. */
const REGISTRY_MARKER = "tenantRegistry";

/** Append `is tenantRegistry` to the registry's members.  An authored
 *  application is refused and not applied, so the block's is the only one. */
function writeRegistryMarker(agg: Aggregate): void {
  const marker = {
    $type: "AppliedCapability",
    cap: REGISTRY_MARKER,
    $container: agg,
    $containerProperty: "members",
    $containerIndex: agg.members.length,
  };
  (agg.members as unknown[]).push(marker);
}

/** Refuse a hand-written `tenantRegistry`: the `tenancy using <Registry>` block
 *  names the registry and writes the marker on it, so an authored one is either
 *  redundant (on the registry) or wrong (anywhere else). */
function refuseAuthoredRegistryMarker(
  host: { name?: string },
  node: AstNode,
  property: string,
  doc: LangiumDocument,
): void {
  recordDiagnostic(doc, {
    severity: "error",
    code: "loom.tenant-registry-authored",
    message: diagMessage("loom.tenant-registry-authored", { name: host.name ?? "" }),
    node,
    property,
  });
}

/** The create param that carries the founder's e-mail into `<Registry>Founded`. */
const FOUNDING_OWNER = "owner";

/** Where the tenancy binds a membership, the registry announces each tenant it
 *  founds: `published event <Registry>Founded { tenant: <Registry> id, owner:
 *  string? }` beside it, and its canonical create takes the founder's e-mail
 *  as the input-only param `owner` and raises the event with no tenant (the
 *  registry's context holds no tenant data).  The create refuses a blank
 *  `owner` (`FOUNDER_MUST_BE_ADDRESS`): the listener's invite would refuse it
 *  after the tenant was already founded, leaving a tenant with no owner.  The membership's founding
 *  listener reads it.  A declared event of that name, or a create that already
 *  takes `owner` (the text `unfold` ejects), is the author's and is kept. */
function writeFounding(agg: Aggregate): void {
  const ctx = agg.$container;
  if (!isBoundedContext(ctx)) return;
  const event = `${agg.name}Founded`;
  if (!ctx.members.some((m) => isEventDecl(m) && m.name === event)) {
    const pii = subdomainDeclaresTag(ctx, "pii");
    const decl = eventDecl(event, [
      field("tenant", idRef(agg.name)),
      field(FOUNDING_OWNER, primType("string", { optional: true }), {
        ...(pii ? { sensitive: ["pii"] } : {}),
      }),
    ]);
    (decl as { published: boolean }).published = true;
    Object.assign(decl, {
      $container: ctx,
      $containerProperty: "members",
      $containerIndex: ctx.members.length,
    });
    (ctx.members as unknown[]).push(decl);
  }
  const create = agg.members.find(
    (m): m is CreateDecl => m.$type === "Create" && !(m as CreateDecl).name,
  );
  if (!create || create.params.some((p) => p.name === FOUNDING_OWNER)) return;
  const owner = param(FOUNDING_OWNER, primType("string", { optional: true }));
  Object.assign(owner, {
    $container: create,
    $containerProperty: "params",
    $containerIndex: create.params.length,
  });
  create.params.push(owner);
  const check = preconditionStmt(
    binaryExpr(
      binaryExpr(nameRef(FOUNDING_OWNER), "==", nullLit()),
      "or",
      memberAccess(nameRef(FOUNDING_OWNER), "matches", {
        call: true,
        args: [stringLit(FOUNDER_MUST_BE_ADDRESS ? INVITE_EMAIL_SHAPE : NOT_BLANK_SHAPE)],
      }),
    ),
    FOUNDER_MUST_BE_ADDRESS ? "ownerMustBeAnAddress" : "ownerMustNotBeBlank",
  );
  Object.assign(check, {
    $container: create,
    $containerProperty: "body",
    $containerIndex: create.body.length,
  });
  create.body.push(check);
  const raise = emitStmt(event, [
    { name: "tenant", value: selfId() },
    { name: FOUNDING_OWNER, value: nameRef(FOUNDING_OWNER) },
  ]);
  Object.assign(raise, {
    $container: create,
    $containerProperty: "body",
    $containerIndex: create.body.length,
  });
  create.body.push(raise);
}

/** True when the context's subdomain catalogue (`sensitivity { … }`) declares
 *  `tag`: a field of its contexts may carry only the tags it declares. */
function subdomainDeclaresTag(ctx: BoundedContext, tag: string): boolean {
  const sub = ctx.$container;
  return isSubdomain(sub) && sub.sensitivity.some((c) => c.tags.includes(tag));
}

/** The aggregate's own PROPERTY that lands on the concurrency counter — named
 *  `rowVersion`, or any spelling that snake-cases to the `row_version` column
 *  (`row_version`, `RowVersion`) — or undefined.  Only a property can collide
 *  with the spliced field — a derived / function / operation of that name
 *  lives in a different member namespace downstream. */
function existingRowVersionMember(agg: Aggregate): Property | undefined {
  return agg.members.find(
    (m): m is Property =>
      m.$type === "Property" &&
      ((m as Property).name === ROW_VERSION_FIELD ||
        snake((m as Property).name) === ROW_VERSION_COLUMN),
  );
}

/** How the aggregate's own declarations meet the counter:
 *   - `none`      — nothing lands on it; splice the capability normally.
 *   - `counter`   — a plain `rowVersion: int`, structurally the field the
 *     capability splices.  This is exactly what the structural printer (and
 *     the LSP "unfold macro" action) ejects for an expanded aggregate, so it
 *     must re-parse: the splice is skipped (it would be dropped by name in
 *     `mergeScopedMembers` anyway) and the tag still applies.
 *   - `collision` — anything else on the counter's member or column (a
 *     non-`int` `rowVersion`, or `row_version` / `RowVersion`, a second member
 *     on the same column).  Reported as `loom.version-field-collision`: there
 *     is no reading of it under which the concurrency column is also right.
 *  Either non-`none` outcome tags the aggregate `optimisticallyConcurrent`;
 *  the caller skips the splice. */
function settleRowVersionMember(
  agg: Aggregate,
  doc: LangiumDocument,
): "none" | "counter" | "collision" {
  const declared = existingRowVersionMember(agg);
  if (!declared) return "none";
  tagCapability(agg, "optimisticallyConcurrent");
  if (declared.name === ROW_VERSION_FIELD && isIntProperty(declared)) return "counter";
  recordDiagnostic(doc, {
    severity: "error",
    code: "loom.version-field-collision",
    message: diagMessage("loom.version-field-collision", {
      field: declared.name,
      name: agg.name,
    }),
    node: declared,
    property: "name",
  });
  return "collision";
}

/** An aggregate that writes the counter out — `token rowVersion: int`, the
 *  members `optimisticallyConcurrent` unfolds to — is versioned as one that
 *  applies the capability. */
function tagWrittenCounter(agg: Aggregate): void {
  if ((agg as { persistedAs?: string }).persistedAs === "eventLog") return;
  const declared = existingRowVersionMember(agg);
  if (declared?.name !== ROW_VERSION_FIELD || declared.access !== "token") return;
  if (!isIntProperty(declared)) return;
  const tags = (agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG] ?? [];
  if (!tags.includes(OPTIMISTIC_CONCURRENCY)) tagCapability(agg, OPTIMISTIC_CONCURRENCY);
}

/** True iff the property is a plain (non-optional, non-array) `int` — the exact
 *  shape the `optimisticallyConcurrent` capability would have spliced. */
function isIntProperty(p: Property): boolean {
  const t = p.type;
  if (!t || t.optional || t.array || t.alternatives.length > 0) return false;
  return t.base?.$type === "PrimitiveType" && (t.base as PrimitiveType).name === "int";
}

/** The aggregate's own `isDeleted` PROPERTY, or undefined — the `softDeletable`
 *  twin of {@link existingRowVersionMember}, same member-namespace rule. */
function existingIsDeletedMember(agg: Aggregate): Property | undefined {
  return agg.members.find(
    (m): m is Property => m.$type === "Property" && (m as Property).name === "isDeleted",
  );
}

/** The aggregate's own `deletedAt` PROPERTY, or undefined — the second half of
 *  `softDeletable`'s splice, same member-namespace rule as its twins above. */
function existingDeletedAtMember(agg: Aggregate): Property | undefined {
  return agg.members.find(
    (m): m is Property => m.$type === "Property" && (m as Property).name === "deletedAt",
  );
}

/** True iff the property is an OPTIONAL, non-array `datetime` — the exact shape
 *  the `softDeletable` capability splices for the timestamp. */
function isOptionalDatetimeProperty(p: Property): boolean {
  const t = p.type;
  if (!t?.optional || t.array || t.alternatives.length > 0) return false;
  return t.base?.$type === "PrimitiveType" && (t.base as PrimitiveType).name === "datetime";
}

/** True iff the property is a plain (non-optional, non-array) `bool` — the
 *  exact shape the `softDeletable` capability would have spliced. */
function isBoolProperty(p: Property): boolean {
  const t = p.type;
  if (!t || t.optional || t.array || t.alternatives.length > 0) return false;
  return t.base?.$type === "PrimitiveType" && (t.base as PrimitiveType).name === "bool";
}

/** Record capability membership without splicing any member — the annotation
 *  lowering's `collectCapabilities` reads.  Mirrors the tail of
 *  `expandCapability`; used when the host already declares the capability's
 *  field itself. */
function tagCapability(agg: Aggregate | EventDecl, name: string): void {
  const slot = agg as { [CAPABILITIES_TAG]?: string[] };
  if (!slot[CAPABILITIES_TAG]) slot[CAPABILITIES_TAG] = [];
  if (!slot[CAPABILITIES_TAG].includes(name)) slot[CAPABILITIES_TAG].push(name);
}

/** `Release` → `release`, for the rename suggestion in the collision message. */
function lowerFirstSafe(name: string): string {
  return name.length > 0 ? name[0]!.toLowerCase() + name.slice(1) : name;
}

function expandOneCall(
  call: MacroCall,
  host: Aggregate | Ui | import("../language/generated/ast.js").BoundedContext | Api,
  hostKind: "aggregate" | "ui" | "context" | "api",
  doc: LangiumDocument,
  inv: Inventory,
  buildRef: BuildRef,
): void {
  const name = call.name;
  if (!name) return;
  _ranAt.set(call, ++_clock);
  if (name === RETIRED_AUDITABLE) {
    recordDiagnostic(doc, {
      severity: "error",
      code: "loom.removed-auditable",
      message: diagMessage("loom.removed-auditable", {}),
      node: call,
      property: "name",
    });
    return;
  }
  if (name === RETIRED_VERSIONED) {
    recordDiagnostic(doc, {
      severity: "error",
      code: "loom.removed-versioned",
      message: diagMessage("loom.removed-versioned", {}),
      node: call,
      property: "name",
    });
    return;
  }
  // `is` names a capability and `has` a macro; the removed `with` tried both
  // (macro first), so one removed-form error is all a legacy header reports.
  const word = callWord(call);
  const macro = word === "is" ? undefined : lookupMacro(name, hostKind);
  if (!macro) {
    // A typed capability (typed-capabilities.md).  A macro wins on a name
    // collision; `loom.capability-shadowed-by-macro` refuses the colliding
    // declaration, so the collision never passes quietly.
    const cap = word === "has" ? undefined : inv.Capability.get(name);
    if (cap && name === REGISTRY_MARKER) {
      refuseAuthoredRegistryMarker(host, call, "name", doc);
      return;
    }
    const mismatch =
      word === "is" && !cap && lookupMacro(name)
        ? "macro"
        : word === "has" && inv.Capability.get(name) && !RETIRED_MACRO_NAMES[name]
          ? "capability"
          : undefined;
    if (mismatch) {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.macro-word-mismatch",
        message:
          mismatch === "macro"
            ? diagMessage("loom.macro-word-mismatch#macro", { name })
            : diagMessage("loom.macro-word-mismatch#capability", { name }),
        node: call,
        property: "name",
      });
      return;
    }
    if (cap) {
      // A capability is a pure mixin with no parameters: an argument would be
      // dropped on the floor.
      for (const arg of call.args) {
        recordDiagnostic(doc, {
          severity: "error",
          code: "loom.macro-arg-unknown",
          message: diagMessage("loom.macro-arg-unknown#capability", {
            name: arg.name,
            capName: name,
          }),
          node: arg,
          property: "name",
        });
      }
      expandCapability(cap, host, hostKind, call, doc, buildRef, inv);
      return;
    }
    if (word === "is") {
      // The access record is a built-in the switch gate writes; an authored
      // aggregate carrying it would hold fields nothing fills.
      const builtin = name === ACCESS_RECORD_CAPABILITY;
      recordDiagnostic(doc, {
        severity: "error",
        code: builtin ? "loom.access-record-builtin" : "loom.unknown-capability",
        message: builtin
          ? diagMessage("loom.access-record-builtin", { name: host.name ?? "" })
          : diagMessage("loom.unknown-capability", { cap: name }),
        node: call,
        property: "name",
      });
      return;
    }
    // `loom.removed-scaffold` (`validators/removed-scaffold.ts`) names the line
    // to write for the whole header.
    if (hostKind === "ui" && REPLACED_PAGE_MACROS.has(name)) return;
    const replacement = RETIRED_MACRO_NAMES[name];
    if (replacement) {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.removed-macro-name",
        message: diagMessage("loom.removed-macro-name", { name, replacement }),
        node: call,
        property: "name",
      });
      return;
    }
    recordDiagnostic(doc, {
      severity: "error",
      code: "loom.unknown-macro",
      message: diagMessage("loom.unknown-macro#top-level", {
        name,
        listMacroNames: listMacroNames(),
      }),
      node: call,
      property: "name",
    });
    return;
  }
  if (macro.target !== hostKind) {
    recordDiagnostic(doc, {
      severity: "error",
      code: "loom.macro-target-mismatch",
      message: diagMessage("loom.macro-target-mismatch", { name, target: macro.target, hostKind }),
      node: call,
      property: "name",
    });
    return;
  }
  const argResult = bindArgs(macro, call, inv, (d) => recordDiagnostic(doc, d), true);
  if (!argResult.ok) return;
  const origin: OriginToken = {
    _kind: "macro-origin",
    macroName: name,
    callNode: call,
  };
  // `invokeMacro` lets a context-level macro programmatically run
  // an aggregate-level macro against a child aggregate.  Returned
  // AST nodes are tagged with $destination so spliceMembers below
  // routes them into the right host.  Inside-out invocation (e.g.
  // aggregate calling a context macro on its parent) is rejected
  // at splice time by the descendant check.
  const invokeMacro = (
    childName: string,
    opts: { target: object; args?: Record<string, unknown> },
  ): unknown[] => {
    // A child macro is invoked on a declaration inside the host.
    const child = lookupMacro(childName, "aggregate");
    if (!child) {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.unknown-macro",
        message: diagMessage("loom.unknown-macro#nested", {
          name,
          childName,
          listMacroNames: listMacroNames(),
        }),
        node: call,
        property: "name",
      });
      return [];
    }
    let childProduced: ReadonlyArray<unknown> = [];
    try {
      childProduced = _withOrigin(origin, () =>
        child.expand({
          // `child` is a `MacroDefinition` whose T is erased to the
          // upper bound here; `expand` therefore expects the union
          // `TargetNodeOf[MacroTarget]` (Aggregate | Ui | BoundedContext).
          // The caller has already chosen the right concrete `target`
          // for `child.target`, but the type system can't see that —
          // this cast bridges the variance.
          target: opts.target as Aggregate,
          args: opts.args ?? {},
          origin,
          invokeMacro,
        }),
      );
    } catch (err) {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.macro-threw",
        message: diagMessage("loom.macro-threw#nested", {
          childName,
          name,
          message: (err as Error).message,
        }),
        node: call,
        property: "name",
      });
      return [];
    }
    // Flatten + tag each node with its intended destination (the
    // child macro's target), so spliceMembers below routes them
    // into that target's members[] rather than the outer host.
    const flatChild: unknown[] = [];
    for (const item of childProduced) {
      if (Array.isArray(item)) {
        for (const inner of item) flatChild.push(tagDestination(inner, opts.target));
      } else {
        flatChild.push(tagDestination(item, opts.target));
      }
    }
    return flatChild;
  };
  let produced: ReadonlyArray<unknown>;
  try {
    produced = _withOrigin(origin, () =>
      macro.expand({
        // `macro` is a `MacroDefinition` whose T is erased to the
        // upper bound here; `expand` therefore expects the union
        // `TargetNodeOf[MacroTarget]` (Aggregate | Ui | BoundedContext).
        // `host` is the same union; the runtime check at the top of
        // this function (`macro.target !== hostKind`) guarantees the
        // pairing, but the type system can't see that — this cast
        // bridges the variance.
        target: host as Aggregate,
        args: argResult.values,
        origin,
        invokeMacro,
        warn: (code, message) =>
          recordDiagnostic(doc, {
            severity: "warning",
            code,
            message,
            node: call,
            property: "name",
          }),
        error: (code, message) =>
          recordDiagnostic(doc, { severity: "error", code, message, node: call, property: "name" }),
        sibling: markSibling,
        facts: factsOf(host, inv),
      }),
    );
  } catch (err) {
    recordDiagnostic(doc, {
      severity: "error",
      code: "loom.macro-threw",
      message: diagMessage("loom.macro-threw#direct", { name, message: (err as Error).message }),
      node: call,
      property: "name",
    });
    return;
  }

  // Every item returned from `expand()` is now a regular AST
  // member — including capability nodes (FilterDecl / StampDecl /
  // AppliedCapability), which the factories produce as real members
  // rather than tagged pseudo-members.  Flatten one level so
  // helper factories that return arrays (e.g. `contextStamp` emits
  // one node per event, returned as a tuple) can be spread or
  // returned directly.
  const flat: unknown[] = [];
  const siblings: unknown[] = [];
  for (const item of produced.flat()) {
    if (isSibling(item)) siblings.push(item);
    else flat.push(item);
  }
  // A marker macro records its tag the way the same-named capability would,
  // at the same point in the header, so the tag order is unchanged.
  if (macro.marker && hostKind === "aggregate") tagCapability(host as Aggregate, name);
  spliceMembers(host, hostKind, flat, call, doc);
  if (siblings.length > 0) spliceSiblings(host, siblings, call, doc, inv, buildRef);
}

/** Transient key `ExpandContext.sibling` sets on a node a macro emits beside
 *  its host rather than into it. */
const SIBLING_PROP = "$sibling" as const;

function markSibling<N extends object>(node: N): N {
  (node as Record<string, unknown>)[SIBLING_PROP] = true;
  return node;
}

function isSibling(node: unknown): boolean {
  return (
    !!node && typeof node === "object" && (node as Record<string, unknown>)[SIBLING_PROP] === true
  );
}

/** Splice the siblings an aggregate-hosted macro emitted into the host's
 *  context (override-by-name: an authored declaration of the same name wins,
 *  so an unfolded sibling is kept as written), then expand each new aggregate's
 *  own `with` clause.  A sibling from any other host has nowhere to go and is
 *  refused like any node that escapes its host. */
function spliceSiblings(
  host: Aggregate | Ui | BoundedContext | Api,
  siblings: unknown[],
  call: MacroCall,
  doc: LangiumDocument,
  inv: Inventory,
  buildRef: BuildRef,
): void {
  for (const s of siblings) delete (s as Record<string, unknown>)[SIBLING_PROP];
  const ctx = isAggregate(host) ? host.$container : undefined;
  if (!isBoundedContext(ctx)) {
    recordDiagnostic(doc, {
      severity: "error",
      code: "loom.macro-escapes-host",
      message: diagMessage("loom.macro-escapes-host#sibling"),
      node: call,
      property: "name",
    });
    return;
  }
  const before = new Set<unknown>(ctx.members);
  spliceIntoTarget(ctx, siblings);
  for (const m of ctx.members) {
    if (!before.has(m) && isAggregate(m)) expandHost(m, "aggregate", doc, inv, buildRef);
  }
}

/** Expand a typed-capability reference (`aggregate Order is timestamped`, or
 * context-level `context Sales is timestamped`): deep-clone each of the
 * capability's members (`Property` / `FilterDecl` / `StampDecl`) into the
 * implementing aggregate(s)' `members[]`, indistinguishable from hand-written
 * ones.  Cloning (not aliasing) is required because the same capability is
 * implemented by many aggregates — one AST node can't live under N parents —
 * and each clone's cross-references are rebuilt as PLAIN `{ $refText }`
 * references (via `buildCapabilityRef`), NOT the Linker's `buildReference`.
 * These resolve leniently: lowering reads `$refText` directly and the linker
 * never surfaces a "could not resolve" diagnostic — matching the field/filter/
 * stamp macros these capabilities replace (see `buildCapabilityRef` above).
 * Lowering then reads the spliced members structurally
 * (`collectFilters`/`collectStamps` + standard field lowering), so a capability
 * and the equivalent hand-written filter/stamp/field produce byte-identical IR.
 *
 * Scope (typed-capabilities.md):
 *   - aggregate `with` — splice into that aggregate.
 *   - context `with` — splice an independent clone into EVERY aggregate in the
 *     context (the `*ByDefault` replacement).  An aggregate that already
 *     declares a same-named member wins (override-by-name in `spliceMembers`).
 * A capability is a pure mixin, so it never targets a `ui`. */
function expandCapability(
  cap: Capability,
  host: Aggregate | Ui | import("../language/generated/ast.js").BoundedContext | Api,
  hostKind: "aggregate" | "ui" | "context" | "api",
  // The AST node the application was written at (a `with` MacroCall or an
  // `AppliedCapability`) — used only as the diagnostic anchor.
  at: AstNode,
  doc: LangiumDocument,
  buildRef: BuildRef,
  inv: Inventory,
): void {
  if (hostKind === "ui" || hostKind === "api") {
    recordDiagnostic(doc, {
      severity: "error",
      code: "loom.capability-host-invalid",
      message: diagMessage("loom.capability-host-invalid", { name: cap.name, hostKind }),
      node: at,
    });
    return;
  }
  // One fresh clone-set per destination aggregate — a context `with` fans out
  // to every child aggregate; an aggregate `with` is the single-target case.
  // A context-level application also applies to every event of the context:
  // recorded on the event, nothing spliced (`checkEventHeader`).
  if (hostKind === "context") {
    for (const m of (host as import("../language/generated/ast.js").BoundedContext).members ?? [])
      if (isEventDecl(m)) tagCapability(m, cap.name);
  }
  const targets =
    hostKind === "aggregate"
      ? [host as Aggregate]
      : ((host as import("../language/generated/ast.js").BoundedContext).members ?? []).filter(
          isAggregate,
        );
  // A read observer reaches every shape the context serves (projections and
  // workflow instances too), so a context-level application puts it on the
  // context, once, and not on each aggregate.
  const onContext = (m: AstNode): boolean =>
    hostKind === "context" && isObserveDecl(m) && observesReads(m.events);
  if (hostKind === "context") {
    const read = cap.members.filter(onContext).map((m) => AstUtils.copyAstNode(m, buildRef));
    for (const m of read) (m as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG] = cap.name;
    if (read.length > 0) spliceMembers(host, "context", read, at, doc);
  }
  for (const agg of targets) {
    // Written on the aggregate and applied by its context (`is tenantOwned` in
    // a `has multitenancy` context): one application.  A second would add the
    // capability's unnamed members again, the stamp and the filter.
    if ((agg as { [CAPABILITIES_TAG]?: string[] })[CAPABILITIES_TAG]?.includes(cap.name)) continue;
    if (cap.name === OPTIMISTIC_CONCURRENCY && settleRowVersionMember(agg, doc) !== "none")
      continue;
    // The `isDeleted` collision — the G2 seam on `softDeletable`'s filter
    // member (corpus-mutation cell M1.aggregate.isDeleted).  The spliced
    // `filter not this.isDeleted` reads whatever member wins the name, so a
    // non-bool user `isDeleted` makes every backend's soft-delete predicate
    // negate a string/number — refused rather than silently mis-filtered or
    // crashed at codegen (the Drizzle lowering rightly cannot lower it).  A
    // BOOL user member is structurally the spliced field: `mergeScopedMembers`
    // keeps the user's declaration and the splice proceeds for the rest.
    if (cap.name === "softDeletable") {
      const declared = existingIsDeletedMember(agg);
      if (declared && !isBoolProperty(declared)) {
        recordDiagnostic(doc, {
          severity: "error",
          code: "loom.softdelete-field-collision",
          message: diagMessage("loom.softdelete-field-collision", {
            name: agg.name,
            name2: lowerFirstSafe(agg.name),
          }),
          node: declared,
          property: "name",
        });
        continue;
      }
      // The `deletedAt` TWIN of the check above (corpus-mutation cell
      // M1.aggregate.deletedAt).  `softDeletable` splices TWO members and only
      // the flag was guarded: a user `deletedAt` of any other shape won the
      // name, the splice was dropped, and the `softDelete` macro's
      // `deletedAt := now()` then assigned a datetime onto (say) a string.
      // That was rejected — but by the TYPE CHECKER, with no `loom.*` code, so
      // it reached the user as `loom.unknown` pointing at macro-generated
      // source they never wrote.  Found by wave-3 row 3.3: the gap was
      // unreachable until a corpus fixture composed `softDelete` on its FIRST
      // aggregate, which is the member the mutation harness renames.
      const declaredAt = existingDeletedAtMember(agg);
      if (declaredAt && !isOptionalDatetimeProperty(declaredAt)) {
        recordDiagnostic(doc, {
          severity: "error",
          code: "loom.softdelete-field-collision",
          message: diagMessage("loom.softdelete-field-collision#timestamp", {
            name: agg.name,
            name2: lowerFirstSafe(agg.name),
          }),
          node: declaredAt,
          property: "name",
        });
        continue;
      }
    }
    // `mergeScopedMembers` keeps the author's member over the spliced one, so a
    // `tenant` of their own would be the row's tenant without `internal`: a client
    // would read it and could send it.
    if (cap.name === "tenantOwned") {
      const declared = agg.members.find((m) => "name" in m && m.name === TENANT_FIELD);
      if (declared) {
        recordDiagnostic(doc, {
          severity: "error",
          code: "loom.tenant-field-collision",
          message: diagMessage("loom.tenant-field-collision", { name: agg.name }),
          node: declared,
          property: "name",
        });
        tagCapability(agg, cap.name);
        continue;
      }
    }
    const cloned: unknown[] = (cap.members ?? [])
      .filter((m) => !onContext(m))
      .map((m) => AstUtils.copyAstNode(m, buildRef));
    for (const m of cloned) {
      resolveSelfTypes(m as AstNode, agg.name, buildRef);
      if (cap.name === "tenantOwned") {
        const tenancy = tenancyAt(agg, inv.tenancies);
        completeTenantField(m as AstNode, agg, tenancy);
        resolveTenancyAnchor(m as AstNode, tenancy?.claim, inv.tenancies.length > 0);
      }
      // Tag a spliced `filter` / `stamp` / save-time `precondition` / `observe` member with the
      // capability that contributed it, so lowering can populate
      // `contextFilterOrigins` (the provenance the `ignoring <Cap>` bypass
      // surface resolves against), `SavePreconditionIR.capabilityOrigin`, and the
      // audit-stamp join (`joinAuditStamps`).  Transient ($-key),
      // set after the copy above.
      const t = (m as AstNode).$type;
      if (
        t === "FilterDecl" ||
        t === "StampDecl" ||
        t === "SavePrecondition" ||
        t === "ObserveDecl"
      ) {
        (m as { [FILTER_ORIGIN_TAG]?: string })[FILTER_ORIGIN_TAG] = cap.name;
      }
    }
    spliceMembers(agg, "aggregate", cloned, at, doc);
    // Record capability membership as a transient annotation on the aggregate
    // node (read by lowering's `collectCapabilities`).  Deliberately NOT an
    // `implements <Cap>` AST member — that would re-trigger the typed-implements
    // scan in `expandHost` and double-apply the capability.
    const slot = agg as { [CAPABILITIES_TAG]?: string[] };
    if (!slot[CAPABILITIES_TAG]) slot[CAPABILITIES_TAG] = [];
    slot[CAPABILITIES_TAG].push(cap.name);
  }
}

/** Rewrite every `Self id` base in a cloned capability member to `<hostName> id`
 * (typed-capabilities.md, the anchored `Self` type).  `Self` resolves to the
 * implementing aggregate's own type, so by splice time the member carries a
 * concrete `IdType` — lowering and the backends never see a `SelfType`. */
function resolveSelfTypes(root: AstNode, hostName: string, buildRef: BuildRef): void {
  const selfs = [...AstUtils.streamAllContents(root)].filter((n) => n.$type === "SelfType");
  for (const node of selfs) {
    const container = node.$container as Record<string, unknown> | undefined;
    if (!container || node.$containerProperty !== "base") continue;
    const idNode: Record<string, unknown> = { $type: "IdType" };
    idNode.target = buildRef(idNode as never, "target", undefined, hostName, undefined as never);
    idNode.$container = container;
    idNode.$containerProperty = "base";
    container.base = idNode;
  }
}

/** Type the field `tenantOwned` declares by the registry of the host's tenancy, as
 *  `<Registry> id unchecked`: sign-in checks that a tenant is a well-formed id, and
 *  one that names no registry row owns no rows, so no save looks it up.  The
 *  prelude is built with no project in sight, so it declares a `string` there; a
 *  project with no tenancy keeps it and is refused
 *  (`loom.tenant-owned-without-tenancy`).  A membership is read by its own user in
 *  every tenant they belong to, so each row names its tenant on the wire. */
function completeTenantField(
  member: AstNode,
  host: Aggregate,
  tenancy: TenancyDecl | undefined,
): void {
  if (!isProperty(member) || member.name !== TENANT_FIELD) return;
  if (isBoundDecl(host, boundDecl(tenancy, "membership"))) member.access = "stamped";
  const registry = boundDecl(tenancy, "registry");
  if (!registry) return;
  const type = idRef(spelledAt(host, registry));
  Object.assign(type, { $container: member, $containerProperty: "type" });
  member.type = type;
  member.unchecked = true;
}

/** Bind `tenantOwned`'s anchor to the system.  Under a tenancy, the
 *  prelude's `currentTenant` stays (the operating tenant), and an
 *  author-declared `tenantOwned` that spells `currentUser.tenantId` reads the
 *  deployables' claim instead — a member the principal really has.  A tenancy
 *  whose deployables all name the tenant by header or path has no claim, and
 *  the anchor stays `currentTenant`.  With no tenancy there is no
 *  operating tenant, so `currentTenant` falls back to
 *  `currentUser.tenantId`. */
function resolveTenancyAnchor(root: AstNode, claim: string | undefined, tenancy: boolean): void {
  const swaps: AstNode[] = [];
  for (const node of [root, ...AstUtils.streamAllContents(root)]) {
    if (claim && isPostfixChain(node) && isNameRef(node.head)) {
      const first = node.suffixes[0];
      if (
        first &&
        isMemberSuffix(first) &&
        node.head.name === "currentUser" &&
        first.member === DEFAULT_TENANT_CLAIM
      ) {
        first.member = claim;
      }
    } else if (!tenancy && isNameRef(node) && node.name === CURRENT_TENANT_ACCESSOR) {
      swaps.push(node);
    }
  }
  // With no tenancy there is no operating tenant: `currentTenant` is the caller's own.
  for (const node of swaps) {
    const container = node.$container;
    const prop = node.$containerProperty;
    if (!container || !prop) continue;
    const repl = memberAccess(nameRef("currentUser"), DEFAULT_TENANT_CLAIM);
    Reflect.set(repl, "$container", container);
    Reflect.set(repl, "$containerProperty", prop);
    const idx = node.$containerIndex;
    if (idx === undefined) {
      Reflect.set(container, prop, repl);
      continue;
    }
    Reflect.set(repl, "$containerIndex", idx);
    const siblings: unknown = Reflect.get(container, prop);
    if (Array.isArray(siblings)) siblings[idx] = repl;
  }
}

/** Hidden property used by `invokeMacro` to redirect a returned
 * node's splice destination from "the calling macro's host" to "the
 * node that the called macro was applied to."  Read by
 * `spliceMembers` below; never observed by macro authors. */
const DEST_PROP = "$destination" as const;

/** Tag a node so spliceMembers routes it into `dest.members` rather
 * than the calling macro's host.  Used internally by `invokeMacro`. */
function tagDestination(node: unknown, dest: object): unknown {
  if (node && typeof node === "object") {
    (node as Record<string, unknown>)[DEST_PROP] = dest;
  }
  return node;
}

/** True iff `candidate` is `host` or a transitive descendant of
 * `host` in the AST.  Used to validate that `invokeMacro`'s target
 * sits inside the calling macro's host — context macro CAN invoke
 * against a child aggregate; aggregate macro CANNOT invoke against
 * its parent context (would be "calling external from internal,"
 * which the design disallows). */
function isHostOrDescendant(host: object, candidate: object): boolean {
  let cur: unknown = candidate;
  while (cur && typeof cur === "object") {
    if (cur === host) return true;
    cur = (cur as Record<string, unknown>).$container;
  }
  return false;
}

function spliceMembers(
  host: Aggregate | Ui | import("../language/generated/ast.js").BoundedContext | Api,
  hostKind: "aggregate" | "ui" | "context" | "api",
  members: unknown[],
  // Diagnostic anchor: a header `MacroCall` or an `AppliedCapability`.
  call: AstNode,
  doc: LangiumDocument,
): void {
  if (members.length === 0) return;
  // Group nodes by their destination — most go to `host`; nodes
  // tagged via `invokeMacro` go to their explicit destination.
  const byDest = new Map<object, unknown[]>();
  for (const m of members) {
    if (!m || typeof m !== "object") {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.macro-non-ast-result",
        message: diagMessage("loom.macro-non-ast-result", { v1: typeof m }),
        node: call,
      });
      continue;
    }
    const tagged = (m as Record<string, unknown>)[DEST_PROP] as object | undefined;
    const dest = tagged ?? host;
    // Inside-out guard: the destination must be the host OR a
    // descendant of the host in the AST.  Catches accidental
    // attempts to splice into a sibling / ancestor / unrelated node.
    if (!isHostOrDescendant(host, dest)) {
      recordDiagnostic(doc, {
        severity: "error",
        code: "loom.macro-escapes-host",
        message: diagMessage("loom.macro-escapes-host"),
        node: call,
        property: "name",
      });
      continue;
    }
    // Strip the tag before splicing — the destination is captured.
    delete (m as Record<string, unknown>)[DEST_PROP];
    let bucket = byDest.get(dest);
    if (!bucket) {
      bucket = [];
      byDest.set(dest, bucket);
    }
    bucket.push(m);
  }
  for (const [dest, bucket] of byDest) {
    spliceIntoTarget(dest, bucket);
  }
  void hostKind; // reserved for future per-kind validation
}

/** The AST array property a synthesised member is spliced into.  Almost every
 * host stores its members in `members[]`; an `Api` host stores its transport
 * bindings in `routes[]` instead (an api-targeted macro emits `Route`s). */
function memberListKey(target: object): "members" | "routes" {
  return (target as { $type?: string }).$type === "Api" ? "routes" : "members";
}

/** Merge synthesised `members` into `target.members[]` (or `target.routes[]`
 * for an api host), scope-locally.
 *
 * Override-by-name and de-duplication are *scoped*: an existing member (an
 * explicit declaration, or one already merged) suppresses a synthesised member
 * of the same name only within the *same* container.  Two same-named `area`
 * blocks merge — their children combine recursively — so role-named pages
 * (`page List` repeated across per-aggregate `area Orders` / `area Products`
 * blocks) do NOT collapse onto the first area's copy.  Wires the `$container`
 * triple on every appended node. */
function spliceIntoTarget(target: object, members: unknown[]): void {
  if ((target as { $type?: string }).$type === "Api") {
    // An api keeps its `httpStatus` clauses beside its routes, in their own list.
    const isStatus = (m: unknown): boolean => (m as { $type?: string }).$type === "ApiStatus";
    const statuses = members.filter(isStatus);
    const routes = members.filter((m) => !isStatus(m));
    const host = target as Record<string, unknown>;
    if (Array.isArray(host.routes)) mergeScopedMembers(target, routes, "routes");
    if (Array.isArray(host.statuses)) mergeStatuses(target, statuses);
    return;
  }
  const key = memberListKey(target);
  if (!Array.isArray((target as Record<string, unknown>)[key])) return;
  mergeScopedMembers(target, members, key);
}

/** Append synthesised `httpStatus` clauses to an api's `statuses[]`; a clause
 *  for a name the api already declares (written by hand, or from an earlier
 *  expansion) is dropped, so the author's line wins. */
function mergeStatuses(api: object, incoming: unknown[]): void {
  const list = (api as { statuses: { error: string }[] }).statuses;
  for (const m of incoming as ({ error: string } & Record<string, unknown>)[]) {
    if (list.some((x) => x.error === m.error)) continue;
    const node: Record<string, unknown> = m;
    node.$container = api;
    node.$containerProperty = "statuses";
    node.$containerIndex = list.length;
    _writtenAt.set(m, _clock);
    list.push(m);
  }
}

/** The name a member declares.  A `test`'s name is its title, a string nothing
 *  refers to: it declares nothing, so it overrides no synthesised member. */
function nameOf(m: unknown): unknown {
  return (m as { $type?: unknown }).$type === "TestBlock"
    ? undefined
    : (m as { name?: unknown }).name;
}

/** A handler is named like the record it takes (`command CancelOrder` +
 *  `commandHandler CancelOrder`), so the two never override each other. */
function isHandlerNode(m: unknown): boolean {
  return /^(Command|Query)Handler$/.test((m as { $type?: string }).$type ?? "");
}

function isAreaNode(m: unknown): boolean {
  return (m as { $type?: unknown }).$type === "Area";
}

/** Whether both declare one name in one scope, so `m` gives way to `existing`. */
function sameNamedMember(existing: unknown, m: unknown): boolean {
  const name = nameOf(m);
  return (
    typeof name === "string" &&
    nameOf(existing) === name &&
    isHandlerNode(existing) === isHandlerNode(m)
  );
}

/** Whether both are the canonical (unnamed) `create`, or both the `destroy`.
 *  It has no name to collide on, yet there is one per aggregate: an AUTHORED one
 *  replaces a synthesised one.  Two synthesised ones both stay, so the validator
 *  refuses the pair — dropping either silently could swap a gated member for an
 *  ungated one. */
function sameCanonicalMember(existing: unknown, m: unknown): boolean {
  const kind = (x: unknown): unknown => {
    const { $type, name } = x as { $type?: unknown; name?: unknown };
    return ($type === "Create" || $type === "Destroy") && name === undefined ? $type : undefined;
  };
  return kind(m) !== undefined && kind(existing) === kind(m);
}

/** Where the unfold writes `incoming`, by the rule the splice follows: a member
 *  the author's own source declares is left out, and what a macro adds to an
 *  `area` the author opened goes into that area. */
export function unfoldTargets(host: object, incoming: readonly unknown[]): Map<object, unknown[]> {
  const out = new Map<object, unknown[]>();
  const authored = ((host as { members?: AstNode[] }).members ?? []).filter(
    (x) => x.$cstNode !== undefined && !originOf(x),
  );
  const kept: unknown[] = [];
  for (const m of incoming) {
    const opened = isAreaNode(m)
      ? authored.find((x) => isAreaNode(x) && nameOf(x) === nameOf(m))
      : undefined;
    if (opened) {
      const inner = (m as { members?: unknown[] }).members ?? [];
      for (const [dest, nodes] of unfoldTargets(opened, inner))
        out.set(dest, [...(out.get(dest) ?? []), ...nodes]);
    } else if (
      !authored.some(
        (x) =>
          (isFrameClause(m) && isFrameClause(x)) ||
          sameNamedMember(x, m) ||
          sameCanonicalMember(x, m),
      )
    )
      kept.push(m);
  }
  if (kept.length > 0) out.set(host, kept);
  return out;
}

/** Append `incoming` into `container[key]` (`members` or `routes`), honouring
 *  scope-local override-by-name and merging same-named child `area` blocks
 *  recursively.  Routes carry no `name`, so they always append. */
function mergeScopedMembers(
  container: object,
  incoming: unknown[],
  key: "members" | "routes" = "members",
): void {
  const list = (container as Record<string, unknown[]>)[key]!;
  const put = (m: unknown, at: number): void => {
    (m as Record<string, unknown>).$container = container;
    (m as Record<string, unknown>).$containerProperty = key;
    (m as Record<string, unknown>).$containerIndex = at;
    _writtenAt.set(m as object, _clock);
    list[at] = m;
  };
  const append = (m: unknown): void => put(m, list.length);
  for (const m of incoming) {
    const name = nameOf(m);
    if (isAreaNode(m)) {
      // Merge into a same-named `area` already at this scope (the same
      // aggregate scaffolded twice, or an explicit area the user opened);
      // otherwise the whole synthesised area is new — append it intact.
      const existing = list.find((x) => isAreaNode(x) && nameOf(x) === name);
      if (existing) {
        mergeScopedMembers(existing as object, (m as { members?: unknown[] }).members ?? []);
        continue;
      }
      append(m);
    } else if (isFrameClause(m)) {
      // One frame per scope.  The author's stands; one an earlier scaffold of
      // the same ui wrote gives way to this one, which links that call's pages
      // too.
      const at = list.findIndex((x) => isFrameClause(x));
      if (at < 0) append(m);
      else if (originOf(list[at])) put(m, at);
    } else if (list.some((x) => sameNamedMember(x, m))) {
      // suppressed by an existing same-named member at this scope (an explicit
      // override-by-name, or a prior synthesised member) — drop it.
    } else if (list.some((x) => sameCanonicalMember(x, m) && !originOf(x as AstNode))) {
      // replaced by the authored canonical member — drop it.
    } else {
      append(m);
    }
  }
}

// ---------------------------------------------------------------------------
// Argument binding
// ---------------------------------------------------------------------------

interface BindResult {
  ok: true;
  values: Record<string, unknown>;
}
interface BindFailure {
  ok: false;
}

type DiagnosticRecorder = (d: ExpansionDiagnostic) => void;

function bindArgs(
  macro: MacroDefinition,
  call: MacroCall,
  inv: Inventory,
  record: DiagnosticRecorder,
  // When expanding (the pre-link IndexedContent pass) we suppress the
  // "references unknown <kind>" ref-resolution diagnostics: at that point the
  // workspace may still be loading sibling files, so a cross-file ref-list
  // argument can spuriously appear unresolved.  Those errors are re-checked
  // against the settled workspace at validation time via
  // `collectUnresolvedMacroRefs`, which re-runs on every (re)validation.
  silentRefs = false,
): BindResult | BindFailure {
  const spec: ParamSpec = macro.params ?? {};
  const provided = new Map<string, MacroArg>();
  for (const a of call.args ?? []) {
    if (!a.name) continue;
    if (provided.has(a.name)) {
      record({
        severity: "error",
        code: "loom.macro-arg-duplicate",
        message: diagMessage("loom.macro-arg-duplicate", { name: a.name, macroName: macro.name }),
        node: a,
        property: "name",
      });
      return { ok: false };
    }
    provided.set(a.name, a);
  }

  const out: Record<string, unknown> = {};
  let failed = false;

  // Check provided args against the spec.
  for (const [name, arg] of provided) {
    const ps = spec[name];
    if (!ps) {
      record({
        severity: "error",
        code: "loom.macro-arg-unknown",
        message: diagMessage("loom.macro-arg-unknown", {
          name,
          macroName: macro.name,
          spec: Object.keys(spec).join(", ") || "(none)",
        }),
        node: arg,
        property: "name",
      });
      failed = true;
      continue;
    }
    const v = coerceArg(
      macro.name,
      name,
      arg,
      ps,
      inv,
      contextOfCall(call, inv),
      record,
      silentRefs,
    );
    if (v.ok) out[name] = v.value;
    else failed = true;
  }

  // Fill defaults / detect missing required args.
  for (const [name, ps] of Object.entries(spec)) {
    // A given one that names nothing has its own error.
    if (name in out || provided.has(name)) continue;
    if ("default" in ps && ps.default !== undefined) {
      out[name] = ps.default;
    } else if (ps.kind === "refList") {
      out[name] = [];
    } else if (ps.kind === "fields" || (ps.kind === "ref" && ps.optional)) {
      out[name] = undefined;
    } else {
      record({
        severity: "error",
        code: "loom.macro-arg-missing",
        message: diagMessage("loom.macro-arg-missing", {
          name: macro.name,
          name2: name,
          kind: ps.kind,
        }),
        node: call,
      });
      failed = true;
    }
  }

  return failed ? { ok: false } : { ok: true, values: out };
}

/** `searchFields(of: Task, except: [note])`; undefined for arguments it does not take. */
function readFieldsCall(v: MacroArgCall, macro: string): FieldsCall | undefined {
  const given = new Map(v.args.map((a) => [a.name, a.value]));
  const of = given.get("of");
  const except = given.get("except");
  const known = v.args.every((a) => a.name === "of" || a.name === "except");
  if (v.name !== macro || !known || given.size !== v.args.length) return undefined;
  if (of && !readArgRef(of)) return undefined;
  if (except && except.$type !== "MacroArgRefList") return undefined;
  return {
    macro,
    ...(of ? { of: readArgRef(of)!.split(".").pop()! } : {}),
    except: except ? [...readArgRefs(except)] : [],
  };
}

function coerceArg(
  macroName: string,
  argName: string,
  arg: MacroArg,
  spec: ParamType,
  inv: Inventory,
  context: string | undefined,
  record: DiagnosticRecorder,
  silentRefs = false,
): { ok: true; value: unknown } | { ok: false } {
  const v = arg.value as MacroArg["value"] | undefined;
  // An argument the parser could not read is already a syntax error.
  if (!v) return { ok: false };
  switch (spec.kind) {
    case "string":
      if (v.$type === "MacroArgString") return { ok: true, value: readArgString(v)! };
      break;
    case "bool":
      if (v.$type === "MacroArgBool") return { ok: true, value: readArgBool(v)! };
      break;
    case "int":
      if (v.$type === "MacroArgInt") return { ok: true, value: readArgInt(v)! };
      break;
    case "ref":
      if (v.$type === "MacroArgRef") {
        // After the grammar change, MacroArgRef.ref is a plain
        // string (not a Langium Reference) — the expander does
        // its own lookup against the per-document inventory.
        const refText = readArgRef(v);
        if (!refText) return { ok: false };
        const [resolved, another] = resolveRef(inv, spec.of, refText, context);
        // `collectUnresolvedMacroRefs` refuses it.
        if (another) return { ok: false };
        if (!resolved) {
          if (!silentRefs) {
            record({
              severity: "error",
              code: "loom.macro-arg-unresolved-ref",
              message: diagMessage("loom.macro-arg-unresolved-ref", {
                argName,
                macroName,
                of: describeRefKinds(spec.of),
                refText,
              }),
              node: arg,
              property: "value",
            });
          }
          return { ok: false };
        }
        return { ok: true, value: resolved };
      }
      break;
    case "fields":
      if (v.$type === "MacroArgRefList") return { ok: true, value: [...readArgRefs(v)] };
      if (v.$type === "MacroArgCall") {
        const call = readFieldsCall(v, spec.macro);
        if (call) return { ok: true, value: call };
      }
      record({
        severity: "error",
        code: "loom.macro-arg-kind-mismatch",
        message: diagMessage("loom.macro-arg-kind-mismatch#fields", {
          argName,
          macroName,
          macro: spec.macro,
        }),
        node: arg,
        property: "value",
      });
      return { ok: false };
    case "refList":
      if (v.$type === "MacroArgRefList") {
        const refs = readArgRefs(v);
        const resolved: AstNode[] = [];
        let anyBad = false;
        for (const refText of refs) {
          if (!refText) continue;
          const [node, another] = resolveRef(inv, spec.of, refText, context);
          if (another) return { ok: false };
          if (!node) {
            if (!silentRefs) {
              record({
                severity: "error",
                code: "loom.macro-arg-unresolved-ref",
                message: diagMessage("loom.macro-arg-unresolved-ref", {
                  argName,
                  macroName,
                  of: describeRefKinds(spec.of),
                  refText,
                }),
                node: arg,
                property: "value",
              });
            }
            anyBad = true;
            continue;
          }
          resolved.push(node);
        }
        if (anyBad) return { ok: false };
        return { ok: true, value: resolved };
      }
      break;
  }
  record({
    severity: "error",
    code: "loom.macro-arg-kind-mismatch",
    message:
      v.$type === "MacroArgCall"
        ? diagMessage("loom.macro-arg-kind-mismatch#call", { argName, macroName, call: v.name })
        : diagMessage("loom.macro-arg-kind-mismatch", { argName, macroName, kind: spec.kind }),
    node: arg,
    property: "value",
  });
  return { ok: false };
}

/** Resolve a macro call's arguments against the document model the
 * way the runtime expander does, but without recording any
 * diagnostics.  Returns the bound `args` record on success, or
 * `undefined` if the call's args don't bind (unknown name, type
 * mismatch, missing required, unresolvable ref).  Used by the
 * unfold code action so it expands with the user's actual args
 * rather than empty defaults. */
export function resolveMacroArgs(
  macro: MacroDefinition,
  call: MacroCall,
  model: Model,
): Record<string, unknown> | undefined {
  const inv = buildInventory(model);
  const result = bindArgs(macro, call, inv, () => {});
  return result.ok ? result.values : undefined;
}

// ---------------------------------------------------------------------------
// Macro ref-argument re-resolution + dependency tracking
// ---------------------------------------------------------------------------

/** One `ref` / `refList` element of a macro call, with the declaration kind
 * its param spec expects. */
type MacroRefVisitor = (
  kind: RefKinds,
  name: string,
  arg: MacroArg,
  macroName: string,
  call: MacroCall,
) => void;

/** Walk every macro host in `model` and visit each `ref` / `refList` argument
 * element (name + expected declaration kind).  Shared by the validator's
 * diagnostic re-check and the dependency capture below so the two never drift. */
function forEachMacroRef(model: Model, visit: MacroRefVisitor): void {
  for (const node of AstUtils.streamAllContents(model)) {
    const calls = isTenancyBlock(node)
      ? node.entries.flatMap((entry) => tenancyEntryCall(entry) ?? [])
      : isAggregate(node) || isUi(node) || isBoundedContext(node) || isApi(node)
        ? headerCalls(node.header)
        : [];
    for (const call of calls) {
      const macro = call.name ? lookupMacro(call.name) : undefined;
      if (!macro?.params) continue;
      for (const arg of call.args ?? []) {
        const ps = arg.name ? macro.params[arg.name] : undefined;
        if (!ps) continue;
        const v = arg.value;
        if (ps.kind === "ref" && v.$type === "MacroArgRef") {
          const t = readArgRef(v);
          if (t) visit(ps.of, t, arg, macro.name, call);
        } else if (ps.kind === "refList" && v.$type === "MacroArgRefList") {
          for (const t of readArgRefs(v)) {
            if (t) visit(ps.of, t, arg, macro.name, call);
          }
        }
      }
    }
  }
}

/** What a document's macro ref-arguments currently depend on — the macro-side
 * analogue of Langium's reference index.  Recorded by the validator on every
 * (re)validation and read by the `isAffected` override in `ddd-module.ts`. */
export interface MacroRefDeps {
  /** At least one ref/refList element did not resolve against the workspace. */
  unresolved: boolean;
  /** `toString()` URIs of the documents that currently provide the resolved
   * refs — so a change to (or removal of) one of them re-validates this host. */
  providers: Set<string>;
}

const _macroDepsByDoc = new WeakMap<LangiumDocument, MacroRefDeps>();

/** The macro ref-dependency record captured for `document` at its last
 * validation, or `undefined` if it has not been validated. */
export function getMacroRefDeps(document: LangiumDocument): MacroRefDeps | undefined {
  return _macroDepsByDoc.get(document);
}

/** Re-check every macro call's `ref` / `refList` arguments against the
 * *settled* workspace, reporting any that name a declaration which still
 * doesn't exist, and record the document's ref-dependency footprint.
 *
 * The expansion pass runs once at IndexedContent — before sibling files may
 * have loaded — and therefore stays silent about unresolved refs.  This runs
 * from the validator on every (re)validation with a workspace-aware inventory,
 * so a cross-file `has pages(of: [...])` clears the moment its
 * target file is indexed and a genuinely unknown ref keeps erroring.  The
 * captured `MacroRefDeps` let `ddd-module.ts`'s `isAffected` re-validate a host
 * precisely — when it is still unresolved, or when a file it resolved into
 * changes/is removed — instead of on every workspace edit. */
export function collectUnresolvedMacroRefs(
  model: Model,
  shared: LangiumSharedServices | undefined,
  record: DiagnosticRecorder,
): void {
  const inv = buildInventory(model, shared);
  const providers = new Set<string>();
  let unresolved = false;
  forEachMacroRef(model, (kind, name, arg, macroName, call) => {
    const targets = resolveRef(inv, kind, name, contextOfCall(call, inv));
    const [target, another] = targets;
    if (another) {
      const several = ambiguity(name, targets);
      if (several)
        record({
          severity: "error",
          code: "loom.ambiguous-name",
          message: diagMessage("loom.ambiguous-name", {
            name,
            contexts: several.contexts,
            spellings: several.spellings,
          }),
          node: arg,
          property: "value",
        });
    }
    if (target) {
      // A built-in declaration is in no document of the workspace.
      const { $document } = AstUtils.findRootNode(target);
      if ($document) providers.add($document.uri.toString());
      return;
    }
    unresolved = true;
    record({
      severity: "error",
      code: "loom.macro-arg-unresolved-ref",
      message: diagMessage("loom.macro-arg-unresolved-ref", {
        argName: arg.name,
        macroName,
        of: describeRefKinds(kind),
        refText: name,
      }),
      node: arg,
      property: "value",
    });
  });
  _macroDepsByDoc.set(AstUtils.getDocument(model), { unresolved, providers });
}

/** `servedByLiveTargets` over the declared deployables that list `context`. */
function servedLive(inv: Inventory, context: string): boolean {
  return servedByLiveTargets(
    [...inv.deployables.values()]
      .filter((d) => d.contextRefs.some((r) => r.$refText === context))
      .map((d) => d.platform ?? ""),
  );
}

/** The workspace facts a macro on `host` reads (`ExpandContext.facts`). */
function factsOf(host: AstNode, inv: Inventory): MacroFacts {
  // Assigned onto, never spread: a refusing fact is a getter.
  return Object.assign(tenancyFacts(host, inv.tenancies), {
    userIdType: inv.userIdType,
    userFields: inv.userFields,
    roles: [...inv.Role.keys()],
    apis: [...inv.Api.values()].flat().filter(isApi),
    servedLive: (context: string) => servedLive(inv, context),
    sharedName: (name: string) =>
      [inv.Aggregate, inv.Workflow, inv.Projection].flatMap((d) => d.get(name) ?? []).length > 1,
  });
}

/** The facts an expansion over `model` hands a macro on `host`, for a caller
 *  that re-runs one (`unfold`). */
export function macroFacts(host: AstNode, model: Model): MacroFacts {
  return factsOf(host, buildInventory(model));
}

/** The context whose own declarations a name in `call` means first: the one it stands
 *  in, or that of the aggregate a `tenancy using` entry binds. */
function contextOfCall(call: AstNode, inv: Inventory): string | undefined {
  const own = AstUtils.getContainerOfType(call, isBoundedContext);
  if (own) return own.name;
  const block = AstUtils.getContainerOfType(call, isTenancyBlock);
  const entry = block && isTenancyEntry(call.$container) ? call.$container : undefined;
  const tenancy = entry && inv.tenancies.find((t) => t.block === block);
  return entry && (entry.kind === "membership" || entry.kind === "partnership")
    ? boundDecl(tenancy, entry.kind)?.context
    : undefined;
}

/** The declarations `written` may mean in `context`: one, or two that two other
 *  contexts hold, which `loom.ambiguous-name` refuses.  The context's own declaration
 *  comes first, whatever its kind. */
function resolveRef(
  inv: Inventory,
  kinds: RefKinds,
  written: string,
  context: string | undefined,
): readonly AstNode[] {
  const [name, qualifier] = written.split(".").reverse();
  const homeOf = (n: AstNode) => AstUtils.getContainerOfType(n, isBoundedContext)?.name;
  const byKind = (typeof kinds === "string" ? [kinds] : kinds).map((kind) =>
    (kind === "BuiltinAggregate" ? [] : (inv[kind].get(name!) ?? [])).filter(
      (n) => qualifier === undefined || homeOf(n) === qualifier,
    ),
  );
  const own = byKind.flat().find((n) => context !== undefined && homeOf(n) === context);
  if (own) return [own];
  // One the context has from elsewhere: a macro wrote it, or it is built in
  // (`AuditEntry`), which only a macro that serves built-ins takes.
  const wanted: readonly string[] = [kinds].flat();
  const holders = (context !== undefined && inv.BoundedContext.get(context)) || [];
  const held = holders
    .filter(isBoundedContext)
    .flatMap((c) => (wanted.includes("BuiltinAggregate") ? contextMembers(c) : c.members))
    .find((m) => written === (m as { name?: string }).name && wanted.includes(m.$type));
  if (held) return [held];
  const found = byKind.find((nodes) => nodes.length > 0) ?? [];
  const homes = new Set(found.map(homeOf));
  return homes.size > 1 ? found : found.slice(-1);
}

/** A ref argument's kind(s) as the diagnostic names them (`Criterion or
 *  Retrieval`). */
function describeRefKinds(kinds: RefKinds): string {
  return [kinds]
    .flat()
    .filter((kind) => kind !== "BuiltinAggregate")
    .join(" or ");
}

function listMacroNames(): string {
  const names = [...new Set(allMacros().map((m) => m.name))];
  return names.length ? names.join(", ") : "(none registered)";
}
