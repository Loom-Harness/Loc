// -------------------------------------------------------------------------
// DataSource coverage, file-field object-storage, saving-shape support, and
// the vanilla-document (Phoenix/Ecto document-shaped) op-body support gate.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  platformOwnsBackend,
  platformSavingShapes,
} from "../../../language/validators/data/platform-rules.js";
import { factsFor } from "../../../platform/metadata.js";
import { runtimeTableStore } from "../../../util/builtin-aggregates.js";
import { lowerFirst, snake } from "../../../util/naming.js";
import { platformBackendOwnedBy } from "../../../util/target-capabilities.js";
import { holdsTenantRows } from "../../plan/row-security.js";
import { sharedFileStorage } from "../../plan/upload-records.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DataSourceIR,
  DataSourceKind,
  DeclaredSystemIR,
  DeployableIR,
  EnrichedAggregateIR,
  EnrichedDeclaredSystemIR,
  ExprIR,
  FunctionIR,
  OperationIR,
  StmtIR,
  SystemIR,
} from "../../types/loom-ir.js";
import { isMaterializedProjection } from "../../types/projection.js";
import { DATABASE_RESOURCE_KINDS } from "../../util/databases.js";
import { aggregateFileField } from "../../util/file-field.js";
import { forEachContextExpr } from "../../util/model-exprs.js";
import { opHasProvSite } from "../../util/prov-id.js";
import {
  dataSourceKindForAggregate,
  effectiveSavingShape,
  isDocumentShaped,
  layoutOrigin,
  resolveDataSourceConfig,
} from "../../util/resolve-datasource.js";
import { tenancyOfContext } from "../../util/tenancy-view.js";
import { walkStmtChildren } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { resourceOpSitePolicy } from "./resource-op-positions.js";

// ---------------------------------------------------------------------------
// DataSource coverage — every backend deployable must declare a
// matching `dataSource` for every (context, persistence-kind) pair it
// hosts.  A stateBased aggregate needs `kind: state`; an eventSourced
// aggregate needs `kind: eventLog`.  Without a binding, the emitter
// has no schema / connection routing config to emit — so the omission
// is an authoring mistake, not a meaningful default.
//
// Only fires for backend deployables (dotnet, node, phoenix).
// Frontend-only platforms (react, static) own no database and can't
// have a dataSource to point at.
// ---------------------------------------------------------------------------

/** `rowSecurity: on` needs rows that name a tenant. */
export function validateRowSecurity(sys: EnrichedDeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const contexts = sys.subdomains.flatMap((s) => s.contexts);
  for (const d of sys.dataSources) {
    if (d.rowSecurity !== "on" || d.kind !== "state") continue;
    const ctx = contexts.find((c) => c.name === d.contextName);
    if (!ctx || holdsTenantRows(ctx, { tenancy: tenancyOfContext(sys, ctx.name) })) continue;
    diags.push({
      severity: "error",
      code: "loom.tenancy-row-security-no-tenant",
      message: diagMessage("loom.tenancy-row-security-no-tenant", {
        name: d.name,
        context: ctx.name,
      }),
      source: d.name,
    });
  }
}

