// ---------------------------------------------------------------------------
// `loom.target-frozen-unsupported` — a construct added after the target freeze,
// used on a frozen target.
//
// `src/util/post-freeze-constructs.ts` lists the constructs the frozen targets
// do not render.  This check walks each deployable once and refuses every use
// of one of them on a frozen target: on the backend when the deployable's
// platform is frozen, on a ui when its framework or its design pack is.  The
// verdict is read from the target facts (`src/platform/target-facts.ts`), not
// from a per-target row, so freezing or unfreezing a target needs no edit
// here, and a construct added after the freeze needs no edit under a frozen
// target's directory.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { isGrammarKeyword } from "../../../language/soft-keywords.js";
import { frozenUiTarget, frozenUiTargets } from "../../../platform/frozen-ui.js";
import { backendPlatformNames, factsFor } from "../../../platform/metadata.js";
import {
  frameworkFacts,
  PACK_FAMILY_FACTS,
  uiFrameworkNames,
} from "../../../platform/target-facts.js";
import { AUDIENCE_CLAIM } from "../../../util/auth-providers.js";
import { AUDIT_ENTRY_AGGREGATE } from "../../../util/builtin-type-names.js";
import { instanceRecordName } from "../../../util/instance-record.js";
import { upperFirst } from "../../../util/naming.js";
import {
  FRAME_PRIMITIVES,
  POST_FREEZE_CONSTRUCTS,
  type PostFreezeConstruct,
} from "../../../util/post-freeze-constructs.js";
import { QUEUE_STATS_VERB } from "../../../util/queue-stats.js";
import { CONTRACT_VERBS } from "../../../util/repository-contract.js";
import { builtinNamesIn, withBuiltinsWhereLive } from "../../enrich/builtin-hosting.js";
import { carriesFieldMask } from "../../enrich/mask-members.js";
import { switchLeavesHomeTenant } from "../../plan/access-record.js";
import { awaitedWrite } from "../../plan/awaited-result.js";
import { middleBaseReadBy } from "../../plan/base-reads.js";
import { operationCallsIn } from "../../plan/called-operations.js";
import { isChangeAudited } from "../../plan/change-audit.js";
import { brokerChannelBindings } from "../../plan/channel-bindings.js";
import { closableRegistry, servesClosableTenancy } from "../../plan/closed-org.js";
import {
  type CreateBodyEffect,
  eventLogCreateEffects,
  workflowCreateEffects,
} from "../../plan/create-body.js";
import { operationCrossOrgEmits } from "../../plan/cross-org-emit.js";
import { e2eTestsCalling } from "../../plan/e2e-calls.js";
import {
  effectivePermissions,
  isPrincipalPermissionsRead,
} from "../../plan/effective-permissions.js";
import {
  boundState,
  controlArg,
  heldValue,
  offersOwnOptions,
  picksSeveral,
} from "../../plan/filter-controls.js";
import { startDefault } from "../../plan/first-value.js";
import { foldParts } from "../../plan/fold-parts.js";
import { withChangeAuditAsAudited } from "../../plan/frozen-change-audit.js";
import {
  readsEventStream,
  withoutScaffoldedHandlers,
  withScaffoldedApiDerived,
} from "../../plan/frozen-scaffold.js";
import { callGates } from "../../plan/gate-ladder.js";
import { appliesProducerPolicy, gatheredRead, subdomainLookup } from "../../plan/gathered-read.js";
import { queuedAuditSubjects } from "../../plan/handler-audit.js";
import { handlerHatch } from "../../plan/handler-hatch.js";
import { historyActor, resolvesHistoryActors } from "../../plan/history-actor.js";
import { historySchemas, keepsHistory } from "../../plan/history-tables.js";
import { ignoresStamps } from "../../plan/imported-stamps.js";
import { inputOnlyCreateParams } from "../../plan/input-only-create.js";
import { linkOnlyRoutes } from "../../plan/link-tenant.js";
import { type LongUse, longClaimsOf, longUsesOf, longUsesOfUi } from "../../plan/long-surface.js";
import { projectionRowMasks } from "../../plan/mask-points.js";
import { contextsOf } from "../../plan/mask-stores.js";
import { membershipRole } from "../../plan/membership-role.js";
import { moneyDisplayValue, moneyOpPlan, moneySumPlan } from "../../plan/money-ops.js";
import { hasObservers } from "../../plan/observers.js";
import { orgSwitchCallsOf } from "../../plan/org-switch.js";
import { pageCallsOf } from "../../plan/page-calls.js";
import { partWritesOf, selectsPartById } from "../../plan/part-writes.js";
import { isPublicPage } from "../../plan/public-pages.js";
import {
  authoredRoutesToScaffoldedQueryReads,
  isScaffoldedQueryRead,
  readsQueryProjection,
} from "../../plan/query-projection-reads.js";
import { declaredReadObservers } from "../../plan/read-observers.js";
import {
  admittedReferences,
  askedStateReferences,
  baseReferences,
  inValueObject,
  referencePath,
  scopedReferences,
} from "../../plan/ref-scope.js";
import { middleBaseReadNames } from "../../plan/repo-polymorphic.js";
import { mergePatchArgs, requestSlotOf } from "../../plan/request-slot.js";
import { resolveRoute, routeContext, routedStart, sentBody } from "../../plan/route-handler.js";
import { rowRuledEvents } from "../../plan/row-ruled-events.js";
import { servedRows } from "../../plan/served-rows.js";
import { isStateZero } from "../../plan/state-zero.js";
import { storedEventNames } from "../../plan/stored-events.js";
import { structuralCrossings } from "../../plan/structural-crossings.js";
import { tenantLoopsOf } from "../../plan/tenant-loop.js";
import { movingTests } from "../../plan/test-clock.js";
import { deliveryTests } from "../../plan/test-delivery.js";
import { sendsIn } from "../../plan/workflow-sends.js";
import { workflowStartFor } from "../../plan/workflow-start.js";
import { pagedReturn } from "../../stdlib/generics.js";
import type {
  BoundedContextIR,
  DeclaredSystemIR,
  DeployableIR,
  EnrichedAggregateIR,
  ExprIR,
  FieldIR,
  StmtIR,
  SystemIR,
  TypeIR,
  UiIR,
  WorkflowStmtIR,
} from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { macroNameOf } from "../../types/origin.js";
import { awaitedCallsOf, awaitingHosts } from "../../util/awaited-calls.js";
import { allUiBodies, eachContextBody, entryName } from "../../util/bodies.js";
import { bytesType } from "../../util/bytes-type.js";
import { canonicalCreate } from "../../util/canonical-lifecycle.js";
import { realtimeEventTypes } from "../../util/channels.js";
import { isListPlusItem } from "../../util/collection-op-site.js";
import { containmentsOfPart } from "../../util/containment-parent.js";
import { contextDatabase, databasesOf } from "../../util/databases.js";
import { answersPerArm, type EntryResult, entryResult } from "../../util/entry-result.js";
import { eventHomes, eventKey, eventsByKey } from "../../util/event-key.js";
import { requestRecordFor } from "../../util/handler-contracts.js";
import { chainsJoins } from "../../util/join-read.js";
import { hasListMembership } from "../../util/list-membership.js";
import { forEachContextExpr, forEachUiExpr } from "../../util/model-exprs.js";
import { createBodyWrites } from "../../util/op-gates.js";
import { pagedRowRead, pagingControls, returnedListRead } from "../../util/paged-run.js";
import { hasParamTerm } from "../../util/param-term.js";
import { handlesVisitors } from "../../util/principal-presence.js";
import { aggregateIsEventSourced, effectiveSavingShape } from "../../util/resolve-resource.js";
import { routedPagedRun } from "../../util/routed-handler.js";
import { tenancySlot } from "../../util/row-scope.js";
import { type SessionEffect, sessionEffectHosts } from "../../util/session-effects.js";
import { isPrincipalRoleRead } from "../../util/system-principal.js";
import { registryOf } from "../../util/tenancy-registry.js";
import { urlState } from "../../util/url-state.js";
import { bodyUsesPrimitive } from "../../util/uses-primitive.js";
import { declaredEvent } from "../../util/view-names.js";
import { walkExprDeep, walkStmtsDeep, walkWorkflowStmtsDeep } from "../../util/walk.js";
import { forApiRead, isNeverRead } from "../../util/wire-access.js";
import { hasWordSearch } from "../../util/word-search.js";
import { commandCreateEntryResult, commandStarts } from "../../util/workflow-command-route.js";
import { writtenName } from "../../util/written-name.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { foreignExists, guardedOpCalls } from "./exists-checks.js";
import { sharedNameUses } from "./shared-name-checks.js";
import type { ConstructUse } from "./target-capability-checks.js";
import { mountedUis } from "./ui-framework-checks.js";

/** The rules that decide who may write an aggregate, and which of its rows.  A share
 *  counts whichever access it opens: a row it opens to be read is one a write
 *  has to be asked about. */
const writeRules = (ctx: BoundedContextIR): { aggregate: string; source: string }[] => [
  ...(ctx.policyWriteGates ?? []),
  ...(ctx.policyWriteLevels ?? []),
  ...(ctx.policyDenies ?? []).filter((d) => d.access === "write"),
  ...(ctx.policyRowRules ?? []),
];

/** The `fields` whose default some starting body leaves standing or reads. */
const startingDefaults = (
  fields: readonly FieldIR[],
  stored: "row" | "stream",
  starts: readonly { effect: CreateBodyEffect }[],
): (FieldIR & { default: ExprIR })[] =>
  fields.filter(
    (f): f is FieldIR & { default: ExprIR } =>
      startDefault(f, stored) !== undefined &&
      starts.some((s) => s.effect.unassigned.has(f.name) || s.effect.readEarly.has(f.name)),
  );

const hiddenValueObjectFields = (ctx: BoundedContextIR): ConstructUse[] =>
  ctx.valueObjects.flatMap((vo) =>
    vo.fields
      .filter((f) => forApiRead([f]).length === 0)
      .map((f) => ({
        what: `value object '${ctx.name}.${vo.name}' field '${f.name}'`,
        source: `${ctx.name}/${vo.name}`,
        origin: f.origin,
      })),
  );

const longConstruct = (u: LongUse): ConstructUse => ({
  what: `'${u.where}'`,
  source: u.where,
  ...(u.origin ? { origin: u.origin } : {}),
});

/** The reads of `ctx` whose condition `matches`. */
const queryConditions = (
  ctx: BoundedContextIR,
  matches: (condition: ExprIR) => boolean,
): ConstructUse[] => [
  ...ctx.repositories.flatMap((r) =>
    r.finds
      .filter((f) => f.filter && matches(f.filter))
      .map((f) => ({ what: `find '${f.name}'`, source: `${ctx.name}/${r.name}.${f.name}` })),
  ),
  // A criterion passed to `all` / `find` reads as a retrieval.
  ...ctx.retrievals
    .filter((r) => matches(r.where))
    .map((r) => ({ what: `retrieval '${r.name}'`, source: `${ctx.name}/${r.name}` })),
];

