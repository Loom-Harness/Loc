// The Hono statement target: how each statement of a workflow or handler body renders.

import {
  nodeRulePointer,
  workflowPreconditionThrowArgs,
} from "../../../../generator/_i18n/domain-floor.js";
import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../../generator/_symbols/plan.js";
import {
  type LiveWorkflowStmtTarget,
  type PresenceSide,
  presenceSides,
} from "../../../../generator/_workflow/stmt-target.js";
import { historyReaderRef } from "../../../../generator/typescript/emit/history-query.js";
import { RECORD_OVERRIDE } from "../../../../generator/typescript/emit/history-store.js";
import { readOnlyRow } from "../../../../generator/typescript/gates-builder.js";
import {
  authModule,
  historyStoreModule,
  NODE_MODULES,
} from "../../../../generator/typescript/layout.js";
import { renderTsExpr } from "../../../../generator/typescript/render-expr.js";
import { T } from "../../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow, tsRuleParams } from "../../../../generator/typescript/wire-policy-ts.js";
import { type BranchAnswer, branchAnswer } from "../../../../ir/plan/branch-answer.js";
import { crossTenantWrites } from "../../../../ir/plan/cross-tenant-writes.js";
import type { BodyGatePlan, HoistedGate } from "../../../../ir/plan/gate-ladder.js";
import { importedStampFields } from "../../../../ir/plan/imported-stamps.js";
import { type ByIdLoadScopes, bodyPorts, lookupOp } from "../../../../ir/plan/index.js";
import { recordsOverrides } from "../../../../ir/plan/override-record.js";
import { queryMethodName } from "../../../../ir/plan/query-method.js";
import {
  mergePatchArgs,
  patchGateNeverRuns,
  patchGatePresenceArg,
} from "../../../../ir/plan/request-slot.js";
import { gateForAnyPrincipal } from "../../../../ir/plan/row-scope.js";
import { pagedReturn } from "../../../../ir/stdlib/generics.js";
import { isScalarVariant, variantTag } from "../../../../ir/stdlib/unions.js";
import {
  type BoundedContextIR,
  type ExprIR,
  isQueryTimeProjection,
  type TypeIR,
  type WorkflowStmtIR,
} from "../../../../ir/types/loom-ir.js";
import type { RequiresStmtIR } from "../../../../ir/util/op-gates.js";
import { TENANT_OWNED_TENANT_ID_FIELD as TENANT_ROW_FIELD } from "../../../../ir/util/tenant-stance.js";
import { walkExprDeep, walkWorkflowStmtsDeep } from "../../../../ir/util/walk.js";
import { notFoundStmtDetail } from "../../../../ir/util/wire-policy.js";
import type { WriteScopeContext } from "../../../../ir/util/write-scope-guards.js";
import { type RepoOp, repoOpVerb, repoVerbMethod } from "../../../../util/repository-contract.js";
import { blankTsLiterals } from "../../../../util/ts-scan.js";
import type { BodyActs } from "../body-acts.js";
import { messageKeyBase } from "../effect-key-builder.js";
import { instanceInBody } from "../instance-answer.js";
import { projectionRowReaderName, projectionRowsReaderName } from "../projection-builder.js";
import { queryProjectionReaderName } from "../projection-query-routes-builder.js";
import { honoSendLeaf, type SendRendering, structuralResultTs } from "../workflow-send-builder.js";
import { taggedRecord } from "./exits.js";
import { instanceReaderName, instancesReaderName } from "./instances.js";
import {
  NO_CROSS_ORG,
  type RepoHandle,
  readScopeOf,
  renderExprWithParams,
  stemHandle,
} from "./shared.js";

/** The repository method a body's `repo-let` calls.  A whole-collection read
 *  lowers to `findAll`, which the document, embedded and event-sourced
 *  repositories declare; a relational repository declares only its `all` find,
 *  so an unpaged one is called by that name. */
function listReadMethod(
  ctx: BoundedContextIR,
  st: {
    readonly op: RepoOp;
    readonly method: string;
    readonly repoName: string;
    readonly aggName: string;
  },
): string {
  // A `select-many` binding is the bare `all()` read; every other read names
  // its own method.
  if (st.op !== "select-many") return st.method;
  const agg = ctx.aggregates.find((a) => a.name === st.aggName);
  if (!agg || agg.persistedAs === "eventLog" || (agg.savingShape ?? "relational") !== "relational")
    return st.method;
  const all = ctx.repositories
    .find((r) => r.name === st.repoName)
    ?.finds.find((f) => f.name === "all");
  return all && !pagedReturn(all.returnType) ? all.name : st.method;
}

/** The body-level variable a branch-local the answer reads is carried in. */
const carriedVar = (name: string): string => `__from_${name}`;