export function validateDataSourceCoverage(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  const dsByName = new Map<string, DataSourceIR>();
  for (const d of sys.dataSources) dsByName.set(d.name, d);

  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    // Resolve the listed dataSources to their (ctx, kind) coverage set.
    const covered = new Set<string>();
    for (const dsName of dep.dataSourceNames ?? []) {
      const ds = dsByName.get(dsName);
      if (!ds) continue;
      covered.add(`${ds.contextName}:${ds.kind}`);
    }
    // For every hosted aggregate, demand a matching dataSource entry.
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const agg of ctx.aggregates) {
        // A built-in's rows live in the deployable's runtime tables, not in a
        // dataSource of its context.
        if (agg.builtin && runtimeTableStore(agg.name)) continue;
        const kind = dataSourceKindForAggregate(agg as EnrichedAggregateIR);
        const key = `${ctxName}:${kind}`;
        if (covered.has(key)) continue;
        diags.push({
          severity: "error",
          code: "loom.resource-binding-missing",
          message: diagMessage("loom.resource-binding-missing", {
            name: dep.name,
            ctxName,
            aggName: agg.name,
            persistedAs: agg.persistedAs ?? "state",
            kind,
            ctxName2: lowerFirst(ctxName),
            kind2: kind === "state" ? "State" : "EventLog",
          }),
          source: `${sys.name}/${dep.name}`,
          origin: dep.origin,
        });
      }
    }

    checkBodiesResourcesListed(dep, ctxByName, sys, diags);

    // Inverse direction: a dataSource listed on a deployable but
    // covering nothing in the hosted contexts is dead config.  An
    // `eventLog` binding against a context that has only stateBased
    // aggregates routes no data; a `state` binding when every
    // aggregate is eventSourced is similarly inert.  This catches
    // edits-in-progress (renamed a strategy and forgot to drop the
    // old binding) and copy-paste from another deployable.  Warning
    // (not error) because the user may be staging a binding for an
    // aggregate they're about to add — but we still want it on the
    // Problems panel.
    const hostedContexts = new Set(dep.contextNames);
    for (const dsName of dep.dataSourceNames ?? []) {
      const ds = dsByName.get(dsName);
      if (!ds) continue;
      if (!hostedContexts.has(ds.contextName)) continue;
      // The 'for: <ctx> not in contexts:' error is already raised by
      // the AST validator (checkDeployableDataSources); skip here so
      // the user gets one diagnostic per mistake, not two.
      const ctx = ctxByName.get(ds.contextName);
      if (!ctx) continue;
      // It says the schema of everything the context stores (`resolveContextSchema`).
      if (ds.kind === "state" && ds.schema !== undefined) continue;
      // And whether the database keeps its rows apart (`contextRowSecurity`).
      if (ds.kind === "state" && ds.rowSecurity !== undefined) continue;
      const reason = coverageGapReason(ds.kind, ctx);
      if (!reason) continue;
      diags.push({
        severity: "warning",
        code: "loom.resource-unused",
        message: diagMessage("loom.resource-unused", {
          name: dep.name,
          dsName: ds.name,
          kind: ds.kind,
          contextName: ds.contextName,
          reason,
        }),
        source: `${sys.name}/${dep.name}`,
        origin: dep.origin,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// One connection per storage type, except Postgres.  A deployable keeps state
// in one database per Postgres storage it binds (`databasesOf`,
// `src/ir/util/databases.ts`; a frozen target refuses a second one through
// `storage:severalDatabases@deployable`).  Any other storage type is reached
// through one connection, so a `state` or `eventLog` resource
// bound to a SECOND storage of that type would be generated against the first
// one's and its own storage never used: the deployable is refused.  A context
// lives in one database, so its own state and eventLog resources
// bind one Postgres storage.
// ---------------------------------------------------------------------------

export function validateSingleStoragePerType(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const dsByName = new Map<string, DataSourceIR>();
  for (const d of sys.dataSources) dsByName.set(d.name, d);
  const typeOf = new Map(sys.storages.map((s) => [s.name, s.type]));

  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    const byType = new Map<string, Map<string, string[]>>();
    /** Context → Postgres storage → the resources binding it there. */
    const byContext = new Map<string, Map<string, string[]>>();
    for (const dsName of dep.dataSourceNames ?? []) {
      const ds = dsByName.get(dsName);
      const type = ds ? typeOf.get(ds.storageName) : undefined;
      if (!ds || type === undefined || !DATABASE_RESOURCE_KINDS.has(ds.kind)) continue;
      if (type === "postgres") {
        const own = byContext.get(ds.contextName) ?? new Map<string, string[]>();
        own.set(ds.storageName, [...(own.get(ds.storageName) ?? []), ds.name]);
        byContext.set(ds.contextName, own);
        continue;
      }
      const storages = byType.get(type) ?? new Map<string, string[]>();
      storages.set(ds.storageName, [...(storages.get(ds.storageName) ?? []), ds.name]);
      byType.set(type, storages);
    }
    // A context lives in one database: its state and eventLog
    // tables are in its one migration chain.
    for (const [context, storages] of byContext) {
      if (storages.size < 2) continue;
      diags.push({
        severity: "error",
        code: "loom.resource-multiple-storages",
        message: diagMessage("loom.resource-multiple-storages#context", {
          name: dep.name,
          context,
          storages: [...storages.keys()].map((n) => `'${n}'`).join(" and "),
          resources: [...storages.values()]
            .map((rs) => rs.map((r) => `'${r}'`).join(", "))
            .join(" and "),
        }),
        source: `${sys.name}/${dep.name}`,
        origin: dep.origin,
      });
    }
    for (const [type, storages] of byType) {
      if (storages.size < 2) continue;
      const names = [...storages.keys()];
      diags.push({
        severity: "error",
        code: "loom.resource-multiple-storages",
        message: diagMessage("loom.resource-multiple-storages", {
          name: dep.name,
          type,
          storages: names.map((n) => `'${n}'`).join(" and "),
          resources: [...storages.values()]
            .map((rs) => rs.map((r) => `'${r}'`).join(", "))
            .join(" and "),
        }),
        source: `${sys.name}/${dep.name}`,
        origin: dep.origin,
      });
    }
  }
}

// ---------------------------------------------------------------------------
// A context belongs to exactly one deployable.  Its tables, its migration
// chain and its runtime rows live in that deployable's database (a database
// per deployable, a schema per context), so a second backend hosting it would
// hold a second, diverging copy of the context.  Another deployable reads the
// context through its api or receives its events.
// ---------------------------------------------------------------------------

export function validateContextSingleHost(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const hosts = new Map<string, DeployableIR[]>();
  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    for (const ctx of dep.contextNames) {
      const list = hosts.get(ctx) ?? hosts.set(ctx, []).get(ctx)!;
      if (!list.includes(dep)) list.push(dep);
    }
  }
  for (const [ctxName, deps] of hosts) {
    if (deps.length < 2) continue;
    const second = deps[1]!;
    diags.push({
      severity: "error",
      code: "loom.deployable-shares-context",
      message: diagMessage("loom.deployable-shares-context", {
        ctxName,
        deployables: deps.map((d) => `'${d.name}'`).join(", "),
      }),
      source: `${sys.name}/${second.name}`,
      origin: second.origin,
    });
  }
}

// ---------------------------------------------------------------------------
// File-field object-storage coverage.  A `File` primitive is passive/
// wire-only: it stores a `FileRef` reference in the row (JSONB), while the
// bytes live in an object store.  A backend deployable that hosts a
// File-bearing aggregate must therefore bind at least one `objectStore`
// dataSource (an `s3` / `localDisk` storage), or the upload/download
// endpoints have nowhere to put the bytes.  Frontend-only platforms own no
// storage and can't bind one, so they're skipped (a react frontend serves
// the wire shape, not the object).
// ---------------------------------------------------------------------------

export function validateFileFieldObjectStorage(
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);
  const dsByName = new Map<string, DataSourceIR>();
  for (const d of sys.dataSources) dsByName.set(d.name, d);

  // One warning per storage, on the first deployable that keeps its uploads for
  // sharing it.
  const warned = new Set<string>();
  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    const shared = sharedFileStorage(dep, sys);
    if (shared && !warned.has(shared.storage)) {
      warned.add(shared.storage);
      diags.push({
        severity: "warning",
        code: "loom.storage-files-shared",
        message: diagMessage("loom.storage-files-shared", {
          storage: shared.storage,
          deployables: [dep.name, ...shared.others].map((n) => `'${n}'`).join(", "),
        }),
        source: `${sys.name}/${dep.name}`,
        origin: dep.origin,
      });
    }
    const hasObjectStore = (dep.dataSourceNames ?? []).some(
      (n) => dsByName.get(n)?.kind === "objectStore",
    );
    if (hasObjectStore) continue;
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const agg of ctx.aggregates) {
        // A frozen backend finds a `File` only on an aggregate or its parts, so
        // one inside a value object asks nothing of it.
        const valueObjects = factsFor(dep.platform)?.frozen
          ? []
          : [
              ...ctx.valueObjects,
              ...sys.subdomains.flatMap((sd) => sd.contexts.flatMap((c) => c.valueObjects)),
            ];
        const fileField = aggregateFileField(agg as AggregateIR, valueObjects);
        if (!fileField) continue;
        diags.push({
          severity: "error",
          code: "loom.file-field-needs-object-storage",
          message: diagMessage("loom.file-field-needs-object-storage", {
            name: dep.name,
            ctxName,
            aggName: agg.name,
            fileField,
          }),
          source: `${sys.name}/${dep.name}`,
          origin: dep.origin,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Saving-shape capability (D-DOCUMENT-AXIS).  An aggregate's effective
// `shape: …` must be one the hosting backend can actually emit.  Today
// the matrix is partial — .NET / Hono emit all three (relational /
// embedded / document); Phoenix emits only relational — so a
// `shape: document` aggregate on a Phoenix deployable would otherwise
// emit *relationally*, silently mismatching the per-shape migration.
// This turns that footgun into a clear error (the capability tier).
//
// Per-projection: the effective shape is resolved binding-aware (a
// `resource { shape: … }` override wins over the aggregate header), the
// same way the migration + backend emitters resolve it, so the check
// matches what would actually be produced.  Frontend platforms own no
// persistence (platformSavingShapes → undefined) and are skipped.
// ---------------------------------------------------------------------------

export function validateSavingShapeSupport(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);

  for (const dep of sys.deployables) {
    if (!platformOwnsBackend(dep.platform)) continue;
    const supported = platformSavingShapes(dep.platform);
    if (!supported) continue;
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const agg of ctx.aggregates) {
        const enriched = agg as EnrichedAggregateIR;
        const shape = effectiveSavingShape(enriched, resolveDataSourceConfig(enriched, ctx, sys));
        if (supported.includes(shape)) continue;
        diags.push({
          severity: "error",
          code: "loom.saving-shape-unsupported",
          message: diagMessage("loom.saving-shape-unsupported", {
            name: dep.name,
            platform: dep.platform,
            ctxName,
            aggName: agg.name,
            shape,
            supported: supported.join(", "),
          }),
          source: `${sys.name}/${dep.name}`,
          origin: layoutOrigin(enriched, ctx, sys, "shape", dep.origin),
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Vanilla `shape: document` scope (DEBT-07).  The vanilla document path emits the
// CRUD surface (list / get / create / update / delete) over the `(id, data,
// version)` jsonb row, PLUS — since DEBT-07 — SCALAR custom finds (in-memory
// filter over the loaded rows) and SCALAR named operations (the body runs over
// the normalised `data` map, then persists through the document repository's
// `update/2`).  A document blob has no flattened struct columns, so a handful of
// op/find shapes still need machinery the document path deliberately omits, and
// those stay gated (an honest error rather than a mis-emit):
//
//   - a PROVENANCED op — it drains a per-write history buffer into co-located
//     `<field>_provenance` COLUMNS, and a jsonb blob has none;
//   - a body/filter that reads a DERIVED (not persisted, so no `data` key) or a
//     *dereferenced-entity* member (a cross-aggregate `X id` → needs a join);
//   - a value-object METHOD call, or a value-object / private-operation /
//     domain-service / resource call — these need the loaded struct the blob
//     stores as a plain map;
//   - a collection op over a REFERENCE collection (`X id[]`): the relational
//     path resolves it through a `many_to_many` join table, and a blob has no
//     join to resolve.
//
// Everything else is emitted — scalar `assign` / `+=` / `-=` / `precondition` /
// `requires` / `let` / `emit`, value-object SUB-field reads, pure `function`
// calls, RETURNING and AUDITED ops (the persist tail runs in a
// `Repo.transaction`), containment mutation, paged and union finds, and
// collection READS over the aggregate's own in-memory lists (Route A made a
// containment a real `embeds_many` and a scalar array an `{:array, _}` field,
// so `lines.sum(l => l.qty)` renders through the shared collection-op table
// verbatim — see `docInMemoryList`).
// ---------------------------------------------------------------------------

const VANILLA_DOC_CRUD_OPS = new Set(["create", "update", "delete", "destroy", "list", "get"]);

/** Is `e` a read of a list the DOCUMENT path holds IN MEMORY?
 *
 *  Route A made a containment a real `embeds_many` on the `<Agg>.Data` embed,
 *  so `record.lines` rehydrates to a list of part STRUCTS and a scalar array is
 *  an `{:array, _}` field — both are ordinary Elixir lists by the time an op
 *  body or find predicate runs, which is exactly what the shared collection-op
 *  renderers expect.
 *
 *  A REFERENCE collection (`X id[]`) is NOT one of these: the relational path
 *  resolves it through a `many_to_many` join table (`__ref_id_list` /
 *  `__resolve_refs`), and a jsonb blob has no join to resolve. */

function docInMemoryList(e: ExprIR, agg: AggregateIR): boolean {
  // Both spellings of the same read: the bare `lines` an op body writes
  // (`refKind: "this-prop"`) and the explicit `this.lines`.
  const field =
    e.kind === "ref" && (e.refKind === "this-prop" || e.refKind === "this-vo-prop")
      ? e.name
      : e.kind === "member" && e.receiver.kind === "this"
        ? e.member
        : undefined;
  if (field === undefined) return false;
  if (agg.contains.some((c) => c.name === field)) return true;
  const f = agg.fields.find((x) => x.name === field);
  return !!f && f.type.kind === "array" && f.type.element.kind !== "id";
}

/** Does an expression reach a shape the vanilla document scalar path can't emit?
 *  A derived read, a *dereferenced-entity* member (cross-aggregate `X id` join),
 *  a collection METHOD over anything but an in-memory list, a constructor /
 *  match — anything beyond scalar arithmetic, whole-field /
 *  value-object-subfield / `.count` reads over the `data` map, collection reads
 *  over the aggregate's own containments, and (when `allowFnCall`) calls to the
 *  aggregate's own pure `function`s.
 *
 *  `allowFnCall` is true when the aggregate's `function` members are all
 *  themselves doc-safe (verified once per aggregate) — then a `callKind:
 *  "function"` is emittable (the function is rendered in the same `docMap` mode).
 *  It is also passed `true` while verifying each function body, so a function
 *  that calls a sibling function stays admissible (the sibling is verified too —
 *  the whole call graph is checked, no recursion needed here). */

function docExprUnsupported(
  e: ExprIR,
  allowFnCall: boolean,
  agg: AggregateIR,
  /** `this-derived` names already being resolved — breaks a (validator-
   *  prevented) derived cycle instead of recursing forever. */
  derivedStack: ReadonlySet<string> = new Set(),
): boolean {
  const bad = (x: ExprIR): boolean => docExprUnsupported(x, allowFnCall, agg, derivedStack);
  switch (e.kind) {
    case "ref":
      // A `this-derived` read has no stored `data` key — a derived is not
      // persisted — but it does not need one: `render-expr.ts`'s `this-derived`
      // arm INLINES the derived's defining expression (an Elixir struct carries
      // no computed field either, so this is the same inline the relational path
      // already relies on, #1765).  So the read is emittable exactly when the
      // referenced derived's OWN expression is — which is what the document
      // residue's "derived read" clause was actually about (M-T6.35 / M-T6.2
      // §12).  Every other ref (this-prop / this-vo-prop whole read / param /
      // let / enum-value / current-user / a lambda binding) is a plain read.
      if (e.refKind === "this-derived") {
        if (derivedStack.has(e.name)) return true;
        const d = (agg.derived ?? []).find((x) => x.name === e.name);
        if (!d) return true;
        return docExprUnsupported(d.expr, allowFnCall, agg, new Set([...derivedStack, e.name]));
      }
      return false;
    case "member":
      // Supported: `this.<scalar>` (receiver `this`, entity type → `data[k]`), a
      // value-object SUB-field (`this.money.amount` → `data["money"]["amount"]`),
      // an array `.count`/`.length` (→ `Enum.count`), and a field of a
      // LAMBDA-BOUND containment element (`lines.sum(l => l.qty)` → `l.qty` over
      // the `%OrderLine{}` structs the embed rehydrates to — the enclosing
      // collection-op arm is what vouches for the list itself).  NOT supported:
      // a member off a *dereferenced* entity (a cross-aggregate `X id` ref →
      // needs a join the document path can't do).
      if (
        e.receiverType.kind === "entity" &&
        e.receiver.kind !== "this" &&
        !(e.receiver.kind === "ref" && e.receiver.refKind === "lambda")
      ) {
        return true;
      }
      return bad(e.receiver);
    case "method-call":
      // A collection op over an IN-MEMORY list — the aggregate's own containment
      // or a scalar array — renders through the shared collection-op table
      // verbatim (`lines.sum(l => l.qty)` → `Enum.sum(Enum.map(record.lines, fn
      // l -> l.qty end))`), because Route A already made those real lists on the
      // rehydrated embed.  Over anything else it is still gated: a REFERENCE
      // collection needs the join table a blob has no equivalent for, and a
      // value-object method needs the loaded VO struct the blob stores as a map.
      if (e.isCollectionOp) {
        return !docInMemoryList(e.receiver, agg) || bad(e.receiver) || e.args.some(bad);
      }
      return (
        e.receiverType.kind === "valueobject" ||
        e.receiverType.kind === "array" ||
        bad(e.receiver) ||
        e.args.some(bad)
      );
    case "lambda":
      // Only reachable as a collection-op argument (the arm above vouches for
      // the receiver list); its body is checked like any other expression.  A
      // statement-bodied lambda has no `body` expression — it is not a shape
      // the document path emits.
      return e.body === undefined || bad(e.body);
    case "call":
      // A pure aggregate `function` call is emittable when the aggregate's
      // functions are doc-safe; every other call kind (value-object ctor, private
      // operation, domain service, resource op) still needs machinery the scalar
      // path omits.
      if (e.callKind === "function" && allowFnCall) return e.args.some(bad);
      return true;
    case "object":
      // A bare object literal — the data map a returning op's error-variant
      // `return TooMany { … }` ships — is a plain map on the document path.
      return e.fields.some((f) => bad(f.value));
    case "binary":
      return bad(e.left) || bad(e.right);
    case "unary":
      return bad(e.operand);
    case "paren":
      return bad(e.inner);
    case "ternary":
      return bad(e.cond) || bad(e.then) || bad(e.otherwise);
    case "coalesce":
      return bad(e.left) || bad(e.fallback);
    case "convert":
      return bad(e.value);
    case "literal":
    case "id":
    case "this":
      return false;
    // The rejected half, named.  These need the struct / list / tuple / i18n /
    // duration machinery the document scalar path omits, so the answer is
    // "unsupported" — the SAFE direction for a gate (a false positive is a
    // refusal, never a silent emission).  Enumerated rather than left to a
    // `default:` so a new `ExprIR` kind is a `tsc` error and someone decides
    // which side it lands on.
    case "exists":
    case "new":
    case "match":
    case "list":
    case "duration":
    case "i18nFormat":
    case "modelText":
    case "authz-filter":
    case "action-ref":
      return true;
    default: {
      const _exhaustive: never = e;
      void _exhaustive;
      return true;
    }
  }
}

/** Does a pure `function` body reach a non-doc-safe shape?  Sibling-function
 *  calls are admitted (`allowFnCall` true) because every function is checked, so
 *  the whole graph is verified without recursing here. */

function docFunctionUnsupported(fn: FunctionIR, agg: AggregateIR): boolean {
  const body = fn.body;
  const exprs: ExprIR[] = "expr" in body ? [body.expr] : [];
  if ("stmts" in body) {
    // Ride the sanctioned walker, not a hand-rolled per-kind pull.  The
    // hand-rolled version listed six of the twelve `StmtIR` kinds and, crucially,
    // had no `if` arm — yet a `function` block body IS allowed to branch (the
    // grammar's `FunctionDecl` block form takes `Statement*`, and wave C2 stopped
    // refusing the shape).  So a non-doc-safe expression inside an `if` branch
    // made the whole function look doc-SAFE, and `loom.vanilla-document-unsupported`
    // never fired for the aggregate — a false negative in a gate, which emits
    // Elixir the document path cannot render rather than refusing it.  Collecting
    // the ROOTS here keeps `docExprUnsupported`'s own derived-cycle recursion in
    // charge of the expression descent.
    const pushRoots = (s: StmtIR): void => {
      walkStmtChildren(s, (e) => exprs.push(e), pushRoots);
    };
    for (const s of body.stmts) pushRoots(s);
  }
  return exprs.some((e) => docExprUnsupported(e, /* allowFnCall */ true, agg));
}

/** Is the value of a containment `+=`/`-=` a doc-safe part constructor?  Route A:
 *  `lines += OrderLine { sku: …, qty: … }` appends a part struct to the embed's
 *  `embeds_many` list, so the value must be a part ctor (`new`/`object`) whose
 *  field values are themselves doc-safe scalars/VOs. */

function docContainmentValueUnsupported(
  e: ExprIR,
  allowFnCall: boolean,
  agg: AggregateIR,
): boolean {
  if (e.kind === "new" || e.kind === "object") {
    return e.fields.some((f) => docPartFieldValueUnsupported(f.value, allowFnCall, agg));
  }
  // A `-=` may pass a bare element/predicate — fall back to the scalar check.
  return docExprUnsupported(e, allowFnCall, agg);
}

/** Is one field value of a doc-safe part constructor itself unsupported?  A
 *  list literal of value-object constructors (`conditions: [Cond { … }]`) is
 *  the part's value-object array — a list of maps inside the part's entry in
 *  the embed, rendered as the relational path renders it — and is safe when
 *  every constructor argument is. */
function docPartFieldValueUnsupported(e: ExprIR, allowFnCall: boolean, agg: AggregateIR): boolean {
  if (e.kind === "list") {
    return e.elements.some(
      (el) =>
        !(el.kind === "call" && el.callKind === "value-object-ctor") ||
        el.args.some((a) => docExprUnsupported(a, allowFnCall, agg)),
    );
  }
  return docExprUnsupported(e, allowFnCall, agg);
}

/** Does an operation statement fall outside the vanilla document op surface?
 *  `allowFnCall` mirrors {@link docExprUnsupported}; `agg` distinguishes a
 *  CONTAINMENT collection (embeds_many — mutable on document, Route A) from a
 *  reference/value collection (still gated). */

function docStmtUnsupported(s: StmtIR, allowFnCall: boolean, agg: AggregateIR): boolean {
  const bad = (e: ExprIR): boolean => docExprUnsupported(e, allowFnCall, agg);
  switch (s.kind) {
    case "precondition":
    case "requires":
    case "let":
    case "expression":
      return bad(s.expr);
    case "assign":
      // A nested write target (`money.amount := …`, `segments.length > 1`) has no
      // single field to struct-update — the path only writes top-level fields.  A
      // whole-field write (incl. replacing a value object) is fine.
      return s.target.segments.length > 1 || bad(s.value);
    case "add":
    case "remove": {
      // Scalar compound arithmetic (`total += n`) is fine.  A COLLECTION mutation
      // is supported ONLY for a CONTAINMENT (`lines += Item{…}`): the relational
      // add/remove arm appends/removes a part struct and the op re-embeds the
      // mutated list via `put_embed` (boot-verified).  A
      // reference collection (`X id[]` → many_to_many) and a scalar value
      // collection stay gated (no join table / not-yet-wired on a document blob).
      if (s.collection) {
        const field = snake(s.target.segments[0] ?? "");
        const isContainment = agg.contains.some((c) => snake(c.name) === field);
        if (!isContainment) return true;
        return (
          s.target.segments.length > 1 || docContainmentValueUnsupported(s.value, allowFnCall, agg)
        );
      }
      return s.target.segments.length > 1 || bad(s.value);
    }
    case "emit":
      return s.fields.some((f) => bad(f.value));
    case "return":
      // A returning op's `return <value>` — an error-variant object literal is a
      // plain response map.  A private-operation self-call in tail position stays
      // gated (`docExprUnsupported` rejects the non-function call).
      return bad(s.value);
    // call / if / variant-match — need the self-call / branch / frontend
    // machinery the document op path doesn't carry.  Named rather than left to
    // a `default:` so a new `StmtIR` kind is a decision, not a silent refusal.
    case "call":
    case "append":
    case "for-each":
    case "if":
    case "variant-match":
      return true;
    default: {
      const _exhaustive: never = s;
      void _exhaustive;
      return true;
    }
  }
}

/** A user-defined document operation the path can't emit.  `allowFnCall` is set
 *  once per aggregate from whether its `function`s are all doc-safe.  A RETURNING
 *  op is admitted (persisting tagged tuple, #1774) and CONTAINMENT mutation is
 *  admitted; an AUDITED op — named or returning — is admitted (the persist tail
 *  records an audit row in a `Repo.transaction`).  A
 *  PROVENANCED op stays gated (a jsonb blob has no co-located `<field>_provenance`
 *  columns to drain a history buffer into). */

function docOpUnsupported(op: OperationIR, allowFnCall: boolean, agg: AggregateIR): boolean {
  return opHasProvSite(op) || op.statements.some((s) => docStmtUnsupported(s, allowFnCall, agg));
}

/** Every `shape: document` aggregate of `ctx` with a named operation or
 *  custom find the vanilla document path does not render, as the phrase that
 *  names them — the uses of `op:document-residue@aggregate`. */
export function documentResidue(
  ctx: BoundedContextIR,
  sys: SystemIR,
): { agg: AggregateIR; bits: string }[] {
  const out: { agg: AggregateIR; bits: string }[] = [];
  for (const agg of ctx.aggregates) {
    const enriched = agg as EnrichedAggregateIR;
    if (!isDocumentShaped(enriched, resolveDataSourceConfig(enriched, ctx, sys))) continue;
    // A pure `function` call is emittable only when every function on the
    // aggregate is itself doc-safe (they render in the same `docMap` mode —
    // reading the jsonb `data` map); if any is not, a body that calls one is
    // gated.  Computed once here and threaded into the op/find checks.
    const allowFnCall = (agg.functions ?? []).every((fn) => !docFunctionUnsupported(fn, agg));
    // A custom find is unsupported only when its predicate reads a non-scalar
    // shape.  PAGED and UNION finds are supported: `renderDocFindFn`
    // returns the single-get `{:ok, nil}`/
    // `{:ok, record}` tuple the shared find controller translates to the tagged
    // union wire (found → 200 body, absent → 404 / RFC-7807 via `problem_variant`).
    const badFinds = (
      (ctx.repositories ?? []).find((r) => r.aggregateName === agg.name)?.finds ?? []
    )
      .filter((f) => f.name !== "all")
      .filter((f) => f.filter != null && docExprUnsupported(f.filter, allowFnCall, agg));
    const badOps = agg.operations
      .filter((op) => !VANILLA_DOC_CRUD_OPS.has(op.name))
      .filter((op) => docOpUnsupported(op, allowFnCall, agg));
    if (badFinds.length === 0 && badOps.length === 0) continue;
    const bits: string[] = [];
    if (badOps.length > 0) bits.push(`named operation(s) ${badOps.map((o) => o.name).join(", ")}`);
    if (badFinds.length > 0) bits.push(`custom find(s) ${badFinds.map((f) => f.name).join(", ")}`);
    out.push({ agg, bits: bits.join(" and ") });
  }
  return out;
}

export function validateVanillaDocumentScope(sys: SystemIR, diags: LoomDiagnostic[]): void {
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const m of sys.subdomains) for (const c of m.contexts) ctxByName.set(c.name, c);

  for (const dep of sys.deployables) {
    if (
      !platformBackendOwnedBy(
        dep.platform,
        "op:document-residue@aggregate",
        "loom.vanilla-document-unsupported",
      )
    ) {
      continue;
    }
    for (const ctxName of dep.contextNames) {
      const ctx = ctxByName.get(ctxName);
      if (!ctx) continue;
      for (const { agg, bits } of documentResidue(ctx, sys)) {
        diags.push({
          severity: "error",
          code: "loom.vanilla-document-unsupported",
          message: diagMessage("loom.vanilla-document-unsupported", {
            ctxName,
            name: agg.name,
            bits,
          }),
          source: `${sys.name}/${dep.name}`,
          origin: dep.origin,
        });
      }
    }
  }
}

/** `loom.resource-op-unlisted`: a workflow or handler of a hosted context calls a
 *  resource the deployable does not list.  A backend writes a client for each
 *  resource in `resources:`, so the call would name one that is not there.  A
 *  call outside those bodies is `loom.resource-op-outside-workflow`'s. */
function checkBodiesResourcesListed(
  dep: DeployableIR,
  ctxByName: ReadonlyMap<string, BoundedContextIR>,
  sys: DeclaredSystemIR,
  diags: LoomDiagnostic[],
): void {
  const reported = new Set(dep.dataSourceNames ?? []);
  for (const ctxName of dep.contextNames) {
    const ctx = ctxByName.get(ctxName);
    if (!ctx) continue;
    forEachContextExpr(ctx, ({ expr, source, site }) => {
      if (expr.kind !== "call" || resourceOpSitePolicy(site).verdict !== "legal") return;
      const resource =
        expr.callKind === "resource-op"
          ? expr.resourceOp?.resourceName
          : expr.callKind === "remote-api-op"
            ? expr.remoteApiOp?.resourceName
            : undefined;
      if (resource === undefined || reported.has(resource)) return;
      reported.add(resource);
      diags.push({
        severity: "error",
        code: "loom.resource-op-unlisted",
        message: diagMessage("loom.resource-op-unlisted", { name: dep.name, source, resource }),
        source: `${sys.name}/${dep.name}`,
        origin: dep.origin,
      });
    });
  }
}

/** Why a database or cache binding of `ctx` holds nothing.  The other kinds are
 *  used by calls, not by what the context stores. */
function coverageGapReason(kind: DataSourceKind, ctx: BoundedContextIR): string | undefined {
  if (kind !== "state" && kind !== "eventLog" && kind !== "cache") return undefined;
  const aggs = ctx.aggregates;
  // A workflow's instances and a folded projection's rows are stored too.
  const instances = ctx.workflows.filter((w) => w.correlationField !== undefined);
  if (kind === "state" && instances.some((w) => !w.eventSourced)) return undefined;
  if (kind === "state" && ctx.projections.some(isMaterializedProjection)) return undefined;
  if (kind === "eventLog" && instances.some((w) => w.eventSourced)) return undefined;
  if (aggs.length === 0) return "the context declares no aggregates";
  const hasState = aggs.some((a) => (a.persistedAs ?? "state") === "state");
  const hasES = aggs.some((a) => a.persistedAs === "eventLog");
  if (kind === "state" && !hasState) {
    return "every aggregate is persistedAs: eventLog (none need kind: state persistence)";
  }
  if (kind === "eventLog" && !hasES) {
    return "no aggregate is persistedAs: eventLog (kind: " + kind + " has no event stream to back)";
  }
  // cache only requires at least one aggregate, already
  // checked above.
  return undefined;
}