const perArm = (r: EntryResult | undefined): boolean => r !== undefined && answersPerArm(r);

/** How one post-freeze construct is found in a model.  A construct carries a
 *  backend detector, a ui detector, or both, or a detector over the declared
 *  system (a fact no single tenancy's view shows). */
export interface PostFreezeRow {
  /** The construct as the author wrote it, for the message (`` `undo` steps``). */
  readonly label: string;
  readonly backend?: (ctx: BoundedContextIR, sys: SystemIR, d: DeployableIR) => ConstructUse[];
  readonly ui?: (ui: UiIR, sys: SystemIR, d: DeployableIR) => ConstructUse[];
  readonly system?: (sys: DeclaredSystemIR) => ConstructUse[];
}

const sessionEffectRow = (effect: SessionEffect): PostFreezeRow => ({
  label: `the \`${effect}()\` effect`,
  ui: (ui) =>
    sessionEffectHosts(ui, effect).map((h) => ({
      what: `${h.where} (\`${effect}()\`)`,
      source: ui.name,
      origin: h.origin,
    })),
});

/** Where each post-freeze construct is used.  A `Record` over the union, so a
 *  construct cannot be listed without its detector. */
/** Words that already named a member when the targets froze; every frozen
 *  emitter spells them. */
const FROZEN_MEMBER_KEYWORDS: ReadonlySet<string> = new Set(
  (
    "write exists send step undo final published bytes unchecked using is has " +
    "path form part reply attachment origins protected stamped"
  ).split(" "),
);

/** Words a field could not be called when the targets froze. */
const FIELD_WORDS_AFTER_FREEZE: ReadonlySet<string> = new Set(
  "contains create destroy find from notFound where".split(" "),
);

const isNewMemberName = (name: string): boolean =>
  isGrammarKeyword(name) && !FROZEN_MEMBER_KEYWORDS.has(name);

/** An operation could not take a contract verb either; the other member kinds
 *  always could. */
const isNewOperationName = (name: string): boolean =>
  isNewMemberName(name) || CONTRACT_VERBS.has(name);

/** Whether a body holds a `for`. */
function loops(stmts: readonly StmtIR[]): boolean {
  let found = false;
  for (const s of stmts)
    walkStmtsDeep(s, (n) => {
      found ||= n.kind === "for-each";
    });
  return found;
}

/** Whether some part of `agg` has several clauses that only its rows' keys tell apart, or
 *  one in the root and one in another part. */
function keysPartsByClause(agg: EnrichedAggregateIR): boolean {
  if (agg.isAbstract || agg.builtin) return false;
  const tables = !aggregateIsEventSourced(agg) && effectiveSavingShape(agg) === "relational";
  return agg.parts.some((part) => {
    const sites = containmentsOfPart(agg, part.name);
    const mixed = sites.some((s) => s.nested) && sites.some((s) => !s.nested);
    return sites.length > 1 && (tables || mixed);
  });
}

function keywordNamedMembers(ctx: BoundedContextIR): ConstructUse[] {
  const uses: ConstructUse[] = [];
  const add = (name: string, what: string, source: string, origin?: OriginRef): void => {
    if (isNewMemberName(name)) uses.push({ what, source, origin });
  };
  const addOperation = (name: string, what: string, source: string, origin?: OriginRef): void => {
    if (isNewOperationName(name)) uses.push({ what, source, origin });
  };
  for (const s of ctx.domainServices) {
    for (const op of s.operations) {
      add(op.name, `'${op.name}' of domain service '${s.name}'`, s.name);
    }
  }
  for (const v of ctx.valueObjects) {
    for (const f of v.functions)
      add(f.name, `function '${f.name}' of value object '${v.name}'`, v.name);
  }
  for (const e of ctx.enums) {
    for (const v of e.values) add(v, `value '${v}' of enum '${e.name}'`, e.name);
  }
  for (const a of ctx.aggregates) {
    for (const f of [...a.fields, ...a.parts.flatMap((p) => p.fields)]) {
      if (FIELD_WORDS_AFTER_FREEZE.has(f.name)) {
        uses.push({ what: `field '${f.name}' of aggregate '${a.name}'`, source: a.name });
      }
    }
    for (const op of [...a.operations, ...a.creates]) {
      // An unnamed `create` carries the name "create".
      if (op.name && op.name !== "create")
        addOperation(op.name, `'${op.name}' of aggregate '${a.name}'`, a.name, op.origin);
    }
    for (const f of [...a.functions, ...a.parts.flatMap((p) => p.functions)]) {
      add(f.name, `function '${f.name}' of aggregate '${a.name}'`, a.name);
    }
  }
  return uses;
}

/** The rows of `servedRows` whose hidden fields only a live target leaves out. */
const HIDING_ROWS = { event: "", projection: "projection/", workflow: "" } as const;

/** Every `internal` or `secret` field of an event, a folded projection or a
 *  workflow's state that `ctx` serves. */
function hiddenRowFields(ctx: BoundedContextIR, sys: SystemIR): ConstructUse[] {
  return servedRows(ctx, contextsOf(sys, ctx)).flatMap(({ kind, name, fields }) =>
    kind === "event" || kind === "projection" || kind === "workflow"
      ? fields.filter(isNeverRead).map((f) => ({
          what: `${kind} field '${ctx.name}.${name}.${f.name}'`,
          source: `${ctx.name}/${HIDING_ROWS[kind]}${name}.${f.name}`,
          origin: f.origin,
        }))
      : [],
  );
}

type IrNode = Readonly<Record<string, unknown>>;

/** Whether any object under `node` answers `test`.  Types and expressions sit in every
 *  slot of a declaration, so the search follows the data, not a list of slots; the
 *  model is a tree of plain values. */
/** The forms `primitive` of `ui` that say what the page does after the write. */
function thenOf(ui: UiIR, primitive: string): ConstructUse[] {
  const uses: ConstructUse[] = [];
  forEachUiExpr(ui, ({ expr, source }) => {
    if (expr.kind === "call" && expr.name === primitive && expr.argNames?.includes("then"))
      uses.push({ what: source, source, origin: expr.origin });
  });
  return uses;
}

/** The calls of `ui` that `uses` accepts. */
function callsIn(ui: UiIR, uses: (c: ExprIR & { kind: "call" }) => boolean): ConstructUse[] {
  const found: ConstructUse[] = [];
  forEachUiExpr(ui, ({ expr, source }) => {
    if (expr.kind === "call" && uses(expr))
      found.push({ what: source, source, origin: expr.origin });
  });
  return found;
}

function holds(node: unknown, test: (n: IrNode) => boolean): boolean {
  if (Array.isArray(node)) return node.some((n) => holds(n, test));
  if (typeof node !== "object" || node === null) return false;
  const n = node as IrNode;
  return test(n) || Object.values(n).some((v) => holds(v, test));
}

/** The declarations of `ctx` that hold such an object: the records only when nothing
 *  else does, since `has handlers` repeats a field in the records of its operations. */
function membersHolding(ctx: BoundedContextIR, test: (n: IrNode) => boolean): ConstructUse[] {
  const uses = (members: readonly { name: string; origin?: OriginRef }[]): ConstructUse[] =>
    members
      .filter((m) => holds(m, test))
      .map((m) => ({
        what: `'${ctx.name}.${m.name}'`,
        source: `${ctx.name}/${m.name}`,
        origin: m.origin,
      }));
  const rest = Object.entries(ctx)
    .filter(([slot]) => slot !== "payloads")
    .flatMap(([, v]) => (Array.isArray(v) ? v : []))
    .filter((m): m is { name: string; origin?: OriginRef } => typeof m?.name === "string");
  const found = uses(rest);
  return found.length > 0 ? found : uses(ctx.payloads);
}

const isSizedDecimal = (n: IrNode): boolean => n.kind === "primitive" && n.precision !== undefined;

const isExact = (t: unknown): boolean => {
  const n = t as IrNode | undefined;
  return n?.kind === "optional" ? isExact(n.inner) : n?.kind === "primitive" && n.name === "money";
};
const isExactProduct = (n: IrNode): boolean =>
  n.kind === "binary" &&
  (n.op === "*" || n.op === "/") &&
  isExact(n.leftType) &&
  isExact(n.rightType);