/** The declarations of the carried locals (`head`, ahead of the body) and
 *  their bindings under their own names (`tail`, ahead of the answer). */
export function carriedLetLines(
  answer: BranchAnswer,
  ctx: BoundedContextIR,
  indent: string,
): { head: string[]; tail: string[] } {
  // A record has no declared TypeScript type, so it is spelled by its fields; one
  // name two branches type differently has no type in common.
  const tsType = (t: TypeIR | undefined): string => {
    if (!t) return "any";
    // A branch may carry a loaded row or a created one.
    const agg = t.kind === "entity" && ctx.aggregates.find((a) => a.name === t.name);
    return agg ? readOnlyRow(agg, ctx) : structuralResultTs(t, ctx.payloads);
  };
  return {
    head: answer.carried.map(
      ({ name, type }) => `${indent}let ${carriedVar(name)}!: ${tsType(type)};`,
    ),
    tail: answer.carried.map(
      ({ name }) => `${indent}const ${DOMAIN_NAMES.ts.binding(name)} = ${carriedVar(name)};`,
    ),
  };
}

/** Whether a gate compares a claim to a literal or an enum value, and tests
 *  nothing for null. */
function narrowsAClaim(gate: ExprIR): boolean {
  let compares = false;
  let testsNull = false;
  const isNull = (e: ExprIR) => e.kind === "literal" && e.lit === "null";
  const isValue = (e: ExprIR) =>
    e.kind === "literal" || (e.kind === "ref" && e.refKind === "enum-value");
  walkExprDeep(gate, (e) => {
    if (e.kind !== "binary" || (e.op !== "==" && e.op !== "!=")) return;
    if (isNull(e.left) || isNull(e.right)) testsNull = true;
    else if (isValue(e.left) || isValue(e.right)) compares = true;
  });
  return compares && !testsNull;
}