export const POST_FREEZE_ROWS: Readonly<Record<PostFreezeConstruct, PostFreezeRow>> = {
  "aggregate:accessRecord@context": {
    label:
      "an access record (a reason for a switch outside the top tenant, and the record it writes)",
    // The registry rung lets a caller switch into a foreign tenant, and every such
    // switch writes the built-in `AccessRecord`, which only a live backend serves.
    backend: (ctx, sys) => {
      const found = registryOf(sys);
      if (!found || ctx.name !== found.context.name || !switchLeavesHomeTenant(sys)) return [];
      const registry = found.aggregate.name;
      return [
        {
          what: `the registry rung on '${registry}' (it writes the built-in AccessRecord)`,
          source: `${ctx.name}/${registry}`,
          origin: found.aggregate.origin,
        },
      ];
    },
  },
  "aggregate:builtin@context": {
    label: "the built-in aggregates (`DeadLetter`, `AuditEntry`)",
    // The built-in's own declarations are not a use: a context a live backend
    // also serves keeps them.  Nor is `policy { read AuditEntry … }` where the
    // context serves a history: it gates that read, which every backend renders.
    backend: (ctx) => {
      const history = ctx.repositories.some((r) => r.historyFind);
      const names = builtinNamesIn({
        ...withBuiltinsWhereLive(ctx, false),
        policyReadGates: (ctx.policyReadGates ?? []).filter(
          (g) => !history || g.aggregate !== AUDIT_ENTRY_AGGREGATE,
        ),
      });
      return names.length === 0
        ? []
        : [
            {
              what: `context '${ctx.name}' (naming ${quoted(names)})`,
              source: ctx.name,
              origin: ctx.origin,
            },
          ];
    },
    ui: (ui) => {
      const names = builtinNamesIn(ui);
      return names.length === 0
        ? []
        : [
            {
              what: `ui '${ui.name}' (naming ${quoted(names)})`,
              source: ui.name,
              origin: undefined,
            },
          ];
    },
  },
  "arg:chartLabel@ui": {
    label: "`Chart`'s `label:`",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if (expr.kind === "call" && expr.name === "Chart" && expr.argNames?.includes("label"))
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "arg:createFormThen@ui": {
    label: "`CreateForm`'s `then:`",
    ui: (ui) => thenOf(ui, "CreateForm"),
  },
  "arg:fileLinkLabel@ui": {
    label: "`FileLink`'s `label:`",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if (expr.kind === "call" && expr.name === "FileLink" && expr.argNames?.includes("label"))
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "arg:operationFormThen@ui": {
    label: "`OperationForm`'s `then:`",
    ui: (ui) => thenOf(ui, "OperationForm"),
  },
  "arg:selectFieldMultiple@ui": {
    label: "`SelectField`'s `multiple:`",
    ui: (ui) => callsIn(ui, (c) => c.name === "SelectField" && picksSeveral(c)),
  },
  "arg:selectFieldOwnOptions@ui": {
    label: "a `SelectField` without `options:`",
    ui: (ui) =>
      callsIn(ui, (c) => {
        const type = c.name === "SelectField" ? boundState(c, "bind")?.type : undefined;
        return (
          type !== undefined &&
          controlArg(c, "options") === undefined &&
          offersOwnOptions(heldValue(type).one)
        );
      }),
  },
  "arm:forbidden@QueryView": {
    label: "a `forbidden:` arm on `QueryView`",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if (
          expr.kind === "call" &&
          expr.name === "QueryView" &&
          expr.argNames?.includes("forbidden")
        )
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "audit:nestedCall@commandHandler": {
    label: "an audited call inside a loop or a branch of a command handler",
    backend: (ctx) => {
      const uses: { what: string; source: string }[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.kind !== "command-handler" || b.form !== "workflow") return;
        const [subject] = queuedAuditSubjects(b.stmts, b.decl.savesAtExit, ctx);
        if (subject === undefined) return;
        uses.push({
          what: `handler '${ctx.name}.${entryName(b)}' (on '${subject}')`,
          source: `${ctx.name}/handler/${entryName(b)}`,
        });
      });
      return uses;
    },
  },
  "auth:audienceClaim@system": {
    label: "an audience in another access-token claim than `aud`",
    // Every context of the deployable is asked; the setting is the system's.
    backend: (ctx, sys, d) => {
      const oidc = sys.auth?.oidc;
      if (!d.auth?.required || !oidc || oidc.audienceClaim === AUDIENCE_CLAIM) return [];
      if (d.contextNames[0] !== ctx.name) return [];
      return [{ what: `the \`auth\` block ('${oidc.audienceClaim}')`, source: sys.name }];
    },
  },
  "binding:send@route": {
    label: 'a `send` route\'s binding block (`raw body`, `header "…"`)',
    backend: (ctx, sys, d) => {
      const uses: ConstructUse[] = [];
      for (const api of sys.apis) {
        if (!d.serves.includes(api.name)) continue;
        for (const r of api.routes) {
          if (r.binding.kind !== "send" || r.binding.context !== ctx.name) continue;
          if (r.binding.binds.length === 0) continue;
          uses.push({
            what: `route '${r.method} ${r.path}' of api '${api.name}'`,
            source: api.name,
            origin: r.origin,
          });
        }
      }
      return uses;
    },
  },
  "call:actionArgs@page": {
    label: "a page action called with arguments (`onClick: ship(row.id)`)",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      const scan = (what: string, body: ExprIR | undefined): void => {
        if (!body) return;
        walkExprDeep(body, (e) => {
          if (e.kind === "action-ref" && e.callArgs) {
            uses.push({
              what: `${what} (\`${e.actionName}(…)\`)`,
              source: ui.name,
              origin: undefined,
            });
          }
        });
      };
      for (const p of ui.pages) scan(`page ${p.name}`, p.body);
      for (const c of ui.components) scan(`component ${c.name}`, c.body);
      return uses;
    },
  },
  "call:apiOperation@page": {
    label: "a page's call on an api operation (`SalesApi.shipOrder(…)`)",
    ui: (ui, sys) =>
      pageCallsOf(ui, sys).map((c) => ({
        what: `${c.site} (\`${c.api}.${c.operation}(…)\`)`,
        source: ui.name,
        origin: undefined,
      })),
  },
  "call:bareRemoteApi@workflow": {
    label:
      "a call on an in-system api written as a statement (bind it with `let <name> = …` instead)",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (body) => {
        if (body.form !== "workflow") return;
        for (const top of body.stmts) {
          walkWorkflowStmtsDeep(top, (st) => {
            // The statement's own call: a remote call among a resource verb's
            // arguments is an expression, which every backend renders.
            if (st.kind !== "resource-call") return;
            const op = "remoteApiOp" in st.call ? st.call.remoteApiOp : undefined;
            if (op)
              uses.push({ what: `'${op.resourceName}.${op.operationId}(…)'`, source: body.source });
          });
        }
      });
      return uses;
    },
  },
  "call:createAction@eventLog": {
    label: "`X.create(…)` on an event-sourced aggregate whose create action takes parameters",
    backend: (ctx) => {
      const runsAction = new Set(
        ctx.aggregates
          .filter((a) => a.persistedAs === "eventLog" && a.creates.some((c) => c.params.length > 0))
          .map((a) => a.name),
      );
      const uses: ConstructUse[] = [];
      if (runsAction.size === 0) return uses;
      const bodies = [
        ...(ctx.workflows ?? []).flatMap((wf) => [
          ...wf.creates.map((c) => ({
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
            s: c.statements,
          })),
          ...(wf.subscriptions ?? []).map((on) => ({
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
            s: on.statements,
          })),
        ]),
        ...(ctx.commandHandlers ?? []).map((h) => ({
          source: `${ctx.name}/${h.name}`,
          origin: undefined,
          s: h.statements,
        })),
      ];
      for (const b of bodies) {
        for (const top of b.s) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind === "factory-let" && runsAction.has(st.aggName))
              uses.push({ what: b.source, source: b.source, origin: b.origin });
          });
        }
      }
      return uses;
    },
  },
  "call:gatedOperation@body": {
    label: "a call of an operation that has a `requires` or reads the caller",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "stmts" || (b.kind !== "operation" && b.kind !== "create")) return;
        const judges =
          b.stmts.some((s) => s.kind === "requires" && s.calledOp !== undefined) ||
          operationCallsIn(b.stmts).some((c) => c.called !== undefined);
        if (!b.aggregate || b.alias || !judges) return;
        uses.push({
          what: `'${b.aggregate.name}.${b.decl.name}'`,
          source: `${ctx.name}/${b.aggregate.name}`,
          origin: b.decl.origin,
        });
      });
      return uses;
    },
  },
  "call:guardedOp@body": {
    label: "a call to an operation whose gate reads a repository through `exists`",
    backend: (ctx) =>
      guardedOpCalls(ctx).map((c) => ({
        what: `${c.owner} (\`${c.call}\`)`,
        source: c.owner,
      })),
  },
  "clause:ignoring@load": {
    label: "`get(…) ignoring …` (bind `find(…) ignoring …` with `if let` instead)",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (body) => {
        if (body.form !== "workflow") return;
        if (body.kind === "command-handler" && macroNameOf(body.decl.origin) === "handlers") return;
        for (const top of body.stmts) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind === "repo-let" && st.op === "load" && st.bypassRead)
              uses.push({ what: `the load of '${st.name}'`, source: body.source });
          });
        }
      });
      return uses;
    },
  },
  "clause:isolation@commandHandler": {
    label: "`isolationLevel: <level>`",
    backend: (ctx) =>
      (ctx.commandHandlers ?? [])
        .filter((h) => h.isolation)
        .map((h) => ({
          what: `commandHandler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
  },
  "clause:rowSecurity@resource": {
    label: "`rowSecurity:`",
    backend: (ctx, sys) =>
      sys.resources
        .filter((r) => r.contextName === ctx.name && r.rowSecurity !== undefined)
        .map((r) => ({ what: `resource '${r.name}'`, source: r.name })),
  },
  "clause:searchIndex@resource": {
    label: "a word index (`index: [Task.search(title)]`)",
    backend: (ctx, sys) =>
      sys.resources
        .filter((r) => r.contextName === ctx.name && r.manualIndexes.some((i) => i.search))
        .map((r) => ({ what: `resource '${r.name}'`, source: r.name })),
  },
  "contains:repeated@aggregate": {
    label: "a part type contained more than once",
    backend: (ctx) =>
      (ctx.aggregates as EnrichedAggregateIR[]).filter(keysPartsByClause).map((a) => ({
        what: `aggregate '${a.name}'`,
        source: `${ctx.name}/${a.name}`,
        origin: a.origin,
      })),
  },
  "decl:port@context": {
    label: "a `port`",
    backend: (ctx) =>
      ctx.ports.map((p) => ({
        what: `port '${ctx.name}.${p.name}'`,
        source: `${ctx.name}/${p.name}`,
      })),
  },
  "default:firstValue@eventLog": {
    label: "a default that a new event-sourced aggregate starts at",
    backend: (ctx) =>
      ctx.aggregates
        .filter((a) => aggregateIsEventSourced(a) && !a.isAbstract)
        .flatMap((a) =>
          startingDefaults(
            a.fields,
            "stream",
            eventLogCreateEffects(
              a,
              a.fields.map((f) => f.name),
            ),
          ).map((f) => ({
            what: `field '${ctx.name}.${a.name}.${f.name}'`,
            source: `${ctx.name}/${a.name}.${f.name}`,
            origin: f.origin,
          })),
        ),
  },
  "default:firstValue@workflowState": {
    label: "a default other than the zero of its type on a workflow's state field",
    backend: (ctx) =>
      ctx.workflows
        .filter((w) => w.correlationField)
        .flatMap((w) =>
          startingDefaults(
            w.stateFields.filter((f) => f.name !== w.correlationField),
            w.eventSourced ? "stream" : "row",
            workflowCreateEffects(
              w,
              w.stateFields.map((f) => f.name),
            ),
          )
            .filter((f) => !isStateZero(f.default, f, ctx))
            .map((f) => ({
              what: `state field '${ctx.name}.${w.name}.${f.name}'`,
              source: `${ctx.name}/${w.name}.${f.name}`,
              origin: f.origin,
            })),
        ),
  },
  "default:storeValueObject@ui": {
    label: "a value object as a store field's initial value",
    ui: (ui) =>
      ui.stores.flatMap((s) =>
        s.state
          .filter((f) => {
            let builds = false;
            if (f.init)
              walkExprDeep(f.init, (e) => {
                if (e.kind === "call" && e.callKind === "value-object-ctor") builds = true;
              });
            return builds;
          })
          .map((f) => ({
            what: `store '${s.name}' field '${f.name}'`,
            source: ui.name,
            origin: undefined,
          })),
      ),
  },
  "default:storedEvent@replay": {
    label: "a default on a stored event's field",
    backend: (ctx) => {
      const stored = new Set(storedEventNames(ctx));
      return ctx.events
        .filter((e) => stored.has(e.name))
        .flatMap((e) =>
          e.fields
            .filter((f) => f.default)
            .map((f) => ({
              what: `'${ctx.name}.${e.name}.${f.name}'`,
              source: `${ctx.name}/${e.name}`,
              origin: f.origin ?? e.origin,
            })),
        );
    },
  },
  "effect:signIn@action": sessionEffectRow("signIn"),
  "effect:signOut@action": sessionEffectRow("signOut"),
  "event:namesake@deployable": {
    label: "an event of another context whose name a third context declares too",
    backend: (ctx, sys, d) => {
      // The deployable's own fact, reported once.
      if (ctx.name !== d.contextNames[0]) return [];
      const names = [...eventsByKey(sys.subdomains.flatMap((s) => s.contexts)).values()];
      const twice = (event: string): boolean =>
        names.filter((e) => declaredEvent(e.name) === declaredEvent(event)).length > 1;
      const heard = [...eventHomes(sys, d)].map(([event, home]) => [home, event] as const);
      const carried = brokerChannelBindings(d, sys).flatMap((b) =>
        [...b.events, ...(b.namesakes ?? [])].map((event) => [b.contextName, event] as const),
      );
      const foreign = [...heard, ...carried].filter(
        ([home, event]) => !d.contextNames.includes(home) && twice(event),
      );
      return [...new Set(foreign.map(([home, event]) => eventKey(home, event)))].map((key) => ({
        what: `event '${key}'`,
        source: `${sys.name}/${d.name}`,
        origin: d.origin,
      }));
    },
  },
  "expr:existsCrossContext@query": {
    label: "an `exists` over another context's aggregate",
    backend: (ctx) =>
      foreignExists(ctx).map((x) => ({
        what: `\`exists ${x.aggregate}\``,
        source: ctx.name,
        ...(x.origin ? { origin: x.origin } : {}),
      })),
  },
  "expr:listMembership@query": {
    label: "a query condition testing a column against a list parameter (`ids.contains(this.id)`)",
    backend: (ctx) => [
      ...queryConditions(ctx, hasListMembership),
      ...ctx.projections
        .filter((p) => p.query?.filter && hasListMembership(p.query.filter))
        .map((p) => ({
          what: `projection '${p.name}'`,
          source: `${ctx.name}/projection/${p.name}`,
          origin: p.origin,
        })),
    ],
  },
  "expr:listPlusItem@body": {
    label: "`list + item`",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (isListPlusItem(expr)) uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if (isListPlusItem(expr)) uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "expr:matches@query": {
    label: "a word search in a query condition (`matches(q, this.title)`)",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.form === "expr" && hasWordSearch(b.expr))
          uses.push({ what: b.source, source: b.source });
      });
      return uses;
    },
  },
  "expr:moneyDisplay@ui": {
    label: "`Money(m)` over a built-in `Money`",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if (expr.kind === "call" && moneyDisplayValue(expr))
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "expr:moneyFold@body": {
    label: "`Money.zero(c)` and a `.sum` over `Money`",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        const zero = expr.kind === "call" && expr.moneyZero === true;
        const sum = expr.kind === "method-call" && moneySumPlan(expr) !== undefined;
        if (zero || sum) uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "expr:moneyOp@body": {
    label: "operators over `Money` (`+ - * /`, a ratio, an ordering)",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (expr.kind === "binary" && moneyOpPlan(expr))
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "expr:paramTerm@query": {
    label: "a query condition that reads only parameters (`type == null`)",
    backend: (ctx) => queryConditions(ctx, hasParamTerm),
  },
  "expr:snapshot@body": {
    label: "`snapshot(x)` and `changes(a, b)`",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (expr.kind === "call" && expr.stdlibSnapshot)
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "expr:with@body": {
    label: "`x with { … }`",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        if ((expr.kind === "call" || expr.kind === "object") && expr.withCopy)
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if ((expr.kind === "call" || expr.kind === "object") && expr.withCopy)
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "field:pagingControl@queryRecord": {
    label: "a paging field in a paged query handler's record (`page: int`)",
    backend: (ctx) =>
      ctx.queryHandlers
        .filter(
          (h) =>
            routedPagedRun(h) &&
            h.params.some((p) =>
              requestRecordFor(p.type, ctx)?.fields.some((f) =>
                pagingControls(h).some((c) => c === f.name),
              ),
            ),
        )
        .map((h) => ({
          what: `queryHandler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
          origin: h.origin,
        })),
  },
  "fold:sharedEvents@projection": {
    label: "a folded projection over both shared and tenant events",
    backend: (ctx) =>
      ctx.projections
        .filter((p) => foldParts(p).shared)
        .map((p) => ({
          what: `projection '${ctx.name}.${p.name}'`,
          source: `${ctx.name}/${p.name}`,
          origin: p.origin,
        })),
  },
  "gate:lifecycle@sentHandler": {
    label: "a sent command whose handler creates or removes a row behind a `requires` gate",
    backend: (ctx, sys) => {
      const contexts = sys.subdomains.flatMap((s) => s.contexts);
      const uses = new Map<string, ConstructUse>();
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "workflow") return;
        for (const send of sendsIn(b.stmts)) {
          const target = contexts.find((c) => c.name === send.context);
          const handler = target && sentBody(target, send.record);
          if (!target || !handler) continue;
          let gated = false;
          for (const st of handler.statements)
            walkWorkflowStmtsDeep(st, (n) => {
              if (n.kind === "factory-let" || n.kind === "repo-delete")
                gated ||= callGates(n, target, "request").some(
                  (g) =>
                    !(
                      g.expr.kind === "literal" &&
                      g.expr.lit === "bool" &&
                      g.expr.value === "true"
                    ),
                );
            });
          if (!gated) continue;
          uses.set(handler.name, {
            what: `handler '${target.name}.${handler.name}' (sent as '${send.record}')`,
            source: `${target.name}/handler/${handler.name}`,
          });
        }
      });
      return [...uses.values()];
    },
  },
  "gate:rateLimited@entry": {
    label: "a `rateLimited` clause",
    backend: (ctx) =>
      [
        ...ctx.commandHandlers,
        ...(ctx.queryHandlers ?? []),
        ...ctx.workflows.flatMap((w) => w.creates.map((c) => ({ ...c, name: w.name }))),
        ...ctx.aggregates.flatMap((a) =>
          a.operations.map((op) => ({ ...op, name: `${a.name}.${op.name}` })),
        ),
      ]
        .filter((h) => h.rateLimit)
        .map((h) => ({
          what: `'${ctx.name}.${h.name}' (its \`rateLimited\` clause)`,
          source: `${ctx.name}/${h.name.replace(".", "/")}`,
        })),
  },
  "gate:read@resource": {
    label: "a read gate on a resource (`policy { read <resource> requires … }`)",
    backend: (ctx, sys) => {
      const resources = new Set(
        sys.resources.filter((d) => d.contextName === ctx.name).map((d) => d.name),
      );
      return (ctx.policyReadGates ?? [])
        .filter((g) => resources.has(g.aggregate))
        .map((g) => ({
          what: `context '${ctx.name}' (\`read ${g.aggregate} requires …\`)`,
          source: `${ctx.name}/policy/read ${g.aggregate}`,
          origin: g.origin,
        }));
    },
  },
  "gate:requires@extern": {
    label: "a `requires` gate on hand-written (`extern`) code",
    backend: (ctx) => {
      const gated = (statements: readonly { kind: string }[]) =>
        statements.some((s) => s.kind === "requires");
      const uses: ConstructUse[] = [];
      for (const h of [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]) {
        if (!h.extern || !gated(h.statements)) continue;
        uses.push({
          what: `extern handler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        });
      }
      for (const a of ctx.aggregates) {
        for (const op of a.operations) {
          if (!op.extern || !gated(op.statements)) continue;
          uses.push({
            what: `extern operation '${a.name}.${op.name}'`,
            source: `${ctx.name}/${a.name}.${op.name}`,
            origin: op.origin,
          });
        }
      }
      return uses;
    },
  },
  "history:multiSchema@deployable": {
    label: "audit or provenance history in more than one context schema of one deployable",
    backend: (ctx, sys, d) => {
      const hosted = new Set(d.contextNames);
      const contexts = sys.subdomains
        .flatMap((sd) => sd.contexts)
        .filter((c) => hosted.has(c.name));
      const uses: ConstructUse[] = [];
      for (const kind of ["audit", "provenance"] as const) {
        if (!keepsHistory(ctx, kind) || historySchemas(contexts, sys, kind).length < 2) continue;
        uses.push({ what: `context '${ctx.name}' (its ${kind} history)`, source: ctx.name });
      }
      return uses;
    },
  },
  "join:chained@projection": {
    label: "a `join` keyed on an earlier join's row",
    backend: (ctx) =>
      ctx.projections.filter(chainsJoins).map((p) => ({
        what: `projection '${ctx.name}.${p.name}'`,
        source: `${ctx.name}/projection/${p.name}`,
        origin: p.origin,
      })),
  },
  "key:ignoringTenant@unique": {
    label: "`unique (…) ignoring tenantOwned`",
    backend: (ctx) =>
      ctx.aggregates.flatMap((a) =>
        (a.uniqueKeys ?? [])
          .filter((uk) => uk.ignoring !== undefined)
          .map((uk) => ({
            what: `'${ctx.name}.${a.name}' \`${uk.source}\``,
            source: `${ctx.name}/${a.name}`,
            origin: a.origin,
          })),
      ),
  },
  "markup:frame@ui": {
    label:
      "`frame:`, `subframe:` and the `Frame` / `Subframe` / `Nav` / `NavSection` / `NavLink` primitives",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      if ((ui.frames ?? []).length > 0) {
        uses.push({ what: `ui '${ui.name}' (its \`frame:\`)`, source: ui.name, origin: undefined });
      }
      if ((ui.subframes ?? []).length > 0) {
        uses.push({
          what: `ui '${ui.name}' (its \`subframe:\`)`,
          source: ui.name,
          origin: undefined,
        });
      }
      const bodies = [
        ...ui.pages.map((p) => ({ what: `page '${p.name}'`, body: p.body, origin: p.origin })),
        ...ui.components.map((c) => ({
          what: `component '${c.name}'`,
          body: c.body,
          origin: c.origin,
        })),
      ];
      for (const b of bodies) {
        const used = FRAME_PRIMITIVES.filter((name) => bodyUsesPrimitive(b.body, name));
        if (used.length === 0) continue;
        uses.push({
          what: `${b.what} (${used.map((n) => `\`${n}\``).join(", ")})`,
          source: ui.name,
          origin: b.origin,
        });
      }
      return uses;
    },
  },
  "mask:projectionRow@projection": {
    label: "`mask unless` on a projection column",
    backend: (ctx) =>
      ctx.projections
        .filter((p) => projectionRowMasks(p).length > 0)
        .map((p) => ({
          what: `projection '${ctx.name}.${p.name}'`,
          source: `${ctx.name}/projection/${p.name}`,
          origin: p.origin,
        })),
  },
  "match:enumValue@body": {
    label: "a `match` on an enum value",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (expr.kind === "match" && expr.overEnum)
          uses.push({ what: `'${source}'`, source, origin: undefined });
      });
      eachContextBody(ctx, {}, (body) => {
        const visit = (s: StmtIR | WorkflowStmtIR): void => {
          if (s.kind === "if" && s.overEnum)
            uses.push({ what: `'${body.source}'`, source: body.source, origin: s.origin });
        };
        if (body.form === "workflow") {
          for (const top of body.stmts) walkWorkflowStmtsDeep(top, visit);
        } else if (body.form === "stmts") {
          for (const top of body.stmts) walkStmtsDeep(top, visit);
        }
      });
      return uses;
    },
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if (expr.kind === "match" && expr.overEnum)
          uses.push({ what: `'${source}'`, source, origin: undefined });
      });
      allUiBodies(ui, (b) => {
        if (b.form !== "stmts") return;
        for (const top of b.stmts) {
          walkStmtsDeep(top, (s) => {
            if (s.kind === "if" && s.overEnum)
              uses.push({ what: `\`${entryName(b)}\``, source: ui.name, origin: s.origin });
          });
        }
      });
      return uses;
    },
  },
  "match:namedUnion@body": {
    label: "a `match` on a value of a named union",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      const check = (
        m: { readonly subject?: ExprIR; readonly subjectType?: TypeIR },
        source: string,
      ): void => {
        const declared = m.subject?.kind === "ref" ? m.subject.type : undefined;
        if (declared?.kind !== "entity" || m.subjectType?.kind !== "union") return;
        uses.push({
          what: `'${source}' (\`match\` on a '${declared.name}')`,
          source,
          origin: undefined,
        });
      };
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (expr.kind === "match") check(expr, source);
      });
      eachContextBody(ctx, {}, (body) => {
        if (body.form !== "workflow") return;
        for (const top of body.stmts) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind === "variant-match") check(st, body.source);
          });
        }
      });
      return uses;
    },
  },
  "match:okArm@ui": {
    label: "an `Ok => …` arm on an operation that returns nothing",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      allUiBodies(ui, (b) => {
        if (b.form !== "stmts") return;
        for (const top of b.stmts) {
          walkStmtsDeep(top, (s) => {
            if (s.kind === "variant-match" && s.arms.some((a) => a.ok)) {
              uses.push({ what: `\`${entryName(b)}\``, source: ui.name, origin: undefined });
            }
          });
        }
      });
      return uses;
    },
  },
  "match:routedWrite@ui": {
    label: "`match await` on a create, a delete, a handler or a workflow start",
    ui: (ui, sys) =>
      awaitedCallsOf(awaitingHosts(ui))
        .filter((c) => c.pageApiOp.kind !== "operation" && awaitedWrite(sys, c))
        .map((c) => ({
          what: `\`${c.pageApiOp.apiName}.${c.pageApiOp.operationId}\``,
          source: ui.name,
          origin: undefined,
        })),
  },
  "member:hiddenField@row": {
    label: "an `internal` or `secret` field of an event, a projection or a workflow's state",
    backend: (ctx, sys) => hiddenRowFields(ctx, sys),
  },
  "member:hiddenField@valueObject": {
    label: "an `internal` or `secret` value object field",
    backend: (ctx) => hiddenValueObjectFields(ctx),
    ui: (ui, sys, d) =>
      sys.subdomains
        .flatMap((sd) => sd.contexts)
        .filter((ctx) => d.contextNames.includes(ctx.name))
        .flatMap((ctx) =>
          hiddenValueObjectFields(ctx).map((u) => ({
            ...u,
            what: `ui '${ui.name}' reading ${u.what}`,
          })),
        ),
  },
  "member:internalOperation@aggregate": {
    label: "an `internal` operation, create or destroy",
    backend: (ctx) =>
      ctx.aggregates.flatMap((a) =>
        [...a.operations, ...a.creates, ...a.destroys]
          .filter((op) => op.visibility === "internal")
          .map((op) => ({
            what: `${op.kind === "mutate" ? "operation" : op.kind} '${a.name}.${op.name}'`,
            source: `${ctx.name}/${a.name}.${op.name}`,
            origin: op.origin,
          })),
      ),
  },
  "member:observe@aggregate": {
    label: "an `observe` member",
    backend: (ctx) =>
      ctx.aggregates.filter(hasObservers).map((a) => ({
        what: `aggregate '${a.name}'`,
        source: `${ctx.name}/${a.name}`,
        origin: a.origin,
      })),
  },
  "member:observeRead@context": {
    label: "an `observe onRead | onDisclose` member (`is readAudited`, `is disclosureAudited`)",
    backend: (ctx) =>
      declaredReadObservers(ctx)
        .slice(0, 1)
        .map(({ observer, aggregate }) => ({
          what: aggregate ? `aggregate '${aggregate.name}'` : `context '${ctx.name}'`,
          source: aggregate ? `${ctx.name}/${aggregate.name}` : ctx.name,
          origin: observer.origin ?? aggregate?.origin ?? ctx.origin,
        })),
  },
  "member:operation@entityPart": {
    label: "an operation declared on an entity part",
    backend: (ctx) =>
      ctx.aggregates.flatMap((a) =>
        a.parts.flatMap((p) =>
          p.operations.map((o) => ({
            what: `'${p.name}.${o.name}'`,
            source: `${ctx.name}/${a.name}`,
            origin: o.origin,
          })),
        ),
      ),
  },
  "name:keyword@member": {
    label: "a member named by a keyword or contract verb (`operation find()`, `enum E { type }`)",
    backend: (ctx) => keywordNamedMembers(ctx),
  },
  "name:shared@deployable": {
    label: "a declaration whose name another one in the same deployable has too",
    // The deployable's own fact, reported once.
    backend: (ctx, sys, d) => (ctx.name === d.contextNames[0] ? sharedNameUses(sys, d) : []),
    ui: (_ui, sys, d) => sharedNameUses(sys, d),
  },
  "op:exactProduct@body": {
    label: "a product or quotient of two exact decimals (`money`, `decimal(p, s)`)",
    backend: (ctx) => membersHolding(ctx, isExactProduct),
    ui: (ui) => (holds(ui, isExactProduct) ? [{ what: `ui '${ui.name}'`, source: ui.name }] : []),
  },
  "page:public@ui": {
    label: "a page shown without sign-in (`requires true` under `auth: ui`)",
    ui: (ui, _sys, d) =>
      d.auth?.ui || d.auth?.required
        ? ui.pages.filter(isPublicPage).map((p) => ({
            what: `page '${p.name}' of ui '${ui.name}'`,
            source: ui.name,
            origin: p.origin,
          }))
        : [],
  },
  "param:inputOnly@create": {
    label: "an input-only create param (named by no field, read by the create's body)",
    backend: (ctx) =>
      ctx.aggregates.flatMap((a) =>
        inputOnlyCreateParams(a).map((p) => ({
          what: `'${ctx.name}.${a.name}.create' param '${p.name}'`,
          source: `${ctx.name}/${a.name}`,
          origin: a.origin,
        })),
      ),
  },
  "param:linkTenant@route": {
    label:
      "a link that names its tenant in the query (a tenant switcher's link to a link-only route)",
    backend: (ctx, sys, d) => {
      const linkOnly = new Set(
        linkOnlyRoutes(sys.apis, [ctx], sys.subdomains).map((r) => `${r.api}.${r.operationId}`),
      );
      if (linkOnly.size === 0) return [];
      const served = sys.deployables.filter((f) => f.name === d.name || f.targetName === d.name);
      return served
        .flatMap((f) => mountedUis(sys, f))
        .filter(({ ui }) => orgSwitchCallsOf(ui).length > 0)
        .flatMap(({ ui }) =>
          pageCallsOf(ui, sys)
            .filter((c) => linkOnly.has(`${c.api}.${c.operation}`))
            .map((c) => ({
              what: `ui '${ui.name}' (${c.site}, \`${c.api}.${c.operation}\`)`,
              source: ui.name,
              origin: undefined,
            })),
        );
    },
  },
  "policy:levelWithoutTenant@context": {
    label: "a level rule (`allow own`, `allow local … when` / `where`) on data with no tenant",
    backend: (ctx) =>
      [...(ctx.policyReadLevels ?? []), ...(ctx.policyWriteLevels ?? [])]
        .filter((l) => {
          const agg = ctx.aggregates.find((a) => a.name === l.aggregate);
          return (
            agg !== undefined &&
            tenancySlot(agg) === undefined &&
            (l.level === "own" ||
              (l.level === "local" && (l.when !== undefined || l.where !== undefined)))
          );
        })
        .map((l) => ({ what: `\`${l.source}\``, source: `${ctx.name}/policy` })),
  },
  "policy:registryRung@context": {
    label: "the registry rung (`allow on <Registry> when …`)",
    backend: (ctx) =>
      [...(ctx.policyReadLevels ?? []), ...(ctx.policyWriteLevels ?? [])]
        .filter((l) => l.level === "crossTenant")
        .map((l) => ({ what: `\`${l.source}\``, source: `${ctx.name}/policy` })),
  },
  "policy:writeRule@externHandler": {
    label: "a hand-written (`extern`) handler beside write rules",
    backend: (ctx) => {
      const byName = new Map(ctx.aggregates.map((a) => [a.name, a]));
      const ruleOf = (name: string): string | undefined => {
        for (let a = byName.get(name); a; a = byName.get(a.extendsAggregate ?? "")) {
          const rule = writeRules(ctx).find((r) => r.aggregate === a!.name);
          if (rule) return rule.source;
        }
        return undefined;
      };
      return [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])].flatMap((h) => {
        const reached = handlerHatch(h, ctx, undefined)?.ctx.repositories ?? [];
        const rule = reached.map((r) => ruleOf(r.aggName)).find((r) => r !== undefined);
        if (rule === undefined) return [];
        return [
          {
            what: `extern handler '${ctx.name}.${h.name}' (\`${rule}\`)`,
            source: `${ctx.name}/handler/${h.name}`,
          },
        ];
      });
    },
  },
  "primitive:DateField@body": {
    label: "`DateField`",
    ui: (ui) => callsIn(ui, (c) => c.name === "DateField"),
  },
  "primitive:DateRangeField@body": {
    label: "`DateRangeField`",
    ui: (ui) => callsIn(ui, (c) => c.name === "DateRangeField"),
  },
  "primitive:FilterBar@body": {
    label: "`FilterBar`",
    ui: (ui) => callsIn(ui, (c) => c.name === "FilterBar"),
  },
  "primitive:InstanceView@body": {
    label: "`InstanceView`",
    ui: (ui) => {
      const uses: ConstructUse[] = [];
      forEachUiExpr(ui, ({ expr, source }) => {
        if (expr.kind === "call" && expr.name === "InstanceView")
          uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
  "primitive:OrgSwitch@body": {
    label: "the `OrgSwitch` tenant switcher",
    ui: (ui) =>
      orgSwitchCallsOf(ui).map(() => ({
        what: `ui '${ui.name}' (\`OrgSwitch\`)`,
        source: ui.name,
        origin: undefined,
      })),
  },
  "read:eventStream@queryHandler": {
    label: "an event-stream read (`<Repo>.events(id)`)",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      for (const h of ctx.queryHandlers ?? []) {
        if (readsEventStream(h))
          uses.push({
            what: `queryHandler '${ctx.name}.${h.name}'`,
            source: `${ctx.name}/handler/${h.name}`,
          });
      }
      return uses;
    },
  },
  "read:historyActors@context": {
    label: "an audited aggregate's history with each actor resolved from the tenant's memberships",
    backend: (ctx, sys) => {
      const plan = historyActor(sys);
      if (!plan?.membership) return [];
      return ctx.aggregates
        .filter((a) => resolvesHistoryActors(plan, ctx, a))
        .map((a) => ({
          what: `aggregate '${a.name}' (its history)`,
          source: `${ctx.name}/${a.name}/history`,
          origin: a.origin,
        }));
    },
  },
  "read:maskedSource@projection": {
    label: "a projection over a masked aggregate",
    backend: (ctx, sys) => {
      const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
      return (ctx.projections ?? []).flatMap((p) => {
        const read = gatheredRead(p, ctx, { contexts });
        const masked = (role: "from" | "join") =>
          read.some((r) => r.role === role && carriesFieldMask(r.aggregate));
        // A masked aggregate it joins is `read:producerPolicy`'s to refuse.
        return masked("from") || (p.query?.rowMasks !== undefined && !masked("join"))
          ? [
              {
                what: `projection '${ctx.name}.${p.name}'`,
                source: `${ctx.name}/projection/${p.name}`,
                origin: p.origin,
              },
            ]
          : [];
      });
    },
  },
  "read:membershipRole@principal": {
    label: "a tenant membership (`currentUser.role` and the membership check on every request)",
    backend: (ctx, sys) => {
      const plan = membershipRole(sys);
      if (plan === undefined) return [];
      const uses: ConstructUse[] = [];
      if (plan.context.name === ctx.name)
        uses.push({
          what: `aggregate '${plan.aggregate.name}'`,
          source: `${ctx.name}/${plan.aggregate.name}`,
          origin: plan.aggregate.origin,
        });
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (isPrincipalRoleRead(expr)) uses.push({ what: source, source });
      });
      return uses;
    },
  },
  "read:middleBase@api": {
    label: "a read of a base in the middle of a `sharedTable` hierarchy",
    // A frozen target derives the routes `routes(of:)` writes and derives none for such a
    // base, so what asks for one is refused: a written route, a test's call, a page's.
    backend: (ctx, sys, d) => {
      const served = sys.apis.filter((api) => d.serves.includes(api.name));
      const reads = middleBaseReadNames(ctx);
      if (reads.size === 0) return [];
      const asks = (c: { api: string; operation: string }): boolean =>
        served.some((api) => api.name === c.api) && reads.has(c.operation);
      return [
        ...served.flatMap((api) =>
          api.routes
            .filter((r) => routeContext(r) === ctx.name && middleBaseReadBy(r, ctx) !== undefined)
            .map((r) => ({
              what: `route '${r.method} ${r.path}' of api '${api.name}'`,
              source: api.name,
              origin: r.origin,
            })),
        ),
        ...e2eTestsCalling(sys, d, served, asks).map((t) => ({
          what: `test e2e '${t.name}'`,
          source: `${sys.name}/${t.name}`,
        })),
        ...sys.deployables
          .filter((f) => f.name === d.name || f.targetName === d.name)
          .flatMap((f) => mountedUis(sys, f))
          .flatMap(({ ui }) =>
            pageCallsOf(ui, sys)
              .filter(asks)
              .map((c) => ({
                what: `ui '${ui.name}' (${c.site}, \`${c.api}.${c.operation}\`)`,
                source: ui.name,
              })),
          ),
      ];
    },
  },
  "read:pagedHistory@queryHandler": {
    label: "a paged history read (a queryHandler returning `AuditEntry paged`)",
    backend: (ctx) =>
      (ctx.queryHandlers ?? [])
        .filter((h) => pagedReturn(h.returnType) && pagedRowRead(h)?.kind === "history-let")
        .map((h) => ({
          what: `queryHandler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
  },
  "read:pagedList@queryHandler": {
    label:
      "a paged instance or projection read (a `paged` queryHandler over `W.instances()` or `P.all()`)",
    backend: (ctx) =>
      (ctx.queryHandlers ?? [])
        .filter((h) => pagedReturn(h.returnType) && returnedListRead(h))
        .map((h) => ({
          what: `queryHandler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
  },
  "read:producerPolicy@projection": {
    label: "another context's read gate or a joined aggregate's masks",
    backend: (ctx, sys, d) => {
      const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
      const subdomainOf = subdomainLookup(sys);
      const uses: ConstructUse[] = [];
      for (const p of ctx.projections ?? []) {
        const read = gatheredRead(p, ctx, {
          contexts,
          subdomainOf,
          deployment: { sys, dep: d },
        });
        const s = read.find(appliesProducerPolicy);
        if (!s) continue;
        uses.push({
          what: `projection '${ctx.name}.${p.name}' (reading '${s.context}.${s.aggregate.name}')`,
          source: `${ctx.name}/projection/${p.name}`,
          origin: p.origin,
        });
      }
      return uses;
    },
  },
  "read:queryProjection@queryHandler": {
    label: "a query-time projection read in a queryHandler (`P.all()`, `P.get()`, `P(args).all()`)",
    backend: (ctx, sys) => {
      const uses: ConstructUse[] = [];
      const contexts = sys.subdomains.flatMap((s) => s.contexts);
      // A read a macro wrote is omitted from a frozen backend; a route the
      // author wrote to one would have no handler there.
      const authoredTo = new Set(
        sys.apis.flatMap((api) =>
          authoredRoutesToScaffoldedQueryReads(api, contexts).flatMap((r) => {
            const routed = resolveRoute(r, contexts);
            return routed?.routed.kind === "query"
              ? [`${routed.context.name}.${routed.routed.handler.name}`]
              : [];
          }),
        ),
      );
      for (const h of ctx.queryHandlers ?? []) {
        if (!readsQueryProjection(h, ctx)) continue;
        if (isScaffoldedQueryRead(h, ctx) && !authoredTo.has(`${ctx.name}.${h.name}`)) continue;
        uses.push({
          what: `queryHandler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        });
      }
      return uses;
    },
  },
  "read:roleGrants@principal": {
    label:
      "a role's catalogue grants (`currentUser.permissions` read through `roles { r grants [ … ] }`)",
    backend: (ctx, sys) => {
      const plan = effectivePermissions(sys);
      if (plan === undefined || !plan.grants.some((r) => r.grants.length > 0)) return [];
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (isPrincipalPermissionsRead(expr)) uses.push({ what: source, source });
      });
      return uses;
    },
  },
  "read:visitorPrincipal@handler": {
    label: "a handler that tests whether anybody is signed in (`currentUser != null`)",
    backend: (ctx) =>
      [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]
        .filter(handlesVisitors)
        .map((h) => ({
          what: `handler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
          origin: h.origin,
        })),
  },
  "realtime:rowRuledNotice@channel": {
    label: "a browser notice for a row-ruled source's event (a broadcast channel carries it)",
    backend: (ctx) => {
      const carried = realtimeEventTypes(ctx);
      return [...rowRuledEvents(ctx).keys()]
        .filter((name) => carried.has(name))
        .map((name) => ({ what: `'${ctx.name}.${name}'`, source: `${ctx.name}/${name}` }));
    },
  },
  "record:keylessInstance@workflow": {
    label: "a workflow's `<W>Instance` record that leaves out the workflow's key",
    backend: (ctx) =>
      ctx.workflows.flatMap((wf) => {
        const record = ctx.payloads.find(
          (p) => p.kind === "response" && p.name === instanceRecordName(wf.name),
        );
        if (!record || !wf.correlationField) return [];
        if (record.fields.some((f) => f.name === wf.correlationField)) return [];
        return [
          {
            what: `response '${ctx.name}.${record.name}'`,
            source: `${ctx.name}/${record.name}`,
            origin: record.fields[0]?.origin,
          },
        ];
      }),
  },
  "ref:base@aggregate": {
    label: "a checked reference to a base type",
    backend: (ctx) =>
      ctx.aggregates
        .filter((a) => !a.isAbstract)
        .flatMap((a) =>
          baseReferences(a, ctx).map((r) => ({
            what: `'${ctx.name}.${a.name}.${referencePath(r)}' (\`${r.target} id\`)`,
            source: `${ctx.name}/${a.name}`,
            origin: a.origin,
          })),
        ),
  },
  "ref:state@workflow": {
    label: "a checked reference in a workflow's state or a folded row",
    backend: (ctx, sys) =>
      askedStateReferences(ctx, contextsOf(sys, ctx)).map(({ owner, holder, ref }) => ({
        what: `'${ctx.name}.${owner.name === holder ? "" : `${owner.name}.`}${holder}.${referencePath(ref)}' (\`${ref.target} id\`)`,
        source: `${ctx.name}/${owner.name}`,
      })),
  },
  "ref:unchecked@aggregate": {
    label: "an `unchecked` reference",
    backend: (ctx) =>
      ctx.aggregates.flatMap((a) =>
        scopedReferences(a, ctx)
          .filter((r) => r.unchecked)
          .map((r) => ({
            what: `'${ctx.name}.${a.name}.${referencePath(r)}'`,
            source: `${ctx.name}/${a.name}`,
            origin: a.origin,
          })),
      ),
  },
  "ref:valueObject@aggregate": {
    label: "a checked reference inside a value object",
    backend: (ctx) =>
      ctx.aggregates
        .filter((a) => !a.isAbstract)
        .flatMap((a) =>
          admittedReferences(a, ctx)
            .filter(inValueObject)
            .map((r) => ({
              what: `'${ctx.name}.${a.name}.${referencePath(r)}' (\`${r.target} id\`)`,
              source: `${ctx.name}/${a.name}`,
              origin: a.origin,
            })),
        ),
  },
  "registry:closable@deployable": {
    label: "a `softDeletable` tenant registry (closing a tenant)",
    backend: (ctx, sys, d) => {
      const plan = closableRegistry(sys);
      return plan && d.contextNames[0] === ctx.name && servesClosableTenancy(sys, d.contextNames)
        ? [
            {
              what: `tenant registry '${plan.aggregate.name}' (\`is softDeletable\`)`,
              source: `${plan.context.name}/${plan.aggregate.name}`,
              origin: plan.aggregate.origin,
            },
          ]
        : [];
    },
  },
  "reply:route@api": {
    label: "a route's `reply { … }` block",
    backend: (ctx, sys, d) => {
      const uses: ConstructUse[] = [];
      for (const api of sys.apis) {
        if (!d.serves.includes(api.name)) continue;
        for (const r of api.routes) {
          if (r.binding.kind !== "send" || r.binding.context !== ctx.name) continue;
          if (r.binding.reply.length === 0) continue;
          uses.push({
            what: `route '${r.method} ${r.path}' of api '${api.name}'`,
            source: api.name,
            origin: r.origin,
          });
        }
      }
      return uses;
    },
  },
  "result:branchReturn@entry": {
    label: "a body that answers from the branches of its last statement",
    backend: (ctx) => [
      ...[...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]
        .filter((h) => h.branchAnswer)
        .map((h) => ({
          what: `handler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
      ...ctx.workflows
        .filter((wf) => wf.creates.some((c) => c.branchAnswer))
        .map((wf) => ({
          what: `workflow '${ctx.name}.${wf.name}'`,
          source: `${ctx.name}/workflow/${wf.name}`,
        })),
    ],
  },
  "result:declaredError@externHandler": {
    label: "a declared error (`T or E`) on a hand-written (`extern`) handler",
    backend: (ctx) =>
      [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]
        .filter((h) => h.extern && entryResult(h) !== undefined)
        .map((h) => ({
          what: `extern handler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
  },
  "result:multiSuccess@handler": {
    label: "a handler answering a union with more than one non-`error` variant",
    backend: (ctx) =>
      [...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]
        .filter((h) => {
          const t = h.returnType;
          if (t?.kind !== "union") return false;
          const successes = t.variants.filter(
            (v) => !(v.kind === "entity" && v.declKind === "error"),
          );
          return successes.length > 1;
        })
        .map((h) => ({
          what: `handler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
  },
  "result:nestedMatch@return": {
    label: "a returned `match` with a `match` or a union-typed value in an arm",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "stmts") return;
        let nested = false;
        for (const top of b.stmts) {
          walkStmtsDeep(top, (s) => {
            if (s.kind === "return" && s.armVariants?.some((v) => v.arms)) nested = true;
          });
        }
        if (nested) {
          const kind = b.kind === "domain-service" ? "domain service" : "operation";
          uses.push({
            what: `${kind} '${b.source.replaceAll("/", ".")}'`,
            source: b.source,
          });
        }
      });
      const entries: [string, string, EntryResult | undefined][] = [
        ...[...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]
          .filter((h) => !h.extern)
          .map((h): [string, string, EntryResult | undefined] => [
            "handler",
            h.name,
            entryResult(h),
          ]),
        ...ctx.workflows.map((wf): [string, string, EntryResult | undefined] => [
          "workflow",
          wf.name,
          commandCreateEntryResult(wf),
        ]),
      ];
      for (const [kind, name, er] of entries) {
        if (!er?.leaves.some((l) => l.nested)) continue;
        uses.push({ what: `${kind} '${ctx.name}.${name}'`, source: `${ctx.name}/${kind}/${name}` });
      }
      return uses;
    },
  },
  "result:pagedExtern@queryHandler": {
    label: "a hand-written (`extern`) query handler that answers a page",
    backend: (ctx) =>
      (ctx.queryHandlers ?? [])
        .filter((h) => h.extern && h.returnType && pagedReturn(h.returnType))
        .map((h) => ({
          what: `extern handler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
  },
  "result:perArmMatch@entry": {
    label: "an answered `match` whose arms yield different variants of a `T or E` result",
    backend: (ctx) => [
      ...[...(ctx.commandHandlers ?? []), ...(ctx.queryHandlers ?? [])]
        .filter((h) => !h.extern && perArm(entryResult(h)))
        .map((h) => ({
          what: `handler '${ctx.name}.${h.name}'`,
          source: `${ctx.name}/handler/${h.name}`,
        })),
      ...ctx.workflows
        .filter((wf) => perArm(commandCreateEntryResult(wf)))
        .map((wf) => ({
          what: `workflow '${ctx.name}.${wf.name}'`,
          source: `${ctx.name}/workflow/${wf.name}`,
        })),
    ],
  },
  "route:namedStart@workflow": {
    label: "a named command `create` beside the workflow's own start",
    backend: (ctx) =>
      (ctx.workflows ?? []).flatMap((wf) => {
        const named = commandStarts(wf).flatMap((s) => (s.beside ? [s.beside] : []));
        return named.length === 0
          ? []
          : [
              {
                what: `workflow '${wf.name}' (create ${quoted(named)})`,
                source: `${ctx.name}/${wf.name}`,
                origin: wf.origin,
              },
            ];
      }),
  },
  "route:workflowStart@api": {
    label: "a `send` route that starts a workflow (a record a workflow `create` catches)",
    backend: (ctx, sys, d) =>
      sys.apis
        .filter((api) => d.serves.includes(api.name))
        .flatMap((api) =>
          api.routes.flatMap((route) => {
            const start = routeContext(route) === ctx.name ? routedStart(route, ctx) : undefined;
            return start
              ? [
                  {
                    what: `route '${route.method} ${route.path}' of api '${api.name}' (starts '${start.workflow.name}')`,
                    source: `${sys.name}/${api.name}`,
                  },
                ]
              : [];
          }),
        ),
  },
  "send:query@handler": {
    label: "a query sent from a command or query handler",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "workflow") return;
        if (b.kind !== "command-handler" && b.kind !== "query-handler") return;
        if (sendsIn(b.stmts).length === 0) return;
        uses.push({
          what: `handler '${ctx.name}.${b.decl.name}' (its \`send\`)`,
          source: `${ctx.name}/${b.decl.name}`,
          origin: b.decl.origin,
        });
      });
      return uses;
    },
  },
  "send:workflowStart@workflow": {
    label: "a `send` that starts a workflow (a record a workflow `create` catches)",
    backend: (ctx, sys) => {
      const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
      const uses: ConstructUse[] = [];
      for (const wf of ctx.workflows) {
        const bodies = [
          ...wf.creates.map((c) => c.statements),
          ...wf.subscriptions.map((o) => o.statements),
        ];
        for (const send of bodies.flatMap((b) => sendsIn(b))) {
          const target = contexts.find((c) => c.name === send.context);
          const start = target && workflowStartFor(target, send.record);
          if (!start) continue;
          uses.push({
            what: `workflow '${ctx.name}.${wf.name}' (\`send ${send.record}\` starts '${start.workflow.name}')`,
            source: `${ctx.name}/${wf.name}`,
            origin: wf.origin,
          });
        }
      }
      return uses;
    },
  },
  "state:persistUrl@page": {
    label: "a page's state in its address",
    ui: (ui) =>
      ui.pages.flatMap((p) =>
        urlState(p.state).map((f) => ({
          what: `page '${p.name}' field '${f.name}'`,
          source: ui.name,
          origin: p.origin,
        })),
      ),
  },
  "stmt:advance@e2e": {
    label: "`advance` in a test (the test clock)",
    // The rows run per context; a test belongs to the deployable, so it is
    // reported with its first context only.
    backend: (ctx, sys, d) =>
      ctx.name !== d.contextNames[0]
        ? []
        : movingTests(sys)
            .filter((t) => t.deployableName === d.name)
            .map((t) => ({ what: `test e2e '${t.name}'`, source: `${sys.name}/${t.name}` })),
  },
  "stmt:earlyFail@entry": {
    label: "a `fail` before a body's last statement",
    backend: (ctx) => {
      const uses = new Map<string, { what: string; source: string }>();
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "workflow") return;
        for (const top of b.stmts) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind !== "fail") return;
            const owner = b.workflow ? "workflow" : "handler";
            const name = entryName(b);
            const source = `${ctx.name}/${owner}/${name}`;
            uses.set(source, { what: `${owner} '${ctx.name}.${name}'`, source });
          });
        }
      });
      return [...uses.values()];
    },
  },
  "stmt:for@body": {
    label: "`for` over a held list",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "stmts" || !b.aggregate || b.alias || !loops(b.stmts)) return;
        uses.push({
          what:
            b.kind === "applier"
              ? `'apply(${b.decl.event})' of '${b.aggregate.name}'`
              : `operation '${b.aggregate.name}.${b.member}'`,
          source: `${ctx.name}/${b.aggregate.name}`,
          origin: "origin" in b.decl ? b.decl.origin : undefined,
        });
      });
      return uses;
    },
  },
  "stmt:ignoring@create": {
    label: "`ignoring` on a create",
    backend: (ctx) => {
      const uses = new Map<string, ConstructUse>();
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "workflow") return;
        for (const top of b.stmts) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind !== "factory-let" || !ignoresStamps(st)) return;
            uses.set(b.source, { what: `'${entryName(b)}'`, source: b.source });
          });
        }
      });
      return [...uses.values()];
    },
  },
  "stmt:partWrite@body": {
    label: "changing a contained part in place (`lines.get(id)`, `bill.city := t`)",
    backend: (ctx) =>
      ctx.aggregates
        .filter((a) => partWritesOf(a).written.size > 0 || selectsPartById(a))
        .map((a) => ({ what: `aggregate '${a.name}'`, source: `${ctx.name}/${a.name}` })),
  },
  "stmt:patch@operationBody": {
    label:
      "`n.patch(cmd)`, an `update` that does more than gate and `patch(…)`, or an `update(cmd)` with a command other than the operation's own request",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.kind === "command-handler" && b.form === "workflow") {
          const name = `${ctx.name}.${b.decl.name}`;
          const source = `${ctx.name}/${b.decl.name}`;
          for (const top of b.stmts) {
            walkWorkflowStmtsDeep(top, (st) => {
              if (st.kind !== "op-call") return;
              const patched = mergePatchArgs(ctx, st);
              if (!patched) return;
              // The frozen request schemas know presence only for the request
              // a scaffold writes, with every parameter in it.
              const record = ctx.payloads.find((p) => p.name === patched[0]?.record);
              const slot = record ? requestSlotOf(ctx, record) : undefined;
              const own = slot?.kind === "operation" && slot.operation?.name === st.op;
              if (own && !patched.some((a) => a.unsent)) return;
              // A private patch operation is the author's `n.patch(cmd)`.
              const call = record && st.op === `patch${upperFirst(record.name)}` ? "patch" : st.op;
              uses.push({ what: `'${name}' \`${writtenName(st)}.${call}(…)\``, source });
            });
          }
        }
        if (b.kind === "operation" && b.form === "stmts" && b.decl.patch && b.aggregate) {
          const onlyPatches = b.stmts.every(
            (s) =>
              s.kind === "requires" ||
              (s.kind === "assign" &&
                s.value.kind === "ref" &&
                s.value.refKind === "param" &&
                s.target.segments.length === 1 &&
                s.target.segments[0] === s.value.name),
          );
          if (onlyPatches) return;
          uses.push({
            what: `'${ctx.name}.${b.aggregate.name}.update'`,
            source: `${ctx.name}/${b.aggregate.name}`,
            origin: b.aggregate.origin,
          });
        }
      });
      return uses;
    },
  },
  "stmt:settle@e2e": {
    label: "`settle` / `fail send` in a test (the delivery hooks)",
    backend: (ctx, sys, d) =>
      ctx.name !== d.contextNames[0]
        ? []
        : deliveryTests(sys)
            .filter((t) => t.deployableName === d.name)
            .map((t) => ({ what: `test e2e '${t.name}'`, source: `${sys.name}/${t.name}` })),
  },
  "stmt:tenantLoop@workflow": {
    label: "a `for` over every tenant",
    backend: (ctx) =>
      tenantLoopsOf(ctx).map(({ loop, source }) => ({
        what: `'for ${writtenName(loop)} in ${loop.varAggName}.all()' in ${source}`,
        source,
        origin: loop.origin,
      })),
  },
  "stmt:withTenant@operation": {
    label: "events an operation raises in another tenant",
    backend: (ctx, sys) =>
      ctx.aggregates.flatMap((agg) =>
        agg.operations
          .filter((op) => operationCrossOrgEmits(sys, op.statements).size > 0)
          .map((op) => ({
            what: `operation '${agg.name}.${op.name}'`,
            source: `${ctx.name}/${agg.name}.${op.name}`,
            origin: op.origin ?? agg.origin,
          })),
      ),
  },
  "stmt:withTenant@workflow": {
    label: "`with` blocks",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      eachContextBody(ctx, {}, (b) => {
        if (b.form !== "workflow") return;
        const kind =
          b.workflow !== undefined
            ? "workflow"
            : b.kind === "query-handler"
              ? "queryHandler"
              : "commandHandler";
        for (const top of b.stmts) {
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind === "with-tenant" || st.kind === "with-user")
              uses.push({
                what: `${kind} '${entryName(b)}'`,
                source: `${ctx.name}/${entryName(b)}`,
                origin: b.workflow?.origin,
              });
          });
        }
      });
      return uses;
    },
  },
  "stmt:write@createBody": {
    label: "a `create` body that changes the new row",
    backend: (ctx) =>
      ctx.aggregates
        .filter((a) => createBodyWrites(a).length > 0)
        .map((a) => ({
          what: `'${ctx.name}.${a.name}.create'`,
          source: `${ctx.name}/${a.name}`,
          origin: canonicalCreate(a)?.origin ?? a.origin,
        })),
  },
  "storage:severalDatabases@deployable": {
    label: "a deployable that keeps state in more than one Postgres database",
    backend: (ctx, sys, d) => {
      const own = contextDatabase(sys, d, ctx.name);
      return databasesOf(sys, d).length < 2 || !own || own.primary
        ? []
        : [{ what: `context '${ctx.name}' (in database '${own.name}')`, source: ctx.name }];
    },
  },
  "tenancy:several@system": {
    label: "several tenancies in one system",
    system: (sys) =>
      sys.tenancies.length < 2
        ? []
        : [
            {
              what: `system '${sys.name}' (${sys.tenancies.map((t) => `\`tenancy using ${t.registryName}\``).join(", ")})`,
              source: sys.name,
            },
          ],
  },
  "tenant:namedSource@deployable": {
    label: "a `tenant: header` or `tenant: path` source",
    backend: (ctx, _sys, d) =>
      d.tenant && d.tenant.kind !== "claim" && d.contextNames[0] === ctx.name
        ? [
            {
              what: `deployable '${d.name}' (\`tenant: ${d.tenant.kind} "${d.tenant.name}"\`)`,
              source: d.name,
            },
          ]
        : [],
  },
  "type:bytes@record": {
    label: "a `bytes(max: N)` field",
    backend: (ctx) =>
      ctx.payloads
        .filter((p) => p.fields.some((f) => bytesType(f.type) !== undefined))
        .map((p) => ({
          what: `${p.kind} '${ctx.name}.${p.name}'`,
          source: `${ctx.name}/${p.kind}/${p.name}`,
        })),
  },
  "type:exactDecimal@model": {
    label: "a `decimal(p, s)`",
    backend: (ctx) => membersHolding(ctx, isSizedDecimal),
    ui: (ui) => (holds(ui, isSizedDecimal) ? [{ what: `ui '${ui.name}'`, source: ui.name }] : []),
  },
  "type:long@wire": {
    label: "a `long`, a decimal string on the wire",
    backend: (ctx) => longUsesOf(ctx).map(longConstruct),
    // A ui's api client carries every record its host's contexts serve.
    ui: (ui, sys, d) => {
      const hosted = new Set(d.contextNames);
      return [
        ...longUsesOfUi(ui),
        ...sys.subdomains
          .flatMap((s) => s.contexts)
          .filter((c) => hosted.has(c.name))
          .flatMap(longUsesOf),
      ].map(longConstruct);
    },
    system: (sys) => longClaimsOf(sys.user).map(longConstruct),
  },
  "type:structuralRecord@body": {
    label: "a record answered where another record with the same fields is named",
    backend: (ctx) =>
      structuralCrossings(ctx).map((c) => ({
        what: `handler '${c.site}' (answering '${c.from}' for '${c.to}')`,
        source: `${ctx.name}/${c.site}`,
      })),
  },
  "ui:readModelNotice@ui": {
    label: "`on <Projection>.updated(k)`",
    // The notice is the backend's to send, so a live ui on a frozen backend
    // would never hear it.
    backend: (ctx, sys) => {
      const listened = new Set(
        sys.uis.flatMap((u) => (u.readModelListeners ?? []).map((n) => n.source)),
      );
      return ctx.projections
        .filter((p) => listened.has(p.name))
        .map((p) => ({ what: `'${ctx.name}.${p.name}'`, source: `${ctx.name}/${p.name}` }));
    },
    ui: (ui) =>
      (ui.readModelListeners ?? []).map((n) => ({
        what: `ui '${ui.name}' (\`on ${n.source}.updated\`)`,
        source: ui.name,
        origin: undefined,
      })),
  },
  "verb:stats@queue": {
    label: "a queue's `stats()`",
    backend: (ctx) => {
      const uses: ConstructUse[] = [];
      forEachContextExpr(ctx, ({ expr, source }) => {
        if (expr.kind !== "call" || expr.callKind !== "resource-op") return;
        if (expr.resourceOp?.resourceKind !== "queue" || expr.resourceOp.verb !== QUEUE_STATS_VERB)
          return;
        uses.push({ what: source, source, origin: expr.origin });
      });
      return uses;
    },
  },
};

const quoted = (names: readonly string[]): string => names.map((n) => `'${n}'`).join(", ");

/** The live ui frameworks, each with its live design packs, for the message. */
function liveUiTargets(): string {
  const packs = Object.entries(PACK_FAMILY_FACTS)
    .filter(([, f]) => !f.frozen)
    .map(([family]) => family);
  return uiFrameworkNames()
    .filter((fw) => frameworkFacts(fw)?.frozen === false)
    .map((fw) => (frameworkFacts(fw)?.designSlot === "pack" ? `${fw} (${packs.join(", ")})` : fw))
    .join(", ");
}

/** The live backends, for the message. */
function liveBackends(): string {
  return backendPlatformNames()
    .filter((p) => factsFor(p)?.frozen === false)
    .join(", ");
}

function refuse(
  diags: LoomDiagnostic[],
  row: PostFreezeRow,
  use: ConstructUse,
  d: DeployableIR,
  target: string,
  rendered: string,
): void {
  diags.push({
    severity: "error",
    code: "loom.target-frozen-unsupported",
    message: diagMessage("loom.target-frozen-unsupported", {
      what: use.what,
      construct: row.label,
      dName: d.name,
      target,
      rendered,
    }),
    source: use.source,
    origin: use.origin,
  });
}

/** Refuse, on every frozen target `sys` declares, the constructs that are facts
 *  of the whole system. */