export function honoWorkflowStmtTarget(
  ctx: BoundedContextIR,
  /** Where each call gate of the body runs (`bodyGatePlan`): at the call, or
   *  next to the by-id load of the row the call changes.  Its door — a
   *  handler is the `request` door, a workflow or reactor body `in-process` —
   *  decides the gates each call owes (`callGates`). */
  gates: BodyGatePlan,
  paramExprs: Map<string, string>,
  /** The row scope each by-id load of the body reads through (`byIdLoadScope`). */
  loadScope: ByIdLoadScopes,
  /** The handle the body's repositories are built over, which a call gate's
   *  in-app `exists` read takes too: in a body holding a transaction, a read
   *  through the pool would wait on the transaction's own connection. */
  handle: string,
  thisName = "this",
  /** The body's write-scope requirement — present on a command body (a
   *  workflow's command route, a command handler) in a context with a
   *  narrowed write scope; a reactor passes none. */
  writeScope?: WriteScopeContext,
  /** Present on a body that sends or steps: how its steps are rendered. */
  sends?: SendRendering,
  /** False in a deployable that resolves no caller (`requiresSignIn`): the
   *  principal module is not emitted there, so a query-time projection reader
   *  is handed no principal. */
  principal = true,
  /** The body's emits that raise their event across tenants (`crossOrgEmits`). */
  crossOrg: ReadonlySet<WorkflowStmtIR> = NO_CROSS_ORG,
  /** The variable each repository is held in (`repoHandles`). */
  handleOf: RepoHandle = stemHandle,
  /** The local the entry point's `T or E` answer is assigned to, which a
   *  `fail` ahead of the body's own answer assigns before it rolls back. */
  resultVar = "workflowResult",
  /** The locals the body's answer reads out of the branches of its last
   *  statement (`branchAnswer`). */
  answer: BranchAnswer = branchAnswer([], undefined),
  /** The context declaring the body: `ctx` itself, unless the body sits in a
   *  file pooling several. */
  home: BoundedContextIR = ctx,
  /** How a handler's body acts on its rows.  A workflow's body has none: it sends a
   *  command to change one (`loom.workflow-changes-aggregate`). */
  acts?: BodyActs,
): LiveWorkflowStmtTarget & {
  /** The gates the plan runs before the loads of `statements`, for a body that runs
   *  them ahead of its transaction instead (`countedEntryLines`). */
  readonly gatesAhead: (statements: readonly WorkflowStmtIR[], indent: string) => string[];
} {
  const carry = (body: readonly WorkflowStmtIR[] | undefined, pad: string): string[] =>
    (body ? (answer.byBranch.get(body) ?? []) : []).map(
      ({ name }) => `${pad}${carriedVar(name)} = ${DOMAIN_NAMES.ts.binding(name)};`,
    );
  // Read-repo wiring (domain-services.md rev. 4): a `reading`-tier
  // domain-service call is supplied its repository handle(s) ahead of the user
  // args.  The handle var is the repository stem — the SAME var the workflow
  // constructs for that repo (`collectReposForWorkflow` includes service ports),
  // so a service reading `Accounts` is passed the workflow's `accounts` repo.
  // PURE services resolve to `[]` → byte-identical.
  const readScope = readScopeOf(ctx, handleOf);
  // A handler reads in its transaction, through the handle its `work` gives (the
  // reader of a query-time projection still names the ORM's own type).  A workflow's
  // body reads through the pool.
  const readsOn = acts ? handle : "db";
  const queryReads = acts
    ? [`${handle} as never`, handle === "tx" ? "__deferred" : "events"]
    : ["db", "events"];
  /** What a `with` block of a handler opens for its own caller, of what it uses. */
  const blockHead = (lines: readonly string[], pad: string): string[] => [
    ...(/\bcurrentUser\b/.test(blankTsLiterals(lines.join("\n")))
      ? [`${pad}const currentUser = ${acts!.work}.caller.user;`]
      : []),
    ...acts!.reopen(lines, pad),
  ];
  const readsWork = acts?.work ?? `${T.ambientWork}(${queryReads.join(", ")})`;
  const renderArg = (e: ExprIR): string => renderExprWithParams(e, paramExprs, thisName, readScope);
  // How many gates the body runs: past the throw of one that compares a claim to
  // a literal, TypeScript narrows the claim, and a later gate comparing it to
  // another literal does not compile (TS2367).
  let gateCount = 0;
  for (const top of gates.statements) {
    walkWorkflowStmtsDeep(top, (s) => {
      if (s.kind === "requires") gateCount++;
      gateCount +=
        gates.beforeRead(s).length +
        gates.atCall(s).length +
        gates.beforeLoad(s).length +
        gates.afterLoad(s).length;
    });
  }
  // A refusal's predicate, widened to `boolean` where it would narrow a claim
  // another gate may read.  A null test stays: the body may rely on it.
  const gatePredicate = (expr: ExprIR, rendered: string, widen = false): string =>
    expr.kind !== "literal" && (widen || (gateCount > 1 && narrowsAClaim(expr)))
      ? `(${rendered}) as boolean`
      : rendered;
  // A gate refuses with 403: `this` is the aggregate the call changes, and a
  // parameter is the argument the call passes for it.  On a merge patch, a
  // mask write gate runs only when the request carries the masked key:
  // `present` is the raw request field that decides it (not the merged
  // argument, which is never absent).
  const gateLine = (
    g: { expr: ExprIR; source: string },
    indent: string,
    receiver: string,
    paramExpr?: (name: string) => string | undefined,
    present?: string,
    /** A gate that opens the body (a row's read gate) is widened to `boolean`:
     *  a claim compared to literals would otherwise narrow, past the throw, the
     *  claim a later gate compares to other literals (TS2367). */
    widen = false,
  ): string => {
    // A reactor reaches this gate as the system principal.
    const expr = gateForAnyPrincipal(g.expr);
    const rendered = renderTsExpr(expr, {
      thisName: receiver,
      ...(paramExpr ? { paramExpr } : {}),
      ...(acts ? { existsWork: acts.work } : { existsHandle: handle }),
    });
    const pred = gatePredicate(expr, rendered, widen);
    const cond = present === undefined ? `!(${pred})` : `${present} !== undefined && !(${pred})`;
    return `${indent}if (${cond}) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${g.source}`)});`;
  };
  // A row the body read across tenants is written inside a tenant block only
  // when it is of that block's tenant: the write is refused, and the
  // reaction's transaction rolls back (`plan/cross-tenant-writes.ts`).
  const tenantWrites = crossTenantWrites(gates.statements, ctx).guarded;
  const tenantGuardLines = (st: WorkflowStmtIR, indent: string): string[] => {
    const guard = tenantWrites.get(st);
    if (!guard) return [];
    const org = renderArg(guard.org);
    // A block that names the row's own tenant holds by construction.
    return guard.rows.flatMap((row) => {
      const local = DOMAIN_NAMES.ts.binding(row);
      if (org === `${local}.${TENANT_ROW_FIELD}`) return [];
      return [
        `${indent}if (String(${local}.${TENANT_ROW_FIELD}) !== String(${org})) throw new ${T.ForbiddenError}(${JSON.stringify(
          `Forbidden: '${row}' belongs to another tenant than the block that writes it`,
        )});`,
      ];
    });
  };
  // The raw request field whose presence decides whether `call` runs `g`
  // (`patchGatePresenceArg`), if any.
  const presentKey = (call: WorkflowStmtIR, g: RequiresStmtIR): string | undefined => {
    if (call.kind !== "op-call") return undefined;
    const i = patchGatePresenceArg(ctx, call, g);
    const arg = i === undefined ? undefined : call.args[i];
    return arg === undefined ? undefined : renderArg(arg);
  };
  const act = (st: WorkflowStmtIR): BodyActs => {
    if (!acts) throw new Error(`internal: a '${st.kind}' in a body that changes no row`);
    return acts;
  };
  // A merge patch (RS-47) judges a gate on the stored value of a field the request
  // leaves out (`undefined`).
  const mergedArgs = (st: Extract<WorkflowStmtIR, { kind: "op-call" }>): string[] => {
    const patch = mergePatchArgs(ctx, st);
    return st.args.map((a, i) => {
      const rendered = renderArg(a);
      const field = patch?.[i]?.unsent ? undefined : patch?.[i]?.field;
      return field === undefined
        ? rendered
        : `(${rendered} === undefined ? ${DOMAIN_NAMES.ts.binding(st.target)}.${DOMAIN_NAMES.ts.field(field)} : ${rendered})`;
    });
  };
  const runs = (h: HoistedGate): boolean =>
    !(h.call.kind === "op-call" && patchGateNeverRuns(ctx, h.call, h.gate));
  // A gate the plan runs next to a by-id load, bound as its call binds it.
  const hoistedGateLine = (h: HoistedGate, indent: string): string => {
    const call = h.call;
    if (call.kind === "repo-delete") return gateLine(h.gate, indent, renderArg(call.entity));
    const op = lookupOp(ctx, call.aggName, call.op);
    const args = mergedArgs(call);
    return gateLine(
      h.gate,
      indent,
      call.target,
      (name) => {
        const i = op ? op.params.findIndex((q) => q.name === name) : -1;
        return i >= 0 ? args[i] : undefined;
      },
      presentKey(call, h.gate),
    );
  };
  const gatesAtLoad = (
    hoisted: readonly HoistedGate[],
    after: boolean,
    indent: string,
  ): string[] =>
    hoisted.length === 0
      ? []
      : act(hoisted[0]!.call).gatesAtLoad(
          hoisted.filter(runs),
          after,
          renderArg,
          (h) => hoistedGateLine(h, indent),
          indent,
        );
  const preconditionLines = (
    st: Extract<WorkflowStmtIR, { kind: "precondition" }>,
    indent: string,
  ): string[] => {
    // A named precondition also hands up the values it read (the wire `params`).
    const params = st.message ? tsRuleParams(st, renderArg) : undefined;
    return [
      `${indent}if (!(${renderArg(st.expr)})) throw new ${T.DomainError}(${workflowPreconditionThrowArgs(st, JSON.stringify("precondition"), nodeRulePointer)}${params ? `, ${params}` : ""});`,
    ];
  };
  const requiresLines = (st: RequiresStmtIR, indent: string): string[] => [
    `${indent}if (!(${gatePredicate(st.expr, renderArg(gateForAnyPrincipal(st.expr)))})) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${st.source}`)});`,
  ];
  // What stands between a load and the act on its row, which the act runs.
  const betweenLines = (st: WorkflowStmtIR, indent: string): string[] =>
    st.kind === "precondition"
      ? preconditionLines(st, indent)
      : st.kind === "requires"
        ? requiresLines(st, indent)
        : [];
  return {
    gatesAhead: (statements, indent) =>
      statements.flatMap((st) => gatesAtLoad(gates.beforeLoad(st), false, indent)),
    indentUnit: "  ",
    ...(sends ? honoSendLeaf(sends, renderArg) : {}),
    // A workflow body changes no row; a handler's saves are its announcer's.
    saveBefore: () => [],
    precondition: (st, indent) => (acts?.runsInAct(st) ? [] : preconditionLines(st, indent)),
    requires: (st, indent) => (acts?.runsInAct(st) ? [] : requiresLines(st, indent)),
    emit: (st, indent) => {
      const fieldList = [
        `type: "${st.eventName}"`,
        ...st.fields.map((f) => `${f.name}: ${renderArg(f.value)}`),
      ].join(", ");
      if (!crossOrg.has(st)) return [`${indent}workflowEvents.push({ ${fieldList} });`];
      // Raised inside a `with` block: the event is raised in the block's tenant,
      // on behalf of the tenant the block was entered from, so the two must be
      // partners (403 otherwise), and it keeps the block's origin for the
      // delivery and dispatch that run after the block has closed.
      const mw = (name: string) => ref(tsNamed(authModule("middleware"), name));
      return [
        `${indent}if (!(await ${mw("crossOrgAllowed")}(${handle}, ${JSON.stringify(st.eventName)}))) throw new ${T.ForbiddenError}(${JSON.stringify(`Forbidden: ${st.eventName} crosses to a tenant that is not a partner of the sending tenant`)});`,
        `${indent}workflowEvents.push(${mw("raiseInFrame")}<Events.DomainEvent>({ ${fieldList} }));`,
      ];
    },
    factoryLet: (st, indent) => {
      const rendered = new Map(st.fields.map((f) => [f.name, renderArg(f.value)] as const));
      // `ignoring X`: the values X would have stamped ride beside the create
      // input, under `_imported`.
      const createAgg = ctx.aggregates.find((a) => a.name === st.aggName);
      const imported = new Set(createAgg ? importedStampFields(createAgg, st) : []);
      const pair = (f: { name: string }) => `${f.name}: ${rendered.get(f.name)}`;
      const supplied = st.fields.filter((f) => imported.has(f.name)).map(pair);
      const fields = [
        ...st.fields.filter((f) => !imported.has(f.name)).map(pair),
        ...(supplied.length > 0 ? [`_imported: { ${supplied.join(", ")} }`] : []),
      ].join(", ");
      return act(st).create(st, `{ ${fields} }`, indent);
    },
    repoLet: (st, indent) => {
      // A criterion read (`let c = Repo.find(<Criterion>)`) runs the shared
      // retrieval for one row and binds it or `null`, exactly as the `if let`
      // over the same source does.
      if (st.op === "select-one" && st.retrievalName) {
        return [
          `${indent}const ${DOMAIN_NAMES.ts.binding(st.name)} = ${firstRowOf(ctx, handleOf(st.repoName), st.retrievalName, st.args.map(renderArg))};`,
        ];
      }
      const args = st.args.map(renderArg).join(", ");
      const name = DOMAIN_NAMES.ts.binding(st.name);
      const repo = handleOf(st.repoName);
      // A read-scope by-id load is the optional read plus its own not-found,
      // as the derived by-id route reads; the write-scope one is `getById`.
      const load =
        st.op === "load" && loadScope(st.name) === "read"
          ? [
              `${indent}const ${name} = await ${repo}.${repoVerbMethod(repoOpVerb("load-optional", "id"))}(${args});`,
              `${indent}if (!${name}) ${tsNotFoundThrow(st.aggName, args)}`,
            ]
          : [`${indent}const ${name} = await ${repo}.${listReadMethod(ctx, st)}(${args});`];
      // A by-id load runs its read gates and the row-independent gates of the
      // calls on its row before it, and their row-reading gates right after it
      // (`gates`), as the derived route's ladder does.
      return [
        ...gates.beforeRead(st).map((g) => gateLine(g, indent, "this", undefined, undefined, true)),
        ...gatesAtLoad(gates.beforeLoad(st), false, indent),
        ...load,
        ...gatesAtLoad(gates.afterLoad(st), true, indent),
      ];
    },
    opCall: (st, indent) => {
      return [
        ...tenantGuardLines(st, indent),
        ...act(st).call(st, st.args.map(renderArg), betweenLines, indent),
      ];
    },
    repoDelete: (st, indent) => [
      ...tenantGuardLines(st, indent),
      ...act(st).remove(st, renderArg(st.entity), betweenLines, indent),
    ],
    exprLet: (st, indent) => [
      ...tenantGuardLines(st, indent),
      `${indent}const ${DOMAIN_NAMES.ts.binding(st.name)} = ${renderArg(st.expr)};`,
    ],
    // `field := value` — own-state mutation: write `value` onto the loaded
    // correlation-state row (`thisName` = `state` on the persisted-state path),
    // which `save<Wf>(db, state)` flushes at handler exit.
    assign: (st, indent) => [
      `${indent}${thisName}.${st.target.segments[0]} = ${renderArg(st.value)};`,
    ],
    repoRun: (st, indent) => {
      // `Repo.run(<Retrieval>(args), page?)` → the generated
      // repository method, `(args, page?)` (retrieval.md).
      const args = st.retrievalArgs.map(renderArg);
      if (st.page) {
        const parts: string[] = [];
        if (st.page.offset) parts.push(`offset: ${renderArg(st.page.offset)}`);
        if (st.page.limit) parts.push(`limit: ${renderArg(st.page.limit)}`);
        args.push(`{ ${parts.join(", ")} }`);
      }
      return [
        `${indent}const ${DOMAIN_NAMES.ts.binding(st.name)} = await ${handleOf(st.repoName)}.${queryMethodName(ctx, st.retrievalName)}(${args.join(", ")});`,
      ];
    },
    forEach: (st, indent, bodyLines) => {
      // `for o in xs { … }` → a JS `for…of`; the spine renders the body at
      // +2 indent (`indentUnit`).
      return [
        `${indent}for (const ${DOMAIN_NAMES.ts.binding(st.var)} of ${renderArg(st.iterable)}) {`,
        ...bodyLines,
        `${indent}}`,
      ];
    },
    ifLet: (st, indent, thenLines, elseLines) => {
      // `if let o = Repo.find(<Criterion>) { … } else { … }` → run the shared
      // `findAllBy<Criterion>` retrieval with `limit: 1`, take the first row (or
      // `null`), and branch.  The `!== null` narrows `o` to non-null in the
      // then-branch.  A
      // declared optional find (`findMethod`) already answers `Agg | null`, so
      // it is awaited directly.
      // `findById` answers `Agg | null` under that name; a `bound` source
      // narrows an optional binding already in scope.
      const inner = `${indent}  `;
      const args = st.retrievalArgs.map(renderArg);
      const repoVar = handleOf(st.repoName);
      const lookup =
        st.op === "bound"
          ? args.join(", ")
          : st.findMethod
            ? `await ${repoVar}.${st.findMethod}(${args.join(", ")})`
            : st.op === "load-optional"
              ? `await ${repoVar}.findById(${args.join(", ")})`
              : firstRowOf(ctx, handleOf(st.repoName), st.retrievalName, args);
      const thenCarry = carry(st.thenBody, inner);
      const elseCarry = carry(st.elseBody, inner);
      // A by-id source runs its read gates before the read (`gates`).
      const readGateLines = gates
        .beforeRead(st)
        .map((g) => gateLine(g, indent, "this", undefined, undefined, true));
      // A guard — nothing on a hit, the 404 on a miss — reads as one negated
      // branch; the binding stays narrowed to non-null after it.
      if (thenLines.length === 0 && thenCarry.length === 0 && elseLines.length > 0) {
        return [
          ...readGateLines,
          `${indent}const ${DOMAIN_NAMES.ts.binding(st.var)} = ${lookup};`,
          `${indent}if (${DOMAIN_NAMES.ts.binding(st.var)} === null) {`,
          ...elseLines,
          ...elseCarry,
          `${indent}}`,
        ];
      }
      const out = [
        ...readGateLines,
        `${indent}const ${DOMAIN_NAMES.ts.binding(st.var)} = ${lookup};`,
        `${indent}if (${DOMAIN_NAMES.ts.binding(st.var)} !== null) {`,
        ...thenLines,
        ...thenCarry,
      ];
      if (elseLines.length > 0 || elseCarry.length > 0) {
        out.push(`${indent}} else {`, ...elseLines, ...elseCarry, `${indent}}`);
      } else {
        out.push(`${indent}}`);
      }
      return out;
    },
    withTenant: (st, indent, bodyLines) => {
      // `with currentTenant = x { … }` → the body runs in a frame whose
      // operating tenant is `x`.  The frame's principal is handed to the body as `currentUser`, so every filter,
      // stamp, gate and mask below reads `x`.
      const site = st.origin?.kind === "source" ? `${ctx.name}:${st.origin.span.start}` : ctx.name;
      if (acts) {
        const { work } = acts;
        return [
          `${indent}await ${T.inTenant}(${work}, ${renderArg(st.org)}, { site: ${JSON.stringify(site)} }, async (${work}) => {`,
          ...blockHead(bodyLines, `${indent}  `),
          ...(recordsOverrides(home)
            ? [`${indent}  ${ref(tsNamed(historyStoreModule(home.name), RECORD_OVERRIDE))}();`]
            : []),
          ...bodyLines,
          `${indent}});`,
        ];
      }
      return [
        `${indent}await ${ref(tsNamed(authModule("middleware"), "runInOrg"))}(${renderArg(st.org)}, { site: ${JSON.stringify(site)} }, async (currentUser) => {`,
        `${indent}  void currentUser;`,
        ...(recordsOverrides(home)
          ? [`${indent}  ${ref(tsNamed(historyStoreModule(home.name), RECORD_OVERRIDE))}();`]
          : []),
        ...bodyLines,
        // The entry's own reads run in the body's transaction.
        `${indent}}, ${handle});`,
      ];
    },
    withUser: (st, indent, bodyLines) => {
      // `with currentUser = Janitor | cause { … }` → the body runs in a frame
      // whose principal is the service principal or the event's cause; the frame's principal is handed to the body as
      // `currentUser`.
      const site = st.origin?.kind === "source" ? `${ctx.name}:${st.origin.span.start}` : ctx.name;
      const principal =
        st.principal.kind === "service"
          ? `{ service: ${JSON.stringify(st.principal.name)} }`
          : JSON.stringify("cause");
      if (acts) {
        const { work } = acts;
        return [
          `${indent}await ${T.asPrincipal}(${work}, ${principal}, { site: ${JSON.stringify(site)} }, async (${work}) => {`,
          ...blockHead(bodyLines, `${indent}  `),
          ...bodyLines,
          `${indent}});`,
        ];
      }
      return [
        `${indent}await ${ref(tsNamed(authModule("middleware"), "runAsPrincipal"))}(${principal}, { site: ${JSON.stringify(site)} }, async (currentUser) => {`,
        `${indent}  void currentUser;`,
        ...bodyLines,
        // The cause's lookups read through the body's own transaction.
        `${indent}}${st.principal.kind === "cause" ? `, ${handle}` : ""});`,
      ];
    },
    if: (st, indent, thenLines, elseLines) => {
      // `if c { … } else { … }` → a JS `if`.
      const out = [`${indent}if (${renderArg(st.cond)}) {`, ...thenLines];
      if (elseLines.length > 0) {
        out.push(`${indent}} else {`, ...elseLines);
      }
      out.push(`${indent}}`);
      return out;
    },
    variantMatch: (st, indent, armLines, elseLines) => {
      // A `T?` subject: `if (x != null) { const b = x; … } else { … }` — the
      // loose test treats an absent (`undefined`) input like `null`.  A tagged
      // union: `switch (x.type) { case "<Tag>": { const b = x; … break; } … }`,
      // the `type` discriminator narrowing the subject in each case (a scalar
      // variant binds its carrier's `value`).
      const subject = renderArg(st.subject);
      if (st.subjectShape === "absence") {
        const inner = `${indent}  `;
        const { present, absent } = presenceSides(st, armLines, elseLines);
        const lines = (side: PresenceSide | undefined) =>
          side
            ? [
                ...(side.binding
                  ? [`${inner}const ${DOMAIN_NAMES.ts.binding(side.binding)} = ${subject};`]
                  : []),
                ...side.lines,
                ...carry(side.body, inner),
              ]
            : [];
        const out = [`${indent}if (${subject} != null) {`, ...lines(present)];
        if (absent) out.push(`${indent}} else {`, ...lines(absent));
        out.push(`${indent}}`);
        return out;
      }
      const shift = (ls: readonly string[]) => ls.map((l) => (l.length > 0 ? `  ${l}` : l));
      const inner = `${indent}    `;
      const out = [`${indent}switch (${subject}.type) {`];
      st.arms.forEach((arm, i) => {
        const scalar = isScalarVariant(arm.varType);
        out.push(
          `${indent}  case ${JSON.stringify(variantTag(arm.varType))}: {`,
          ...(arm.binding
            ? [`${inner}const ${arm.binding} = ${scalar ? `${subject}.value` : subject};`]
            : []),
          ...shift(armLines[i]!),
          ...carry(arm.body, inner),
          `${inner}break;`,
          `${indent}  }`,
        );
      });
      if (st.elseBody) {
        out.push(
          `${indent}  default: {`,
          ...shift(elseLines),
          ...carry(st.elseBody, inner),
          `${inner}break;`,
          `${indent}  }`,
        );
      }
      out.push(`${indent}}`);
      return out;
    },
    // Bare resource-op statement (`files.put(k, v)`).  `renderArg` renders
    // the call as `(await files$put(...))`; emit it as a statement.
    resourceCall: (st, indent) => [`${indent}${renderArg(st.call)};`],
    // Bare `Policy.check(order)` domain-service call, run for its guards.
    // `renderArg` produces the backend call (read-repo-aware; `(await …)` for a
    // reading service).
    domainServiceCall: (st, indent) => [`${indent}${renderArg(st.call)};`],
    // The row's trail through the aggregate's history reader, the function the
    // derived history route calls (`emit/history-query.ts`).  The read gate is a leading `requires` (`applyHandlerReadGates`
    // counts a history read as a read of the row); an absent or out-of-scope
    // row answers the getById 404.  A history read stands only in a
    // `queryHandler` body (`loom.history-read-placement`), which runs inside
    // the route closure over `__c` on the request `db`.
    historyLet: (st, indent) => {
      const agg = ctx.aggregates.find((a) => a.name === st.aggName);
      if (!agg) throw new Error(`history read over unknown aggregate '${st.aggName}'`);
      const name = DOMAIN_NAMES.ts.binding(st.name);
      return [
        `${indent}const ${name} = await ${historyReaderRef(agg)}(${readsWork}, ${renderArg(st.id)});`,
        `${indent}if (!${name}) ${tsNotFoundThrow(agg.name, renderArg(st.id))}`,
      ];
    },
    // A workflow's instance rows through the module-scope instance readers in
    // `http/workflows.ts` — the bodies the instance routes call.  The read gate
    // is a leading `requires` (`applyHandlerInstanceReadGates`).
    instanceLet: (st, indent) => {
      const name = DOMAIN_NAMES.ts.binding(st.name);
      const wf = ctx.workflows.find((w) => w.name === st.workflowName);
      if (!wf) throw new Error(`instance read over unknown workflow '${st.workflowName}'`);
      const read = (reader: string): string => ref(tsNamed(NODE_MODULES.workflows, reader));
      if (st.read.op === "all") {
        const rows = `await ${read(instancesReaderName(wf))}(${readsOn})`;
        const held = instanceInBody("r", wf, ctx);
        return [
          `${indent}const ${name} = ${held === "r" ? rows : `(${rows}).map((r) => (${held}))`};`,
        ];
      }
      const key = renderArg(st.read.key);
      const row = `__${name}Row`;
      const held = instanceInBody(row, wf, ctx);
      const local = held === row ? name : row;
      return [
        `${indent}const ${local} = await ${read(instanceReaderName(wf))}(${readsOn}, ${key});`,
        `${indent}if (!${local}) ${tsNotFoundThrow(DOMAIN_NAMES.ts.type(wf.name), key)}`,
        ...(held === row ? [] : [`${indent}const ${name} = ${held};`]),
      ];
    },
    // A folded projection's rows through the readers its read routes call
    // (`http/projections.ts`).  The read gate is a leading `requires`.
    projectionLet: (st, indent) => {
      const name = DOMAIN_NAMES.ts.binding(st.name);
      const p = { name: st.projectionName };
      // A query-time projection is read through the reader its derived route
      // calls (`host/query-projections.ts`): its declared parameters as one
      // record, then the caller.  The rows come back as the wire value.
      const queryTime = (ctx.projections ?? []).find(
        (x) => x.name === st.projectionName && isQueryTimeProjection(x),
      );
      if (queryTime) {
        const reader = ref(
          tsNamed(NODE_MODULES.queryProjections, queryProjectionReaderName(queryTime)),
        );
        const entries = (st.args ?? []).map(
          (a, i) => `${queryTime.params[i]!.name}: ${renderArg(a)}`,
        );
        const args = entries.length > 0 ? [`{ ${entries.join(", ")} }`] : [];
        return [
          `${indent}const ${name} = await ${reader}(${[...queryReads, ...args, principal ? "currentUser" : "undefined"].join(", ")});`,
        ];
      }
      if (st.read.op === "all") {
        const reader = ref(tsNamed(NODE_MODULES.projections, projectionRowsReaderName(p)));
        return [`${indent}const ${name} = await ${reader}(${readsOn});`];
      }
      const reader = ref(tsNamed(NODE_MODULES.projections, projectionRowReaderName(p)));
      const key = renderArg(st.read.key);
      return [
        `${indent}const ${name} = await ${reader}(${readsOn}, ${key});`,
        `${indent}if (!${name}) ${tsNotFoundThrow(DOMAIN_NAMES.ts.type(st.projectionName), key)}`,
      ];
    },
    // The by-id read's own absence error, so the router's
    // `AggregateNotFoundError` arm answers the identical ProblemDetails.
    notFound: (st, indent) => [
      `${indent}throw new ${T.AggregateNotFoundError}(${JSON.stringify(notFoundStmtDetail(st))});`,
    ],
    // The entry point declares `resultVar` and catches `__rollback` around its
    // transaction, exactly as for an error its last statement answers.
    fail: (st, indent) => [
      `${indent}${resultVar} = ${taggedRecord(st.variantTag, renderArg(st.value))};`,
      `${indent}throw __rollback;`,
    ],
    // A held row is re-loaded through `getById` — the write-scope load every
    // op route uses — before the statement mutates or deletes it; a row
    // outside the caller's write scope throws the same not-found (→ 404).
    ...(writeScope
      ? {
          writeScope: {
            cx: writeScope,
            guard: (g, indent) => [
              `${indent}await ${handleOf(g.repoName)}.getById(${DOMAIN_NAMES.ts.binding(g.name)}.id);`,
            ],
          },
        }
      : {}),
  };
}

/** The first row of a criterion retrieval run, or `null` — the single-result
 *  read behind `Repo.find(<Criterion>)` in a `let` and an `if let`. */
function firstRowOf(
  ctx: BoundedContextIR,
  repo: string,
  retrievalName: string,
  args: readonly string[],
): string {
  return `(await ${repo}.${queryMethodName(ctx, retrievalName)}(${[...args, "{ limit: 1 }"].join(", ")}))[0] ?? null`;
}

/** A reaction whose body calls a port effect keys it under the id of the
 *  message that started it (`PORT_EFFECT_KEY_BASES`), so a redelivery sends
 *  the same keys in the same order. */
export function portKeyLines(
  statements: readonly WorkflowStmtIR[],
  paramName: string,
  handlerKey: string,
): string[] {
  if (!bodyPorts(statements).some((p) => p.kind === "effect")) return [];
  return [`  ${T.beginPortKeys}(${messageKeyBase(paramName, handlerKey)});`];
}