export function validateFrozenSystem(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const backends = new Set(backendPlatformNames());
  for (const row of Object.values(POST_FREEZE_ROWS)) {
    const uses = row.system?.(sys) ?? [];
    if (uses.length === 0) continue;
    for (const d of sys.deployables) {
      const backend = backends.has(d.platform) && factsFor(d.platform)?.frozen === true;
      const ui = mountedUis(sys, d)
        .map(({ fw }) => frozenUiTarget(fw, d))
        .find((t) => t !== undefined);
      if (!backend && ui === undefined) continue;
      for (const use of uses)
        if (backend) refuse(diags, row, use, d, `platform ${d.platform}`, liveBackends());
        else refuse(diags, row, use, d, ui!, liveUiTargets());
    }
  }
}

/** A frozen backend hosting a change-audited aggregate records less than the
 *  capability promises; say so. */
function warnPublicOnlyAudit(
  diags: LoomDiagnostic[],
  d: DeployableIR,
  ctxByName: ReadonlyMap<string, BoundedContextIR>,
): void {
  for (const ctxName of d.contextNames) {
    for (const agg of ctxByName.get(ctxName)?.aggregates ?? []) {
      if (agg.builtin || !isChangeAudited(agg)) continue;
      diags.push({
        severity: "warning",
        code: "loom.observe-frozen-public-only",
        message: diagMessage("loom.observe-frozen-public-only", {
          aggregate: agg.name,
          deployable: d.name,
          platform: d.platform,
        }),
        source: `${ctxName}/${agg.name}`,
        origin: agg.origin,
      });
    }
  }
}

/** Refuse every use of a post-freeze construct on a frozen target.  `rows`
 *  defaults to the shipped list; a test passes its own. */
/** One warning per deployable that generates for a frozen target, naming each. */
export function warnExperimentalTargets(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const backends = new Set(backendPlatformNames());
  for (const d of sys.deployables) {
    const frozenBackend = backends.has(d.platform) && factsFor(d.platform)?.frozen === true;
    const targets = new Set([
      ...(frozenBackend ? [`platform ${d.platform}`] : []),
      ...mountedUis(sys, d).flatMap(({ fw }) => frozenUiTargets(fw, d)),
    ]);
    if (targets.size === 0) continue;
    diags.push({
      severity: "warning",
      code: "loom.target-experimental",
      message: diagMessage("loom.target-experimental", {
        dName: d.name,
        targets: [...targets].join(", "),
        backends: liveBackends(),
        uis: liveUiTargets(),
      }),
      source: `${sys.name}/${d.name}`,
    });
  }
}

export function validateFrozenTargets(
  sys: SystemIR,
  diags: LoomDiagnostic[],
  constructs: readonly string[] = POST_FREEZE_CONSTRUCTS,
  rows: Readonly<Record<string, PostFreezeRow>> = POST_FREEZE_ROWS,
): void {
  if (constructs.length === 0) return;
  const ctxByName = new Map<string, BoundedContextIR>();
  for (const sd of sys.subdomains) for (const c of sd.contexts) ctxByName.set(c.name, c);
  const backends = new Set(backendPlatformNames());
  // A frozen backend emits neither the routes `routes` wrote nor the
  // handlers `handlers` wrote, so neither is judged on it.
  // A check that reads the whole system sees the same lowered view as its
  // context does (which audit tables exist, and in which schemas).
  const frozenSys: SystemIR = {
    ...sys,
    apis: sys.apis.map(withScaffoldedApiDerived),
    subdomains: sys.subdomains.map((s) => ({
      ...s,
      contexts: s.contexts.map(withChangeAuditAsAudited),
    })),
  };
  for (const d of sys.deployables) {
    // A frontend inherits its target backend's `moduleNames` but renders no
    // handler body: its backend half is judged on the host that serves it.
    const backendFrozen = backends.has(d.platform) && factsFor(d.platform)?.frozen === true;
    const uis = mountedUis(sys, d);
    if (backendFrozen) warnPublicOnlyAudit(diags, d, ctxByName);
    for (const construct of constructs) {
      const row = rows[construct];
      if (!row) continue;
      if (row.backend && backendFrozen) {
        for (const ctxName of d.contextNames) {
          const ctx = ctxByName.get(ctxName);
          if (!ctx) continue;
          for (const use of row.backend(
            withChangeAuditAsAudited(withoutScaffoldedHandlers(ctx, sys.apis)),
            frozenSys,
            d,
          )) {
            refuse(diags, row, use, d, `platform ${d.platform}`, liveBackends());
          }
        }
      }
      if (row.ui) {
        for (const { ui, fw } of uis) {
          const target = frozenUiTarget(fw, d);
          if (target === undefined) continue;
          for (const use of row.ui(ui, sys, d)) refuse(diags, row, use, d, target, liveUiTargets());
        }
      }
    }
  }
}
