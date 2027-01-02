import { type AstNode, AstUtils } from "langium";
import { contextMembers } from "../../language/builtin-libraries.js";
import { boundArgs } from "../../language/callee-params.js";
import { matchedEnum, matchStmtHasElse } from "../../language/enum-match.js";
import { factoryRecordFields, isFactoryMember } from "../../language/factory-call.js";
import { foreignContextOf } from "../../language/foreign-context.js";
import type {
  Aggregate,
  BoundedContext,
  CommandHandler,
  Expression,
  LetStmt,
  LoadPath,
  MatchStmt,
  OnDecl,
  QueryHandler,
  Repository,
  ReturnStmt,
  SendRhs,
  Statement,
  TypeRef,
  Workflow,
  WorkflowCreateDecl,
} from "../../language/generated/ast.js";
import {
  isAggregate,
  isApply,
  isAssignOrCallStmt,
  isBoundedContext,
  isCallSuffix,
  isDestroy,
  isEmitStmt,
  isForStmt,
  isFunctionDecl,
  isIfLetStmt,
  isIfStmt,
  isLetStmt,
  isMatchStmt,
  isMemberSuffix,
  isNameRef,
  isNotFoundStmt,
  isOnDecl,
  isOperation,
  isPostfixChain,
  isPreconditionStmt,
  isProjection,
  isProperty,
  isRepository,
  isRequiresStmt,
  isReturnStmt,
  isSendStmt,
  isStepStmt,
  isWithStmt,
  isWorkflow,
  isWorkflowCreateDecl,
} from "../../language/generated/ast.js";
import type { TerminalReturns } from "../../language/handler-return.js";
import { handlerReturnGuard, isEarlyFail, terminalReturns } from "../../language/handler-return.js";
import { queryNamesOf } from "../../language/repo-query-arg.js";
import { aggregateChainProperty } from "../../language/type-system.js";
import { typingFor } from "../../language/typing/shared.js";
import { menuValue } from "../../language/validators/value-menus.js";
import { repositoryName, upperFirst } from "../../util/naming.js";
import {
  namedRepoCallOp,
  repoVerbEffect,
  widenedRetrievalName,
} from "../../util/repository-contract.js";
import { findVerb } from "../resource-verbs.js";
import { typeKey, variantTag } from "../stdlib/unions.js";
import type {
  ApplyIR,
  CommandHandlerIR,
  CreateIR,
  ExprIR,
  FieldIR,
  FunctionIR,
  IsolationLevel,
  LoadPlanIR,
  LoadSegmentIR,
  OnIR,
  PathIR,
  PayloadIR,
  QueryHandlerIR,
  ReturnTag,
  SortTermIR,
  TypeIR,
  WorkflowIR,
  WorkflowStmtIR,
} from "../types/loom-ir.js";
import type { LoweredWorkflowIR } from "../types/lowered.js";
import { macroNameOf } from "../types/origin.js";
import { renamedBindings } from "./body-names.js";
import { lowerCallableParams } from "./callable-params.js";
import { gatedBody } from "./header-gates.js";
import { type HoistableRead, hoistableReads, hoistableReadsInExpr } from "./hoist-reads.js";
import { resolveBypass } from "./lower-capabilities.js";
import { enumArms } from "./lower-enum-match.js";
import {
  ambientResourceKind,
  boundApiOf,
  isErrorVariantTag,
  lowerEmitFields,
  lowerExpr,
  lowerExprAsDeclared,
  lowerExprInContext,
  lowerPortCall,
  passType,
  patchCallArgs,
  remoteApiCall,
} from "./lower-expr.js";
import {
  computeSaves,
  endsInFail,
  ifBranchSaves,
  lowerApply,
  lowerField,
  lowerFunction,
} from "./lower-members.js";
import { rowPatchCall } from "./lower-patch.js";
import { lowerRateLimit } from "./lower-rate-limit.js";
import { lowerSendFields, lowerSendResult, sendContext } from "./lower-send.js";
import { emitEventOf, ownSumValue, passThroughMatch, tagAnswer } from "./lower-stmt.js";
import {
  cstText,
  type Env,
  findDomainServiceByName,
  findEntityByName,
  findPayloadByName,
  homeEnv,
  inWorkflow,
  irNameOf,
  lowerArmType,
  lowerType,
  matchedType,
  withLocal,
  writtenOf,
} from "./lower-types.js";
import { originFor } from "./origin.js";
import {
  bypassReadMethod,
  keyLookupIR,
  matchAllCall,
  matchByIdBypassCall,
  matchBypassLoad,
  matchFindCall,
  matchKeyLookupCall,
  matchRepoCall,
} from "./repo-read.js";
import { lowerRuleMessage } from "./rule-message.js";

export function lowerWorkflow(wf: Workflow, env: Env, ctx: BoundedContext): WorkflowIR {
  const aggsByName = new Map<string, Aggregate>();
  const reposByName = new Map<string, Repository>();
  const repoForAgg = new Map<string, string>(); // aggName -> repoName
  for (const m of contextMembers(ctx)) {
    if (isAggregate(m)) aggsByName.set(m.name, m);
    else if (isRepository(m)) {
      reposByName.set(m.name, m);
      const target = m.aggregate?.ref;
      if (target?.name) repoForAgg.set(target.name, m.name);
    }
  }
  // A workflow is a state-bearing entity (workflow-and-applier.md A2-S5f): bind
  // `this` to it so every member body (create / on / apply) resolves
  // bare names / `this.field` against the workflow's `Property` state fields.
  // The body is members-only — no header params, no free statements.
  const paramEnv = inWorkflow(env, wf);
  const subscriptions: OnIR[] = [];
  const creates: CreateIR[] = [];
  // Workflow state fields (`Property` members) — the correlation field +
  // saga state (A2-S2).  Lowered with the same `lowerField` aggregates use.
  const stateFields: FieldIR[] = wf.members.filter(isProperty).map((p) => lowerField(p, paramEnv));
  // Appliers fold emitted events into workflow state (A2-S5b).
  const appliers: ApplyIR[] = wf.members.filter(isApply).map((a) => lowerApply(a, paramEnv));
  // Private pure helpers (`function f(...): T = expr`) — the aggregate-parity
  // member.  Lowered with the same `lowerFunction` aggregates use; each backend
  // emits them as per-workflow-scoped module helpers.
  const functions: FunctionIR[] = wf.members
    .filter(isFunctionDecl)
    .map((f) => lowerFunction(f, paramEnv));
  for (const m of wf.members) {
    if (isWorkflowCreateDecl(m)) {
      creates.push(lowerWorkflowCreate(m, paramEnv, aggsByName, reposByName, repoForAgg));
    } else if (isOnDecl(m)) {
      subscriptions.push(lowerOn(m, paramEnv, aggsByName, reposByName, repoForAgg));
    }
    // Property / Apply handled above.
  }
  // Correlation field inference: the single id-shaped state field is the one
  // the runtime routes inbound events to.  Ambiguity / absence → IR validator.
  const idFields = stateFields.filter((f) => f.type.kind === "id");
  const correlationField = idFields.length === 1 ? idFields[0].name : undefined;
  // Facade over the primary (unnamed, command-triggered) create so the backend
  // emitters keep reading `params`/`statements`/`savesAtExit` unchanged (A2-S5f).
  const primary = creates.find((c) => c.name === null && c.triggerKind === "command") ?? creates[0];
  const level = menuValue(wf, "transactional");
  return {
    name: wf.name,
    params: primary?.params ?? [],
    transactional: !!wf.transactional,
    isolation: (level === "default" ? undefined : level) as IsolationLevel | undefined,
    statements: primary?.statements ?? [],
    savesAtExit: primary?.savesAtExit ?? [],
    creates,
    eventSourced: !!wf.eventSourced,
    subscriptions,
    stateFields,
    ...(correlationField ? { correlationField } : {}),
    appliers,
    functions,
    // The instance-read gate lowers in the BARE context env, not `paramEnv` —
    // the same stance the projection gate takes.  `paramEnv` binds `this` to
    // the workflow instance, and the gate runs BEFORE any instance is loaded,
    // so resolving `this.<field>` here would type-check a reference that has
    // no value at evaluation time.  The bare env leaves `currentUser` (and
    // constants) as the only things in scope, which is exactly the contract
    // `loom.workflow-gate-not-current-user` enforces.
    ...(wf.gate
      ? ({ instanceReadGate: lowerExpr(wf.gate, env) } satisfies Partial<LoweredWorkflowIR>)
      : {}),
    origin: originFor(wf),
  };
}

// Lower a `create [name](params) [by <expr>] { … }` workflow starter
// (workflow-and-applier.md A2-S5f).  Params bind as
// locals on the workflow `this`-env, the body lowers via
// `lowerWorkflowStatement`.  Trigger kind is discriminated from the shape — a
// `by` clause (and a sole event-typed param) marks an event-triggered starter.
function lowerWorkflowCreate(
  c: WorkflowCreateDecl,
  baseEnv: Env,
  aggsByName: Map<string, Aggregate>,
  reposByName: Map<string, Repository>,
  repoForAgg: Map<string, string>,
): CreateIR {
  const boundParams = lowerCallableParams(c.params, baseEnv, { defaults: true });
  const params = boundParams.params;
  const inner = boundParams.env;
  const correlation = c.correlation ? lowerExpr(c.correlation, inner) : undefined;
  // Event-triggered when routed by a `by` clause; capture the sole event param.
  const triggerKind: "event" | "command" = correlation ? "event" : "command";
  let eventBinding: string | undefined;
  let eventRef: string | undefined;
  let eventContext: string | undefined;
  if (triggerKind === "event" && c.params.length === 1) {
    const t = lowerType(c.params[0].type, baseEnv);
    eventBinding = c.params[0].name;
    eventRef = t.kind === "entity" ? t.name : undefined;
    eventContext = t.kind === "entity" ? t.context : undefined;
  }
  // `requires Expr` — the authorization gate (authorization.md §11.3).  A
  // relocated first-body `requires` statement: a bool pre-check that denies
  // with 403 before the orchestration runs.  Lowered in the param-bound env
  // (currentUser + the create's command params; a saga starter has no `this`
  // instance) and prepended, reusing the workflow renderer's `requires`→403
  // (`ensure(_, :forbidden)` / `ForbiddenError`) path with no new emitter.
  const gateEnv = inner;
  const statements: WorkflowStmtIR[] = c.gates.map((g) => ({
    kind: "requires",
    expr: lowerExpr(g, gateEnv),
    source: cstText(g),
  }));
  // A terminal `return <expr>` (the `create(…): T` result) is held apart as
  // `returnValue`, exactly as `lowerHandlerBody` does for a commandHandler —
  // the workflow statement vocabulary has no `return` arm.  Placement (last,
  // top-level) and the annotation pairing are AST-validator rules
  // (`loom.workflow-return-*`), so a return is captured wherever it sits.
  const declared = c.returnType ? lowerType(c.returnType, baseEnv) : undefined;
  const lowered = lowerEntryBody(
    c.body,
    inner,
    { aggsByName, reposByName, repoForAgg },
    declared,
    false,
  );
  statements.push(...lowered.statements);
  const { returnValue, returnTags, branchAnswer } = lowered;
  return {
    name: c.name ?? null,
    ...lowerRateLimit(
      c.limits,
      inner,
      [baseEnv.ctx?.name, c.$container.name, c.name].filter(Boolean).join("."),
    ),
    triggerKind,
    params,
    ...(correlation ? { correlation } : {}),
    statements,
    savesAtExit: computeSaves(statements, repoForAgg),
    ...(eventBinding ? { eventBinding } : {}),
    ...(eventRef ? { eventRef } : {}),
    ...(eventContext ? { eventContext } : {}),
    ...(declared ? { returnType: declared } : {}),
    ...(returnValue ? { returnValue } : {}),
    ...(branchAnswer ? { branchAnswer } : {}),
    returnTags: returnTags ?? [],
  };
}

/** Build the `(aggregate | repository)` lookup maps a workflow / handler body
 *  needs to resolve loads, saves, and repo calls within its context.  Mirrors
 *  the inline pass at the top of `lowerWorkflow`. */
function ctxAggRepoMaps(ctx: BoundedContext): {
  aggsByName: Map<string, Aggregate>;
  reposByName: Map<string, Repository>;
  repoForAgg: Map<string, string>;
} {
  const aggsByName = new Map<string, Aggregate>();
  const reposByName = new Map<string, Repository>();
  const repoForAgg = new Map<string, string>();
  for (const m of contextMembers(ctx)) {
    if (isAggregate(m)) aggsByName.set(m.name, m);
    else if (isRepository(m)) {
      reposByName.set(m.name, m);
      const target = m.aggregate?.ref;
      if (target?.name) repoForAgg.set(target.name, m.name);
    }
  }
  return { aggsByName, reposByName, repoForAgg };
}

/** `isolationLevel: <level>` on a command handler's header. */
function isolationOf(h: CommandHandler): Pick<CommandHandlerIR, "isolation"> {
  const level = menuValue(h, "isolationLevel");
  return level ? { isolation: level as IsolationLevel } : {};
}

/** Lower a top-level `commandHandler name(params): T { … }` application-layer
 *  member (unfoldable-api-derivation.md, Layer 3).  Structurally a workflow
 *  command entry at context level — params bind as `refKind: "param"` locals on
 *  the context env (no workflow `this`), the body lowers through
 *  `lowerWorkflowStatement`, and exit-saves derive the same way.  `returnType`
 *  is optional. */
export function lowerCommandHandler(
  h: CommandHandler,
  env: Env,
  ctx: BoundedContext,
): CommandHandlerIR {
  const { aggsByName, reposByName, repoForAgg } = ctxAggRepoMaps(ctx);
  const boundParams = lowerCallableParams(h.params, env, { defaults: false });
  const params = boundParams.params;
  const inner = boundParams.env;
  // Extern handler: its body, when it has one, holds only the `requires`
  // gates the generated wrapper checks before the hand-written impl runs
  // (`loom.extern-handler-has-body` refuses anything else).  savesAtExit /
  // returnValue stay empty: the impl does the work.
  if (h.extern) {
    return {
      name: h.name,
      params,
      ...lowerRateLimit(h.limits, inner, `${ctx.name}.${h.name}`),
      extern: true,
      ...(h.returnType ? { returnType: lowerType(h.returnType, env) } : {}),
      ...isolationOf(h),
      statements: lowerExternGates(gatedBody(h), inner, ctx),
      savesAtExit: [],
      returnTags: [],
    };
  }
  // A handler `return <expr>` is captured separately as `returnValue`, NOT as a
  // body statement: body statements are `WorkflowStmtIR` and the shared workflow
  // statement renderer has no `return` arm (workflow handles never return a
  // value), so a return left in `statements` lowers to the `__bad__` sentinel.
  const declared = h.returnType ? lowerType(h.returnType, env) : undefined;
  const { statements, returnValue, returnTags, branchAnswer } = lowerEntryBody(
    gatedBody(h),
    inner,
    { aggsByName, reposByName, repoForAgg },
    declared,
    true,
  );
  const origin = originFor(h);
  return {
    name: h.name,
    ...(macroNameOf(origin) ? { origin } : {}),
    params,
    ...lowerRateLimit(h.limits, inner, `${ctx.name}.${h.name}`),
    ...(declared ? { returnType: declared } : {}),
    ...isolationOf(h),
    statements,
    savesAtExit: computeSaves(statements, repoForAgg),
    ...(returnValue ? { returnValue } : {}),
    ...(branchAnswer ? { branchAnswer } : {}),
    returnTags: returnTags ?? [],
    extern: false,
  };
}

/** The `requires` gates of an extern handler's body, lowered as the workflow
 *  statements a bodied handler's gates lower to.  Any other statement is
 *  refused at the AST (`loom.extern-handler-has-body`) and dropped here. */
function lowerExternGates(
  body: readonly Statement[],
  env: Env,
  ctx: BoundedContext,
): WorkflowStmtIR[] {
  const { aggsByName, reposByName, repoForAgg } = ctxAggRepoMaps(ctx);
  const gates: WorkflowStmtIR[] = [];
  for (const s of body) {
    if (!isRequiresStmt(s)) continue;
    const l = lowerWorkflowStatement(s, env, aggsByName, reposByName, repoForAgg);
    if (l.stmt) gates.push(l.stmt);
  }
  return gates;
}

/** Lower a top-level `queryHandler name(params): T { … }` application-layer
 *  member (unfoldable-api-derivation.md, Layer 3).  Like `lowerCommandHandler`
 *  but `returnType` is required (a query always produces a response); the
 *  no-mutation contract is enforced by the IR validator, not here. */
export function lowerQueryHandler(h: QueryHandler, env: Env, ctx: BoundedContext): QueryHandlerIR {
  const { aggsByName, reposByName, repoForAgg } = ctxAggRepoMaps(ctx);
  const boundParams = lowerCallableParams(h.params, env, { defaults: false });
  const params = boundParams.params;
  const inner = boundParams.env;
  // Extern queryHandler: gates only — see `lowerCommandHandler`.  The required
  // `returnType` is the user impl's return contract.
  if (h.extern) {
    return {
      name: h.name,
      params,
      ...lowerRateLimit(h.limits, inner, `${ctx.name}.${h.name}`),
      extern: true,
      returnType: lowerType(h.returnType, env),
      statements: lowerExternGates(gatedBody(h), inner, ctx),
      savesAtExit: [],
      returnTags: [],
    };
  }
  const declared = lowerType(h.returnType, env);
  const { statements, returnValue, returnTags, branchAnswer } = lowerEntryBody(
    gatedBody(h),
    inner,
    { aggsByName, reposByName, repoForAgg },
    declared,
    true,
  );
  const origin = originFor(h);
  return {
    name: h.name,
    ...(macroNameOf(origin) ? { origin } : {}),
    params,
    ...lowerRateLimit(h.limits, inner, `${ctx.name}.${h.name}`),
    returnType: declared,
    statements,
    savesAtExit: computeSaves(statements, repoForAgg),
    ...(returnValue ? { returnValue } : {}),
    ...(branchAnswer ? { branchAnswer } : {}),
    returnTags: returnTags ?? [],
    extern: false,
  };
}

/** Lower a routed entry point's body — a workflow `create`, a `commandHandler`,
 *  a `queryHandler`: every non-return statement through the shared
 *  workflow-statement lowerer, and the answered value as a distinct
 *  `returnValue` (the workflow statement vocabulary has no return form).
 *
 *  Three shapes answer a value (the validators refuse every other placement):
 *   - a last top-level `return <expr>`;
 *   - a handler's trailing `if let x = <lookup> { return <expr> } else { …;
 *     notFound }` (`handlerReturnGuard`).  Its `else` cannot fall through, so it
 *     lowers as a GUARD — an `if-let` with an empty then-branch, after which `x`
 *     stays bound — and its `return` becomes the `returnValue`;
 *   - a final `if let … else` or statement `match` whose branches end in
 *     `return` or `notFound` (`terminalReturns`).  The statement keeps each
 *     branch's other statements (and the saves and discards they carry), and
 *     the `returnValue` is a value `match` over the same subject whose arms are
 *     the branches' returned values, each lowered in its own branch's scope and
 *     answered after the body.  A block-scoped target carries the locals those
 *     values read out of their branch (`branchAnswer`,
 *     `src/ir/plan/branch-answer.ts`).  A `notFound` branch has no value arm.
 *
 *  For a `T or E` result each answered value is tagged with the declared
 *  variant it produces (`returnTags`), as an operation's `return` is.  A tail
 *  `return r` of a value that already has the declared union's type answers
 *  it as is: it lowers to a value `match` over `r` whose every arm answers its
 *  own binding. */
function lowerEntryBody(
  body: readonly Statement[],
  env: Env,
  maps: {
    aggsByName: Map<string, Aggregate>;
    reposByName: Map<string, Repository>;
    repoForAgg: Map<string, string>;
  },
  declared: TypeIR | undefined,
  handler: boolean,
): {
  statements: WorkflowStmtIR[];
  returnValue?: ExprIR;
  returnTags?: ReturnTag[];
  branchAnswer?: true;
} {
  const { aggsByName, reposByName, repoForAgg } = maps;
  const statements: WorkflowStmtIR[] = [];
  let returnValue: ExprIR | undefined;
  let returnTags: ReturnTag[] | undefined;
  let inner = withBodyNames(env, body);
  const queryNames = queryNamesOf(env.ctx);
  // A repository read in the answered value runs, like any other, as a `let`
  // ahead of the answer.
  const hoistAnswer = (value: Expression, at: Env): Env =>
    hoistReads(hoistableReadsInExpr(value, reposByName, queryNames), at, maps, statements);
  const variants =
    declared?.kind === "union" &&
    declared.variants.some((v) => isErrorVariantTag(variantTag(v), env))
      ? declared.variants
      : undefined;
  const guard = handler ? handlerReturnGuard(body) : undefined;
  const branches = guard ? undefined : terminalReturns(body);
  // Where each branch's lets stand after its statements: its `return` reads them.
  const branchEnvs = new Map<readonly Statement[], Env>();
  if (branches) inner = { ...inner, branchEnvs };
  for (const s of body) {
    if (isReturnStmt(s)) {
      inner = hoistAnswer(s.value, inner);
      const t = variants ? passType(s.value, inner) : undefined;
      const value = lowerExpr(s.value, inner);
      if (!variants) returnValue = value;
      else if (t?.kind === "union" && value.kind === "ref") {
        // `return r` of a value of the declared union: each arm answers its
        // own binding.
        returnValue = passThroughMatch(value, t, inner);
        returnTags = t.variants.map(variantTag);
      } else {
        const a = answered(s.value, value, inner, variants);
        returnValue = a.value;
        if (a.tags) returnTags = a.tags;
      }
      continue;
    }
    if (branches?.kind === "match" && s === branches.match)
      inner = bindEnumSubject(s, inner, statements);
    const l = lowerWorkflowStatement(s, inner, aggsByName, reposByName, repoForAgg);
    if (l.pre) statements.push(...l.pre);
    if (guard && s === guard.ifLet && l.stmt?.kind === "if-let") {
      statements.push({ ...l.stmt, thenBody: [], savesInThen: [] });
      const bound = hoistAnswer(
        guard.ret.value,
        withLocal(
          l.envAfter,
          guard.ifLet.var,
          "let",
          { kind: "entity", name: l.stmt.aggName, declKind: "aggregate" },
          { irName: l.stmt.var },
        ),
      );
      const value = lowerExpr(guard.ret.value, bound);
      const a: ReturnType<typeof answered> = variants
        ? answered(guard.ret.value, value, bound, variants)
        : { value };
      returnValue = a.value;
      if (a.tags) returnTags = a.tags;
      continue;
    }
    if (branches && s === body[body.length - 1]) {
      if (l.stmt) statements.push(l.stmt);
      const r =
        branches.kind === "match"
          ? lowerArmResults(branches.match, inner, variants ?? [])
          : lowerIfLetResults(branches, l, inner, variants ?? []);
      returnValue = r.match;
      returnTags = r.tags;
      continue;
    }
    if (l.stmt) statements.push(l.stmt);
    inner = l.envAfter;
  }
  return {
    statements,
    ...(returnValue ? { returnValue } : {}),
    ...(returnTags && variants ? { returnTags } : {}),
    ...(branches && answersPastFreeze(branches, variants !== undefined)
      ? { branchAnswer: true }
      : {}),
  };
}

/** True for the branch answers only the live targets render: every one but a
 *  `match` of a `T or E` result whose returns read no let of their own arm. */
function answersPastFreeze(b: TerminalReturns, expectedFailure: boolean): boolean {
  if (b.kind === "if-let" || !expectedFailure) return true;
  return b.returns.some((ret) => {
    const own = new Set<string>();
    for (const s of (ret.$container as { body?: Statement[]; elseBody?: Statement[] }).body ??
      b.match.elseBody)
      if (isLetStmt(s)) own.add(s.name);
    return [ret.value, ...AstUtils.streamAllContents(ret.value)].some(
      (n) => isNameRef(n) && own.has(n.name),
    );
  });
}

/** The answer of a final `if let x = … { …; return v } else { …; return w }`:
 *  a value `match` on whether `x` was found.  A branch that ends the body
 *  (`notFound`, `fail`) leaves the other's answer alone. */
function lowerIfLetResults(
  { ifLet, hit, miss }: Extract<TerminalReturns, { kind: "if-let" }>,
  lowered: LoweredWorkflowStmt,
  env: Env,
  variants: readonly TypeIR[],
): { match: ExprIR; tags: ReturnTag[] } {
  const aggName = lowered.stmt?.kind === "if-let" ? lowered.stmt.aggName : "Unknown";
  const varType: TypeIR = { kind: "entity", name: aggName, declKind: "aggregate" };
  const irName = env.renamed?.get(ifLet) ?? ifLet.var;
  const answerOf = (ret: ReturnStmt | undefined, at: Env) =>
    ret ? branchAnswerOf(ret.value, at, variants) : undefined;
  const thenAnswer = answerOf(
    hit,
    withLocal(env.branchEnvs?.get(ifLet.thenBody) ?? env, ifLet.var, "let", varType, { irName }),
  );
  const elseAnswer = answerOf(miss, env.branchEnvs?.get(ifLet.elseBody) ?? env);
  const only = thenAnswer && elseAnswer ? undefined : (thenAnswer ?? elseAnswer);
  // A lone answer that is a `match` tagged arm by arm keeps those tags.
  if (only) return { match: only.value, tags: Array.isArray(only.tag) ? only.tag : [only.tag] };
  const subjectType: TypeIR = { kind: "optional", inner: varType };
  return {
    match: {
      kind: "match",
      subject: {
        kind: "ref",
        name: irName,
        refKind: "let",
        type: subjectType,
        ...writtenAs(ifLet.var, irName),
      },
      subjectType,
      subjectShape: "absence",
      arms: [],
      variantArms: [{ varType, value: thenAnswer!.value, isError: false }],
      otherwise: elseAnswer!.value,
    },
    tags: [thenAnswer!.tag, elseAnswer!.tag],
  };
}

const leafTags = (t: ReturnTag): string[] => (Array.isArray(t) ? t.flatMap(leafTags) : [t]);

/** An answered value of a `T or E` result with its tags.  A `match` is tagged
 *  arm by arm (`tagAnswer`); one that cannot be answers an empty tag list,
 *  which phase ⑦ refuses.  A variant `match` over a subject that is not a
 *  name keeps one tag when every leaf agrees: a backend dispatching on such a
 *  subject would evaluate it once per arm. */
function answered(
  ast: Expression,
  value: ExprIR,
  env: Env,
  variants: readonly TypeIR[],
): { value: ExprIR; tags?: ReturnTag[] } {
  const r = tagAnswer<string>(ast, value, env, (t) => resultVariantTag(t, variants));
  let inner = value;
  while (inner.kind === "paren") inner = inner.inner;
  if (inner.kind !== "match") {
    return { value, ...(r && !Array.isArray(r.tag) ? { tags: [r.tag] } : {}) };
  }
  if (!r || !Array.isArray(r.tag)) return { value, tags: [] };
  if (inner.subject && inner.subject.kind !== "ref") {
    const leaves = new Set(leafTags(r.tag));
    return { value, tags: leaves.size === 1 ? [...leaves] : [] };
  }
  return { value: r.value, tags: r.tag };
}

/** The declared variant a value of type `t` produces: the variant with the
 *  same structural key, else (a literal promoted into a wider scalar) the
 *  first scalar variant of the same primitive family. */
function resultVariantTag(t: TypeIR, variants: readonly TypeIR[]): string | undefined {
  const exact = variants.find((v) => typeKey(v) === typeKey(t));
  if (exact) return variantTag(exact);
  if (t.kind === "primitive") {
    const prim = variants.find((v) => v.kind === "primitive");
    if (prim) return variantTag(prim);
  }
  return undefined;
}

/** The value a branch's `return` answers, lowered in the branch's scope, with
 *  its tag (`tagAnswer`; `""` where the result has no declared variants). */
function branchAnswerOf(
  ast: Expression,
  at: Env,
  variants: readonly TypeIR[],
): { value: ExprIR; tag: ReturnTag } {
  const value = lowerExpr(ast, at);
  const r = tagAnswer<string>(ast, value, at, (t) => resultVariantTag(t, variants));
  return { value: r?.value ?? value, tag: r?.tag ?? "" };
}

/** The subject of a body's last `match` over an enum value, bound ahead of it.
 *  The body answers after the statement, by a second look at the same subject,
 *  and an arm may have changed it by then (`match t.status { Open => { t.close()
 *  return "closed" } … }`).  An arm that only returns changes nothing. */
function bindEnumSubject(stmt: MatchStmt, env: Env, into: WorkflowStmtIR[]): Env {
  const onlyReturns = [...stmt.varArms.map((a) => a.body), stmt.elseBody].every(
    (b) => b.length <= 1,
  );
  if (onlyReturns || !matchedEnum(stmt)) return env;
  const type = passType(stmt.subject, env);
  const name = freshBodyName("matched", env);
  into.push({
    kind: "expr-let",
    name,
    type,
    expr: lowerExpr(stmt.subject, env),
    origin: originFor(stmt),
  });
  const bound: ExprIR = { kind: "ref", name, refKind: "let", type };
  return {
    ...withLocal(env, name, "let", type),
    matchSubjects: new Map([[stmt, bound]]),
  };
}

/** What the `match` `stmt` looks at. */
const matchSubjectOf = (stmt: MatchStmt, env: Env): ExprIR =>
  env.matchSubjects?.get(stmt) ?? lowerExpr(stmt.subject, env);

/** The value `match` a terminal statement `match` whose arms `return` answers:
 *  the same subject, each returning arm's binding narrowed exactly as the value
 *  form narrows it (`lowerExpr`'s `match`), and the arm's returned value. */
function lowerArmResults(
  stmt: MatchStmt,
  env: Env,
  variants: readonly TypeIR[],
): { match: ExprIR; tags: ReturnTag[] } {
  const subject = matchSubjectOf(stmt, env);
  const subjectType = matchedType(
    subject.kind === "ref" ? subject.type : passType(stmt.subject, env),
    env,
  );
  const absence =
    subjectType?.kind === "optional" ||
    (subject.kind === "ref" && env.locals.get(subject.name)?.absenceUnion === true);
  const tags: ReturnTag[] = [];
  const variantArms: Extract<ExprIR, { kind: "match" }>["variantArms"] = [];
  const tagged = (ast: Expression, at: Env): ExprIR => {
    const a = branchAnswerOf(ast, at, variants);
    tags.push(a.tag);
    return a.value;
  };
  const overEnum = enumArms(
    () => matchSubjectOf(stmt, env),
    subjectType,
    cstText(stmt.subject),
    stmt.varArms,
    matchStmtHasElse(stmt),
  );
  if (overEnum) {
    // A branch that ends the body answers nothing, so the last one that does
    // answer needs no test.
    const answers = [
      ...overEnum.map(({ arm, cond }) => ({ body: arm.body, cond })),
      { body: stmt.elseBody, cond: undefined },
    ].flatMap(({ body, cond }) => {
      const ret = body.at(-1);
      return isReturnStmt(ret)
        ? [{ cond, value: tagged(ret.value, env.branchEnvs?.get(body) ?? env) }]
        : [];
    });
    const arms = answers.slice(0, -1).flatMap(({ cond, value }) => (cond ? [{ cond, value }] : []));
    const last = answers.at(-1)!.value;
    const match: ExprIR =
      arms.length === 0
        ? last
        : { kind: "match", overEnum: true, arms, variantArms: [], otherwise: last };
    return { match, tags };
  }
  for (const arm of stmt.varArms) {
    const ret = arm.body[arm.body.length - 1];
    if (!ret || !isReturnStmt(ret)) continue;
    const varType = lowerArmType(arm.varType, env);
    const own = env.branchEnvs?.get(arm.body) ?? env;
    const armEnv = !arm.binding
      ? own
      : absence && subject.kind === "ref"
        ? {
            ...own,
            refAliases: new Map([
              ...(own.refAliases ?? []),
              [arm.binding, { ...subject, type: varType }],
            ]),
          }
        : withLocal(own, arm.binding, "match-binding", varType, {
            irName: env.renamed?.get(arm),
          });
    variantArms.push({
      varType,
      ...(arm.binding ? { binding: env.renamed?.get(arm) ?? arm.binding } : {}),
      value: tagged(ret.value, armEnv),
      isError: isErrorVariantTag(variantTag(varType), env),
    });
  }
  const elseRet = stmt.elseBody[stmt.elseBody.length - 1];
  const elseEnv = env.branchEnvs?.get(stmt.elseBody) ?? env;
  const otherwise = elseRet && isReturnStmt(elseRet) ? tagged(elseRet.value, elseEnv) : undefined;
  return {
    match: {
      kind: "match",
      subject,
      subjectType,
      ...(absence ? { subjectShape: "absence" as const } : {}),
      arms: [],
      variantArms,
      ...(otherwise ? { otherwise } : {}),
    },
    tags,
  };
}

// Lower an `on(e: Event) { … }` reactor member to its IR
// (workflow-and-applier.md).  Mirrors `lowerApply`: the event instance binds as a
// `refKind: "param"` local typed as the event entity, so `e.field` accesses
// resolve through the same machinery.  The body reuses `lowerWorkflowStatement`
// (a reactor is a workflow continuation and may load/save aggregates and emit).
// The `by <expr>` routing clause (A2-S3) is lowered in the event-binding scope;
// its type-check against the workflow's correlation field lives in the validator.
function lowerOn(
  o: OnDecl,
  baseEnv: Env,
  aggsByName: Map<string, Aggregate>,
  reposByName: Map<string, Repository>,
  repoForAgg: Map<string, string>,
): OnIR {
  const eventName = o.event.ref?.name ?? o.event.$refText;
  const { context } = foreignContextOf(o.event.ref, baseEnv.ctx);
  const inner = withBodyNames(
    withLocal(baseEnv, o.param, "param", {
      kind: "entity",
      name: eventName,
      declKind: "event",
      ...(context ? { context } : {}),
    }),
    o.body,
  );
  const correlation = o.correlation ? lowerExpr(o.correlation, inner) : undefined;
  const { statements } = lowerWorkflowStatements(
    o.body,
    inner,
    aggsByName,
    reposByName,
    repoForAgg,
  );
  return {
    event: eventName,
    ...(context ? { eventContext: context } : {}),
    param: o.param,
    ...(correlation ? { correlation } : {}),
    statements,
    savesAtExit: computeSaves(statements, repoForAgg),
  };
}

/** An `if let` source naming an optional aggregate binding already in scope
 *  (`if let o = x` over `let x = Orders.find(id)`). */
function localOf(
  source: Expression | undefined,
  env: Env,
): { name: string; aggName: string } | undefined {
  if (!source || !isNameRef(source)) return undefined;
  const t = env.locals.get(source.name)?.type;
  if (t?.kind !== "optional" || t.inner.kind !== "entity") return undefined;
  return { name: irNameOf(env, source.name), aggName: t.inner.name };
}

type SaveEntry = { name: string; aggName: string; repoName: string };

interface LoweredWorkflowStmt {
  /** `null` for a statement phase ④ refuses and the IR has no form for (an
   *  explicit `Repo.save(x)`): it contributes nothing to the body. */
  stmt: WorkflowStmtIR | null;
  /** The `let`s of the repository reads hoisted out of the statement's
   *  expressions, which run before it. */
  pre?: WorkflowStmtIR[];
  envAfter: Env;
  binding?: { name: string; aggName: string; repoName: string };
}

/** Lower a run of workflow statements in order, threading each one's
 *  `envAfter` into the next, and return the lowered statements and the env
 *  after the last. */
function lowerWorkflowStatements(
  body: readonly Statement[],
  env: Env,
  aggsByName: Map<string, Aggregate>,
  reposByName: Map<string, Repository>,
  repoForAgg: Map<string, string>,
  into: WorkflowStmtIR[] = [],
): { statements: WorkflowStmtIR[]; envAfter: Env } {
  let walkEnv = env;
  for (const s of body) {
    const lowered = lowerWorkflowStatement(s, walkEnv, aggsByName, reposByName, repoForAgg);
    if (lowered.pre) into.push(...lowered.pre);
    if (lowered.stmt) into.push(lowered.stmt);
    walkEnv = lowered.envAfter;
  }
  return { statements: into, envAfter: walkEnv };
}

/** The aggregate a binding declared before a block holds, or `undefined` for a
 *  name that is not an aggregate binding in scope.  An optional binding counts
 *  too: an op on it un-narrowed is refused by `loom.nullable-receiver`, which
 *  names that defect on its own. */
function outerAggregate(
  env: Env,
  aggsByName: ReadonlyMap<string, unknown>,
): (name: string) => string | undefined {
  return (name) => {
    const local = env.locals.get(name)?.type;
    const t = local?.kind === "optional" ? local.inner : local;
    return t?.kind === "entity" && aggsByName.has(t.name) ? t.name : undefined;
  };
}

/** Lower one workflow statement, then stamp its `.ddd` (or macro-call)
 *  origin onto the result — the chokepoint every workflow statement passes
 *  through, including nested `for-each`/`if-let` bodies (they recurse back
 *  through `lowerWorkflowStatement`, not the inner function, so they're
 *  stamped too).  An already-set `origin` wins over the derived one. */
function lowerWorkflowStatement(
  stmt: Statement,
  env: Env,
  aggsByName: Map<string, Aggregate>,
  reposByName: Map<string, Repository>,
  repoForAgg: Map<string, string>,
): LoweredWorkflowStmt {
  const pre: WorkflowStmtIR[] = [];
  const hoisted = hoistReads(
    listsTenants(stmt) ? [] : hoistableReads(stmt, reposByName, queryNamesOf(env.ctx)),
    env,
    { aggsByName, reposByName, repoForAgg },
    pre,
  );
  const lowered = renamedLet(
    stmt,
    hoisted,
    lowerWorkflowStatementInner(stmt, hoisted, aggsByName, reposByName, repoForAgg),
  );
  const withPre = pre.length > 0 ? { pre } : {};
  if (!lowered.stmt) return { ...lowered, ...withPre };
  return {
    ...lowered,
    ...withPre,
    stmt: { ...lowered.stmt, origin: lowered.stmt.origin ?? originFor(stmt) },
  };
}

/** A lowered `let` under the name the IR gives it (`body-names.ts`): the
 *  statement, the saved binding, and the local the statements after it read. */
function renamedLet(stmt: Statement, env: Env, lowered: LoweredWorkflowStmt): LoweredWorkflowStmt {
  const irName = isLetStmt(stmt) ? env.renamed?.get(stmt) : undefined;
  const st = lowered.stmt;
  if (!isLetStmt(stmt) || !irName || !st) return lowered;
  const local = lowered.envAfter.locals.get(stmt.name);
  return {
    ...lowered,
    stmt: {
      ...st,
      ...("name" in st ? { name: irName, written: stmt.name } : {}),
      ...("result" in st && st.result
        ? { result: { ...st.result, name: irName, written: stmt.name } }
        : {}),
    } as WorkflowStmtIR,
    envAfter: local
      ? withLocal(lowered.envAfter, stmt.name, local.kind, local.type, { ...local, irName })
      : lowered.envAfter,
    ...(lowered.binding ? { binding: { ...lowered.binding, name: irName } } : {}),
  };
}

/** `source` beside an IR name that is not it (`Written`). */
const writtenAs = (source: string, irName: string): { written?: string } =>
  source === irName ? {} : { written: source };

/** Is `stmt` a loop over every tenant (`for o in Org.all()`)? */
function listsTenants(stmt: Statement): boolean {
  return isForStmt(stmt) && typingFor(stmt).index.tenantLoopRegistry(stmt) !== undefined;
}

type BodyMaps = {
  aggsByName: Map<string, Aggregate>;
  reposByName: Map<string, Repository>;
  repoForAgg: Map<string, string>;
};

/** The statements of a branch of an `if let` or a `match`.  A trailing `return`
 *  (or an answering `fail`) is the body's answer, lowered by `lowerEntryBody`
 *  in the env recorded here. */
function lowerAnsweringBranch(
  body: readonly Statement[],
  env: Env,
  maps: BodyMaps,
): WorkflowStmtIR[] {
  const tail = body[body.length - 1];
  const answers = tail !== undefined && isReturnStmt(tail) && !isEarlyFail(tail);
  const { statements, envAfter } = lowerWorkflowStatements(
    answers ? body.slice(0, -1) : body,
    env,
    maps.aggsByName,
    maps.reposByName,
    maps.repoForAgg,
  );
  env.branchEnvs?.set(body, envAfter);
  return statements;
}

/** Bind each read in `reads` to a fresh local, in order, through the `let`
 *  lowering (`hoist-reads.ts`): the `let` statements go to `into`, and the
 *  returned env lowers each source chain as its local. */
function hoistReads(
  reads: readonly HoistableRead[],
  env: Env,
  maps: BodyMaps,
  into: WorkflowStmtIR[],
): Env {
  let at = env;
  for (const h of reads) {
    const repoName = isNameRef(h.read.head) ? h.read.head.name : "Repo";
    const name = freshBodyName(`read${upperFirst(repoName)}`, at);
    // A synthesized AST node handed to the statement lowerer: an object literal
    // carries no Langium-only members, so it reaches `LetStmt` through `unknown`.
    const letNode = {
      $type: "LetStmt",
      $container: h.chain.$container,
      name,
      expr: h.read,
    } as unknown as LetStmt;
    const l = lowerWorkflowStatementInner(
      letNode,
      at,
      maps.aggsByName,
      maps.reposByName,
      maps.repoForAgg,
    );
    if (l.stmt) into.push({ ...l.stmt, origin: originFor(h.chain) });
    at = { ...l.envAfter, hoistedReads: new Map([...(at.hoistedReads ?? []), [h.chain, name]]) };
  }
  return at;
}

/** `base`, or `base2`, `base3`, … — the first name no local in scope and no
 *  other declaration of the same body uses. */
function freshBodyName(base: string, env: Env): string {
  const used = env.bodyNames;
  let name = base;
  for (let i = 2; env.locals.has(name) || used?.has(name); i++) name = `${base}${i}`;
  used?.add(name);
  return name;
}

/** The shared name set of a workflow / handler body (`Env.bodyNames`), seeded
 *  with every local the body declares at any depth. */
function withBodyNames(env: Env, body: readonly Statement[]): Env {
  const names = new Set<string>();
  for (const s of body) {
    for (const n of [s, ...AstUtils.streamAllContents(s)]) {
      if (isLetStmt(n)) names.add(n.name);
      else if (isForStmt(n) || isIfLetStmt(n)) names.add(n.var);
    }
  }
  const params = [...env.locals].filter(([, l]) => l.kind === "param").map(([name]) => name);
  const renamed = renamedBindings(body, params);
  for (const name of renamed.values()) names.add(name);
  return { ...env, bodyNames: names, renamed };
}

/** `send <Record> { … }`, bare or bound by a `let` (`binder`). */
function loweredSend(
  rhs: SendRhs,
  binder: { name: string; type?: TypeRef } | undefined,
  env: Env,
): LoweredWorkflowStmt {
  const result = lowerSendResult(rhs, binder, env);
  return {
    stmt: {
      kind: "send",
      context: sendContext(rhs, env)?.name ?? "",
      record: rhs.target.record,
      fields: lowerSendFields(rhs, env),
      ...(result ? { result } : {}),
    },
    envAfter: result ? withLocal(env, result.name, "let", result.type) : env,
  };
}

function lowerWorkflowStatementInner(
  stmt: Statement,
  env: Env,
  aggsByName: Map<string, Aggregate>,
  reposByName: Map<string, Repository>,
  repoForAgg: Map<string, string>,
): LoweredWorkflowStmt {
  if (isPreconditionStmt(stmt)) {
    return {
      stmt: {
        kind: "precondition",
        expr: lowerExpr(stmt.expr, env),
        source: cstText(stmt.expr),
        // Same text identity as an operation-body precondition (lower-stmt.ts).
        message: lowerRuleMessage(stmt),
      },
      envAfter: env,
    };
  }
  if (isRequiresStmt(stmt)) {
    return {
      stmt: {
        kind: "requires",
        expr: lowerExpr(stmt.expr, env),
        source: cstText(stmt.expr),
      },
      envAfter: env,
    };
  }
  if (isSendStmt(stmt)) return loweredSend(stmt.rhs, undefined, env);
  if (isReturnStmt(stmt) && isEarlyFail(stmt)) {
    return {
      stmt: {
        kind: "fail",
        value: lowerExpr(stmt.value, env),
        variantTag: variantTag(passType(stmt.value, env)),
      },
      envAfter: env,
    };
  }
  if (isStepStmt(stmt)) {
    // Refused by the AST validator (`loom.workflow-steps-later-version`); the
    // body lowers inline so a tolerant consumer of a refused document still
    // sees its statements.
    const body = lowerWorkflowStatements(stmt.body, env, aggsByName, reposByName, repoForAgg);
    return { stmt: null, pre: body.statements, envAfter: body.envAfter };
  }
  if (isWithStmt(stmt)) {
    // `currentTenant` and `currentUser` lower; the AST validator
    // refuses every other provider, and a `currentUser` value that is neither
    // `cause` nor a declared service principal.
    if (stmt.provider === "currentUser") {
      const name = isNameRef(stmt.value) ? stmt.value.name : "cause";
      const body = lowerWorkflowStatements(stmt.body, env, aggsByName, reposByName, repoForAgg);
      return {
        stmt: {
          kind: "with-user",
          principal: name === "cause" ? { kind: "cause" } : { kind: "service", name },
          body: body.statements,
          // A block saves what it dirties at its own end, rows bound before it
          // included: the save records who made the change, which is the block's
          // principal.
          savesInScope: ifBranchSaves(body.statements, repoForAgg, outerAggregate(env, aggsByName)),
        },
        envAfter: env,
      };
    }
    const org = lowerExpr(stmt.value, env);
    const body = lowerWorkflowStatements(stmt.body, env, aggsByName, reposByName, repoForAgg);
    return {
      stmt: {
        kind: "with-tenant",
        org,
        body: body.statements,
        // A block saves what it dirties at its own end, rows bound before it
        // included: the save then runs in the block's tenant.
        savesInScope: ifBranchSaves(body.statements, repoForAgg, outerAggregate(env, aggsByName)),
      },
      envAfter: env,
    };
  }
  if (isNotFoundStmt(stmt)) {
    return {
      stmt: { kind: "not-found", ...(stmt.detail !== undefined ? { detail: stmt.detail } : {}) },
      envAfter: env,
    };
  }
  if (isEmitStmt(stmt)) {
    const event = emitEventOf(stmt);
    return {
      stmt: {
        kind: "emit",
        eventName: event?.name ?? "Unknown",
        fields: lowerEmitFields(event, stmt.fields, env),
      },
      envAfter: env,
    };
  }
  if (isForStmt(stmt)) {
    // `for <var> in <iterable> { body }` — bind the loop var to the
    // iterable's element aggregate type, lower the body in that extended
    // scope, then compute the per-iteration saves over the body.
    const overTenants = listsTenants(stmt);
    const iterable = overTenants ? undefined : lowerExpr(stmt.iterable, env);
    const iterableType = passType(stmt.iterable, env);
    const elementType = iterableType.kind === "array" ? iterableType.element : undefined;
    const varAggName = elementType?.kind === "entity" ? elementType.name : "Unknown";
    const repoName = repoForAgg.get(varAggName) ?? repositoryName(varAggName);
    // Bind the loop var to the element type so body op-calls resolve `o`'s
    // aggregate; fall back to the (possibly Unknown) entity type when the
    // iterable didn't infer to an array (the validator surfaces that).
    const varType: TypeIR = elementType ?? {
      kind: "entity",
      name: varAggName,
      declKind: "aggregate",
    };
    const irName = env.renamed?.get(stmt) ?? stmt.var;
    const bodyEnv = withLocal(env, stmt.var, "let", varType, { irName });
    const { statements: body } = lowerWorkflowStatements(
      stmt.body,
      bodyEnv,
      aggsByName,
      reposByName,
      repoForAgg,
    );
    const savesPerIteration = computeSaves(body, repoForAgg, {
      name: irName,
      aggName: varAggName,
      repoName,
    });
    return {
      stmt: {
        kind: "for-each",
        var: irName,
        ...writtenAs(stmt.var, irName),
        varAggName,
        body,
        savesPerIteration,
        ...(iterable ? { over: "rows", iterable } : { over: "tenants" }),
      },
      envAfter: env,
    };
  }
  if (isIfLetStmt(stmt)) {
    // `if let <var> = Repo.find(<Criterion>) { then } else { else }`
    // (criterion.md, use site 3), `Repo.findBy(…)`, `Repo.find(id)`, or an
    // optional binding already in scope.  Any other source leaves both
    // `synthCriterion.name` and `findMethod` empty for the validator
    // (`loom.iflet-bad-source`) — still naming the repository's aggregate when
    // the source called one, so the binder is typed and no phantom `Unknown`
    // aggregate reaches the handler gates.  The source args lower in the OUTER
    // env; `var` (the unwrapped match) is in scope only in `thenBody`, never
    // in `elseBody`.
    const queryNames = queryNamesOf(env.ctx);
    const findCall = matchFindCall(stmt.source, reposByName, queryNames);
    // A natural-key `Repo.findBy(…)` is the third source form: the backends
    // call its synthesised nullable method by name.  (`getBy` never answers absence, so it is not an `if let`
    // source — it falls through to `loom.iflet-bad-source`.)
    const keyFind = findCall ? undefined : matchKeyLookupCall(stmt.source, reposByName);
    const keySource = keyFind?.op === "load-by-key-optional" ? keyFind : undefined;
    // `Repo.find(id)` — the by-id read that answers absence.
    const anyRepoCall = matchRepoCall(stmt.source, reposByName);
    const byIdFind = findCall || keyFind || anyRepoCall?.verb !== "find" ? undefined : anyRepoCall;
    // `Repo.find(id) ignoring …` calls its own widened method.
    const byIdWidened = byIdFind
      ? matchByIdBypassCall(stmt.source, reposByName, queryNames)?.bypassRead
      : undefined;
    // `if let o = x` over an optional binding already in scope (`let x =
    // Repo.find…`): no read, only the narrowing.
    const boundLocal = findCall || keyFind || byIdFind ? undefined : localOf(stmt.source, env);
    const repo = findCall?.repo ?? keyFind?.repo ?? anyRepoCall?.repo;
    const aggName = repo?.aggregate?.ref?.name ?? boundLocal?.aggName ?? "Unknown";
    const repoName = repo?.name ?? (boundLocal ? (repoForAgg.get(aggName) ?? "") : "");
    const saveRepoName = repoForAgg.get(aggName) ?? repositoryName(aggName);
    const varType: TypeIR = { kind: "entity", name: aggName, declKind: "aggregate" };
    const irName = env.renamed?.get(stmt) ?? stmt.var;
    const thenBody = lowerAnsweringBranch(
      stmt.thenBody,
      withLocal(env, stmt.var, "let", varType, { irName }),
      { aggsByName, reposByName, repoForAgg },
    );
    const loweredElse = lowerAnsweringBranch(stmt.elseBody ?? [], env, {
      aggsByName,
      reposByName,
      repoForAgg,
    });
    // A `notFound` directly in the `else` is the miss of THIS lookup, so its
    // default sentence names the lookup's aggregate (`Ticket not found`).
    const elseBody = loweredElse.map((s) =>
      s.kind === "not-found" && aggName !== "Unknown" ? { ...s, subject: aggName } : s,
    );
    const savesInThen = computeSaves(thenBody, repoForAgg, {
      name: irName,
      aggName,
      repoName: saveRepoName,
    });
    const savesInElse = computeSaves(elseBody, repoForAgg);
    return {
      stmt: {
        kind: "if-let",
        var: irName,
        ...writtenAs(stmt.var, irName),
        op: keySource
          ? "load-by-key-optional"
          : byIdFind
            ? "load-optional"
            : boundLocal
              ? "bound"
              : "select-one",
        repoName,
        aggName,
        // A widened criterion source calls its own method, not the shared
        // retrieval.
        retrievalName: findCall && !findCall.bypassRead ? `findAllBy${findCall.criterionName}` : "",
        retrievalArgs: (
          findCall?.criterionArgs ??
          keySource?.args ??
          byIdFind?.args ??
          (boundLocal ? [stmt.source] : [])
        ).map((a) => lowerExpr(a, env)),
        synthCriterion: { name: findCall?.criterionName ?? "" },
        ...(keySource ? { findMethod: keySource.method, key: keyLookupIR(keySource) } : {}),
        ...(findCall?.bypassRead
          ? { findMethod: bypassReadMethod(findCall.bypassRead), bypassRead: findCall.bypassRead }
          : {}),
        ...(byIdWidened
          ? { findMethod: bypassReadMethod(byIdWidened), bypassRead: byIdWidened }
          : {}),
        thenBody,
        ...(elseBody.length > 0 ? { elseBody } : {}),
        savesInThen,
        savesInElse,
      },
      envAfter: env,
    };
  }
  if (isIfStmt(stmt)) {
    // `if <cond> { then } else { else }`.  The condition lowers in the outer
    // env; each branch is its own scope, so a `let` inside one does not leak
    // out.  An `else if` lowers to an `elseBody` holding the one nested `if`,
    // through `lowerWorkflowStatement` so it carries its own origin and hoists
    // its own condition's reads.  Each branch saves, at its own end, every
    // binding it dirties — its own and the ones declared before the `if` — so
    // a row the taken branch does not touch is never written.
    const lowerBranch = (body: readonly Statement[]) =>
      lowerWorkflowStatements(body, env, aggsByName, reposByName, repoForAgg).statements;
    // An optional binding counts too: an op on it un-narrowed is refused by
    // `loom.nullable-receiver`, which names that defect on its own.
    const outerAgg = outerAggregate(env, aggsByName);
    const thenBody = lowerBranch(stmt.thenBody);
    const elseBody = stmt.elseIf
      ? (() => {
          const l = lowerWorkflowStatement(stmt.elseIf, env, aggsByName, reposByName, repoForAgg);
          return [...(l.pre ?? []), ...(l.stmt ? [l.stmt] : [])];
        })()
      : lowerBranch(stmt.elseBody);
    return {
      stmt: {
        kind: "if",
        cond: lowerExpr(stmt.cond, env),
        source: cstText(stmt.cond),
        thenBody,
        ...(elseBody.length > 0 ? { elseBody } : {}),
        savesInThen: ifBranchSaves(thenBody, repoForAgg, outerAgg),
        savesInElse: ifBranchSaves(elseBody, repoForAgg, outerAgg),
      },
      envAfter: env,
    };
  }
  if (isMatchStmt(stmt)) {
    // `match <subject> { V b => { … } … else => { … } }` for its effects.  The
    // subject lowers once in the outer env.  Each arm's binding is a REAL
    // local the backend declares at the head of the arm: a tagged variant
    // binds as a `match-binding` (its member reads go through the variant's
    // wire shape), and the present arm of a `T?` subject binds the narrowed
    // value as an ordinary `let`, so an operation called on it is an
    // `op-call` on that name — and the arm saves it at its own end, the
    // dirtiness rule `if-let`'s then-branch applies to its binder.
    const subject = matchSubjectOf(stmt, env);
    const subjectType = matchedType(
      subject.kind === "ref" ? subject.type : passType(stmt.subject, env),
      env,
    );
    const absenceSubject =
      subjectType?.kind === "optional" ||
      (subject.kind === "ref" && env.locals.get(subject.name)?.absenceUnion === true);
    // An arm's trailing `return` or `fail` in a terminal match of a `T or E`
    // entry point is the answered value, lowered apart by `lowerEntryBody`.  A
    // `fail` anywhere else ends the body where it stands.
    const lowerBranch = (body: readonly Statement[], branchEnv: Env) =>
      lowerAnsweringBranch(body, branchEnv, { aggsByName, reposByName, repoForAgg });
    const overEnum = enumArms(
      () => matchSubjectOf(stmt, env),
      subjectType,
      cstText(stmt.subject),
      stmt.varArms,
      matchStmtHasElse(stmt),
    );
    if (overEnum) {
      // The `if` / `else if` chain the arms stand for, each branch saving what
      // it dirties, exactly as a written `if` does.
      const outerAgg = outerAggregate(env, aggsByName);
      const branch = (
        cond: ExprIR,
        source: string,
        thenBody: WorkflowStmtIR[],
        elseBody: WorkflowStmtIR[],
      ): WorkflowStmtIR => ({
        kind: "if",
        overEnum: true,
        cond,
        source,
        thenBody,
        ...(elseBody.length > 0 ? { elseBody } : {}),
        savesInThen: ifBranchSaves(thenBody, repoForAgg, outerAgg),
        savesInElse: ifBranchSaves(elseBody, repoForAgg, outerAgg),
      });
      let chain = lowerBranch(stmt.elseBody, env);
      for (const { arm, cond, source } of [...overEnum].reverse()) {
        const body = lowerBranch(arm.body, env);
        chain = cond ? [{ ...branch(cond, source, body, chain), origin: originFor(arm) }] : body;
      }
      const only = chain.length === 1 ? chain[0] : undefined;
      if (only?.kind === "if" && only.overEnum) return { stmt: only, envAfter: env };
      // One arm that covers the enum: its statements, always.
      const always: ExprIR = { kind: "literal", lit: "bool", value: "true" };
      return { stmt: branch(always, "true", chain, []), envAfter: env };
    }
    // A subject bound to an error-carrying mutating call's result: the call's
    // mutations commit only where the result is not an error, so each such arm
    // saves them at its end and an error arm saves nothing for them.
    const guard = subject.kind === "ref" ? env.locals.get(subject.name)?.resultGuard : undefined;
    const withGuardSaves = (saves: SaveEntry[]): SaveEntry[] => [
      ...saves,
      ...(guard?.saves ?? []).filter((g) => !saves.some((sv) => sv.name === g.name)),
    ];
    const arms = stmt.varArms.map((arm) => {
      const varType = lowerArmType(arm.varType, env);
      const binding = arm.binding ? (env.renamed?.get(arm) ?? arm.binding) : undefined;
      const armEnv = !arm.binding
        ? env
        : withLocal(env, arm.binding, absenceSubject ? "let" : "match-binding", varType, {
            irName: binding,
          });
      const body = lowerBranch(arm.body, armEnv);
      const binder =
        binding && varType.kind === "entity" && aggsByName.has(varType.name)
          ? {
              name: binding,
              aggName: varType.name,
              repoName: repoForAgg.get(varType.name) ?? repositoryName(varType.name),
            }
          : undefined;
      const isError = isErrorVariantTag(variantTag(varType), env);
      const savesInArm = computeSaves(body, repoForAgg, binder);
      return {
        varType,
        ...(binding ? { binding, ...writtenAs(arm.binding!, binding) } : {}),
        isError,
        body,
        savesInArm: isError || endsInFail(body) ? savesInArm : withGuardSaves(savesInArm),
        ...(isError && guard && guard.saves.length > 0 ? { discardsInArm: guard.saves } : {}),
      };
    });
    // On a `T?` subject over an aggregate the `else` runs on a miss of that
    // aggregate, so a `notFound` directly in it names it (`Order not found`),
    // as one in an `if let`'s `else` does.
    const missed =
      absenceSubject && subjectType?.kind === "optional" && subjectType.inner.kind === "entity"
        ? subjectType.inner.name
        : undefined;
    const elseBody = matchStmtHasElse(stmt)
      ? lowerBranch(stmt.elseBody, env).map((s) =>
          s.kind === "not-found" && missed ? { ...s, subject: missed } : s,
        )
      : undefined;
    const savesInElse = computeSaves(elseBody ?? [], repoForAgg);
    // The `else` of a guarded match commits only when every variant it covers
    // is a success; one that covers an error saves nothing for the call (an
    // `else` covering both is refused by `loom.workflow-mutation-result-unmatched`).
    const armTags = new Set(arms.map((a) => variantTag(a.varType)));
    const elseCovers =
      subjectType?.kind === "union"
        ? subjectType.variants.map(variantTag).filter((tag) => !armTags.has(tag))
        : [];
    const elseCommitsGuard =
      guard !== undefined &&
      elseBody !== undefined &&
      !endsInFail(elseBody) &&
      elseCovers.length > 0 &&
      elseCovers.every((tag) => !guard.errorVariants.includes(tag));
    const elseDropsGuard =
      guard !== undefined &&
      guard.saves.length > 0 &&
      elseBody !== undefined &&
      elseCovers.some((tag) => guard.errorVariants.includes(tag));
    return {
      stmt: {
        kind: "variant-match",
        subject,
        subjectType,
        ...(absenceSubject ? { subjectShape: "absence" as const } : {}),
        arms,
        ...(elseBody ? { elseBody } : {}),
        savesInElse: elseCommitsGuard ? withGuardSaves(savesInElse) : savesInElse,
        ...(elseDropsGuard ? { discardsInElse: guard.saves } : {}),
      },
      envAfter: env,
    };
  }
  // `let r = send <Record> { … }` — the bound send, one `let`-led rule with
  // the plain `let` (grammar `LetStmt`).
  if (isLetStmt(stmt) && stmt.send)
    return loweredSend(
      stmt.send,
      { name: stmt.name, ...(stmt.type ? { type: stmt.type } : {}) },
      env,
    );
  if (isLetStmt(stmt)) {
    const expr = stmt.expr;
    // `ignoring` filter-bypass clause (named-filter-bypass.md §11) — only a
    // postfix chain (`Repo.all(...) ignoring …`) carries it; resolve it
    // once so the two `repo-run` arms below can spread it into the IR.
    const bypass = isPostfixChain(expr) ? resolveBypass(expr) : {};
    // factory-let: `Agg.create(…)`
    const factory = matchFactoryCall(expr, aggsByName);
    if (factory) {
      const repoName = repoForAgg.get(factory.aggName) ?? repositoryName(factory.aggName);
      // Per-field target type, so a bare numeric literal flowing into a
      // money/decimal/long-typed create input is promoted to the precise
      // typed literal (`threshold: 0` → `lit("decimal", "0")`) — the same
      // contextual promotion the aggregate-create service and own-state
      // `:=` paths already apply.  Without it Java emits a raw `int 0`
      // into a `BigDecimal` create-input position and fails to compile.
      const targetAgg = aggsByName.get(factory.aggName);
      const fieldTypeOf = new Map<string, TypeIR>();
      if (targetAgg) {
        for (const m of targetAgg.members) {
          if (isProperty(m)) fieldTypeOf.set(m.name, lowerType(m.type, env));
        }
      }
      const fields = factory.fields.map((f) => {
        const target = fieldTypeOf.get(f.name);
        return {
          name: f.name,
          value: target ? lowerExprInContext(f.value, target, env) : lowerExpr(f.value, env),
        };
      });
      const aggType: TypeIR = { kind: "entity", name: factory.aggName, declKind: "aggregate" };
      return {
        stmt: {
          kind: "factory-let",
          name: stmt.name,
          aggName: factory.aggName,
          fields,
          ...bypass,
        },
        envAfter: withLocal(env, stmt.name, "let", aggType),
        binding: { name: stmt.name, aggName: factory.aggName, repoName },
      };
    }
    // repo-run: `Repo.all(<Criterion | Retrieval>(args), sort?, page?)` —
    // binds the read's result array.  Checked before the generic repo-let so
    // `all(<Ref>)` doesn't fall through to the by-name path (`all()`).
    const queryNames = queryNamesOf(env.ctx);
    const runCall = matchAllCall(expr, reposByName, queryNames);
    if (runCall) {
      const aggName = runCall.repo.aggregate?.ref?.name ?? "Unknown";
      const repoName = runCall.repo.name;
      const elementType: TypeIR = { kind: "entity", name: aggName, declKind: "aggregate" };
      const arrayType: TypeIR = { kind: "array", element: elementType };
      const pageClause =
        runCall.pageOffset || runCall.pageLimit
          ? {
              page: {
                ...(runCall.pageOffset ? { offset: lowerExpr(runCall.pageOffset, env) } : {}),
                ...(runCall.pageLimit ? { limit: lowerExpr(runCall.pageLimit, env) } : {}),
              },
            }
          : {};
      // A criterion read (`all(<Criterion>, sort: […])`): desugar to a
      // `synthCriterion` repo-run + shaping, materialised into a synthetic
      // `findAllBy<Criterion>` retrieval by enrich.  The shape signature in the
      // name keeps distinct shapes distinct.
      const anon = runCall.anon;
      const sortTerms: SortTermIR[] = (anon?.sort ?? []).map((si) => ({
        path: loadPathSegments(si.path),
        direction: (si.direction ?? "asc") as "asc" | "desc",
      }));
      const loadPaths = (anon?.loads ?? []).map(loadPathSegments);
      const hasShaping = sortTerms.length > 0 || loadPaths.length > 0;
      const loadPlan: LoadPlanIR =
        loadPaths.length > 0 ? { kind: "explicit", paths: loadPaths } : { kind: "whole" };
      // A widened read (`… ignoring …`) runs a retrieval of its own, named for
      // its stance, so the shared retrieval every other caller runs keeps its
      // filters; enrichment derives it (`synthesizeFindAllRetrievals` /
      // `synthesizeWidenedRetrievals`) with the stance on it.
      const retrievalName = widenedRetrievalName(
        anon
          ? `findAllBy${anon.criterionName}${hasShaping ? shapeSuffix(sortTerms, loadPaths) : ""}`
          : runCall.retrievalName,
        bypass,
      );
      const retrievalArgs = anon ? anon.criterionArgs : runCall.retrievalArgs;
      return {
        stmt: {
          kind: "repo-run",
          name: stmt.name,
          op: "select-many",
          repoName,
          aggName,
          retrievalName,
          retrievalArgs: retrievalArgs.map((a) => lowerExpr(a, env)),
          ...pageClause,
          ...(anon
            ? {
                synthCriterion: { name: anon.criterionName },
                ...(hasShaping ? { synthSort: sortTerms, synthLoadPlan: loadPlan } : {}),
              }
            : {}),
          ...bypass,
          returnType: arrayType,
        },
        envAfter: withLocal(env, stmt.name, "let", arrayType),
      };
    }
    // repo-let over a criterion read: `let c = Repo.find(<Criterion>)` binds
    // the first match or null (`T?`).  It runs the same `findAllBy<Criterion>`
    // retrieval an `if let` over the same source does (limit 1).  Checked
    // before the generic repo-let so the criterion reference is not lowered
    // as an ordinary argument expression.
    const findOneCall = matchFindCall(expr, reposByName, queryNames);
    if (findOneCall) {
      const aggName = findOneCall.repo.aggregate?.ref?.name ?? "Unknown";
      const returnType: TypeIR = {
        kind: "optional",
        inner: { kind: "entity", name: aggName, declKind: "aggregate" },
      };
      // A widened read (`… ignoring …`) calls its own method, exactly as the
      // `if let` over the same source does; the plain read runs the shared
      // retrieval.
      const widened = findOneCall.bypassRead;
      return {
        stmt: {
          kind: "repo-let",
          name: stmt.name,
          repoName: findOneCall.repo.name,
          aggName,
          op: "select-one",
          method: widened ? bypassReadMethod(widened) : "find",
          args: findOneCall.criterionArgs.map((a) => lowerExpr(a, env)),
          returnType,
          ...(widened
            ? { bypassRead: widened }
            : { retrievalName: `findAllBy${findOneCall.criterionName}` }),
          synthCriterion: { name: findOneCall.criterionName },
        },
        envAfter: withLocal(env, stmt.name, "let", returnType),
        binding: { name: stmt.name, aggName, repoName: findOneCall.repo.name },
      };
    }
    // repo-let over a natural-key read: `Repo.getBy(sku: s)` /
    // `Repo.findBy(…)`.  Its arguments follow the matched tuple's column
    // order, and it calls the method enrichment synthesises from `key`.
    const keyCall = matchKeyLookupCall(expr, reposByName);
    if (keyCall) {
      const aggName = keyCall.repo.aggregate?.ref?.name ?? "Unknown";
      const returnType: TypeIR = passType(stmt.expr, env);
      return {
        stmt: {
          kind: "repo-let",
          name: stmt.name,
          repoName: keyCall.repo.name,
          aggName,
          op: keyCall.op,
          method: keyCall.method,
          args: keyCall.args.map((a) => lowerExpr(a, env)),
          returnType,
          key: keyLookupIR(keyCall),
        },
        envAfter: withLocal(env, stmt.name, "let", returnType),
        binding: { name: stmt.name, aggName, repoName: keyCall.repo.name },
      };
    }
    // repo-let over a widened by-id read: `let o = Repo.find(id) ignoring …`
    // binds `T?` through the read's own method, as the `if let` source does.
    const byIdWidened = matchByIdBypassCall(expr, reposByName, queryNames);
    if (byIdWidened) {
      const aggName = byIdWidened.repo.aggregate?.ref?.name ?? "Unknown";
      const returnType: TypeIR = {
        kind: "optional",
        inner: { kind: "entity", name: aggName, declKind: "aggregate" },
      };
      return {
        stmt: {
          kind: "repo-let",
          name: stmt.name,
          repoName: byIdWidened.repo.name,
          aggName,
          op: "load-optional",
          method: bypassReadMethod(byIdWidened.bypassRead),
          args: byIdWidened.args.map((a) => lowerExpr(a, env)),
          returnType,
          bypassRead: byIdWidened.bypassRead,
        },
        envAfter: withLocal(env, stmt.name, "let", returnType, { absenceUnion: true }),
        binding: { name: stmt.name, aggName, repoName: byIdWidened.repo.name },
      };
    }
    // repo-let over a widened load: `let o = Repo.get(id) ignoring …` binds the row, as
    // the plain load does, through a method of its own.
    const widenedLoad = matchBypassLoad(expr, reposByName);
    if (widenedLoad) {
      const aggName = widenedLoad.repo.aggregate?.ref?.name ?? "Unknown";
      const returnType: TypeIR = { kind: "entity", name: aggName, declKind: "aggregate" };
      return {
        stmt: {
          kind: "repo-let",
          name: stmt.name,
          repoName: widenedLoad.repo.name,
          aggName,
          op: "load",
          method: widenedLoad.method,
          args: widenedLoad.args.map((a) => lowerExpr(a, env)),
          returnType,
          bypassRead: widenedLoad.bypassRead,
        },
        envAfter: withLocal(env, stmt.name, "let", returnType),
        binding: { name: stmt.name, aggName, repoName: widenedLoad.repo.name },
      };
    }
    // instance-let: `Wf.instances()` / `Wf.instance(key)` — a workflow's
    // instance rows.
    const instanceRead = matchInstanceRead(expr, stmt);
    if (instanceRead) {
      const returnType: TypeIR = passType(stmt.expr, env);
      return {
        stmt: {
          kind: "instance-let",
          name: stmt.name,
          workflowName: instanceRead.workflowName,
          read: instanceRead.key
            ? { op: "one", key: lowerExpr(instanceRead.key, env) }
            : { op: "all" },
        },
        envAfter: withLocal(env, stmt.name, "let", returnType),
      };
    }
    // projection-let: `P.all()` / `P.get(key)` — a projection's rows.
    const projectionRead = matchProjectionRead(expr, stmt);
    if (projectionRead) {
      const returnType: TypeIR = passType(stmt.expr, env);
      return {
        stmt: {
          kind: "projection-let",
          name: stmt.name,
          projectionName: projectionRead.projectionName,
          read: projectionRead.key
            ? { op: "one", key: lowerExpr(projectionRead.key, env) }
            : { op: "all" },
          ...(projectionRead.args
            ? { args: projectionRead.args.map((a) => lowerExpr(a, env)) }
            : {}),
          ...(projectionRead.single ? { single: true as const } : {}),
        },
        envAfter: withLocal(env, stmt.name, "let", returnType),
      };
    }
    // repo-let: `Repo.method(args)`
    const repoCall = matchRepoCall(expr, reposByName);
    if (repoCall && namedRepoCallOp(repoCall.verb) === "history" && repoCall.args.length === 1) {
      const returnType: TypeIR = passType(stmt.expr, env);
      return {
        stmt: {
          kind: "history-let",
          name: stmt.name,
          repoName: repoCall.repo.name,
          aggName: repoCall.repo.aggregate?.ref?.name ?? "Unknown",
          id: lowerExpr(repoCall.args[0], env),
        },
        envAfter: withLocal(env, stmt.name, "let", returnType),
      };
    }
    if (
      repoCall &&
      namedRepoCallOp(repoCall.verb) === "event-stream" &&
      repoCall.args.length === 1
    ) {
      const returnType: TypeIR = passType(stmt.expr, env);
      return {
        stmt: {
          kind: "event-stream-let",
          name: stmt.name,
          repoName: repoCall.repo.name,
          aggName: repoCall.repo.aggregate?.ref?.name ?? "Unknown",
          id: lowerExpr(repoCall.args[0], env),
        },
        envAfter: withLocal(env, stmt.name, "let", returnType),
      };
    }
    if (repoCall) {
      const args = repoCall.args.map((a) => lowerExpr(a, env));
      // Resolve the read's return type (for `get`: the single non-null
      // aggregate of the repo's target).
      const repo = repoCall.repo;
      const aggName = repo.aggregate?.ref?.name ?? "Unknown";
      // The read's type is the single pass's (cutover family 3e) — the same
      // table the domain-service path reads: `get` the row, the NULLABLE
      // `find(id)` `T?`, and `all()` the whole collection.  The binding takes that
      // type as is: an optional read binds `T?` (narrowed by `if let`), and
      // the validator refuses an array.
      const returnType: TypeIR = passType(stmt.expr, env);
      const localType: TypeIR = returnType;
      return {
        stmt: {
          kind: "repo-let",
          name: stmt.name,
          repoName: repo.name,
          aggName,
          // A name that is no by-name contract verb rides `unknown-read`;
          // `loom.workflow-unknown-repository-method` reports it.
          op: namedRepoCallOp(repoCall.verb) ?? "unknown-read",
          method: repoCall.method,
          args,
          returnType,
        },
        // A union-returning find is validator-constrained to the absence
        // shape (payloads.md §Union finds): its runtime value is the bare
        // aggregate-or-absent, never the tagged wire.  Mark the local so a
        // variant-`match` over it lowers to a presence check.
        envAfter: withLocal(env, stmt.name, "let", localType, {
          absenceUnion: returnType.kind === "union" || returnType.kind === "optional",
        }),
        binding: { name: stmt.name, aggName, repoName: repo.name },
      };
    }
    // A mutating call bound with `let`: `let r = a.withdraw(x)`, an operation
    // of the aggregate a local holds.  Lowered to the call statement it is,
    // carrying the binding, so it mutates — and saves — exactly what the bare
    // statement does.
    const boundCall = lowerBoundMutatingCall(stmt, env, aggsByName, repoForAgg);
    if (boundCall) return boundCall;
    // expr-let: scalar / generic expression.  A declared type is the binding's
    // type, and the value lowers against it (literal promotion).
    const t = stmt.type ? lowerType(stmt.type, env) : passType(stmt.expr, env);
    const exprIR = stmt.type ? lowerExprAsDeclared(stmt.expr, t, env) : lowerExpr(stmt.expr, env);
    // A typed in-system api call (M-T4.8) whose callee declares a union find
    // carries the SAME runtime shape as a local one: the callee answers the
    // success body directly at 200 and rides the absent variant on its own
    // status (payloads.md §Union finds) — there is no tagged carrier on the
    // wire.  So it gets the same `absenceUnion` stamp the repo-read path sets
    // above, and a variant-`match` over it lowers to a presence check.
    //
    // Without this the call site narrows with `o.type === "Order"` against a
    // body that never carries a `type` discriminator — the arm silently never
    // matches, which no compiler can see.
    const remoteAbsenceUnion =
      exprIR.kind === "call" &&
      exprIR.callKind === "remote-api-op" &&
      (t.kind === "union" || t.kind === "optional");
    // A `create` over an api answers the `{ id }` envelope, whatever record the
    // pass names: the binding's type carries that.
    const bound: TypeIR =
      exprIR.kind === "call" &&
      exprIR.callKind === "remote-api-op" &&
      exprIR.remoteApiOp.answersId &&
      t.kind === "entity"
        ? { ...t, createAnswer: true }
        : t;
    return {
      stmt: { kind: "expr-let", name: stmt.name, type: bound, expr: exprIR },
      envAfter: withLocal(env, stmt.name, "let", bound, {
        ...(remoteAbsenceUnion ? { absenceUnion: true } : {}),
      }),
    };
  }
  if (isAssignOrCallStmt(stmt)) {
    const lv = stmt.target;
    if (!stmt.op && lv.call && lv.tail.length === 1) {
      // `files.put(args)` — a bare resource-op call.  When the
      // head is an ambient resource handle, lower to a `resource-call`
      // statement; otherwise it's an op-call on a let binding.
      const resourceKind = ambientResourceKind(lv.head, env);
      if (resourceKind) {
        const verb = lv.tail[0]!;
        const verbDef = findVerb(resourceKind, verb);
        const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
        // An operation of an in-system api the resource is bound to is the
        // typed call, its answer discarded.
        const api = boundApiOf(lv.head, env).boundApi;
        const argNames = boundArgs(lv).map((a) => a.name || undefined);
        const remote = api ? remoteApiCall(api, lv.head, verb, args, argNames) : undefined;
        if (remote) return { stmt: { kind: "resource-call", call: remote.call }, envAfter: env };
        return {
          stmt: {
            kind: "resource-call",
            call: {
              kind: "call",
              callKind: "resource-op",
              name: verb,
              args,
              resourceOp: {
                resourceName: lv.head,
                resourceKind,
                verb,
                capability: verbDef?.capability ?? "",
                ...(verbDef?.interfaceOverride ? { interface: verbDef.interfaceOverride } : {}),
                ...boundApiOf(lv.head, env),
              },
            },
          },
          envAfter: env,
        };
      }
      // `Policy.check(args)` — a bare call into a `domainService` operation,
      // run for its guards.  Checked before the generic op-call path so a
      // service name (not an in-scope local) isn't mistaken for an aggregate
      // let-binding receiver.  Lowers to a `domain-service-call` carrying a
      // render-ready `callKind: "domain-service"` Call (rides each backend's
      // `render-expr`).  Mirrors the operation-body arm in `lower-stmt.ts`.
      if (!env.locals.has(lv.head)) {
        const svc = findDomainServiceByName(env, lv.head);
        if (svc) {
          const callArgs = boundArgs(lv).map((a) => lowerExpr(a.value, env));
          const op = lv.tail[0]!;
          return {
            stmt: {
              kind: "domain-service-call",
              service: svc.name,
              op,
              call: {
                kind: "call",
                callKind: "domain-service",
                name: op,
                args: callArgs,
                serviceRef: { service: svc.name, op },
              },
            },
            envAfter: env,
          };
        }
      }
      // `PaymentGateway.notify(ref: r)` — a port operation written as a
      // statement, its result (if any) discarded.  An outside call, like a
      // bare resource verb, so it rides the same statement.
      if (!env.locals.has(lv.head)) {
        const port = lowerPortCall(
          env,
          lv.head,
          lv.tail[0]!,
          boundArgs(lv).map((a) => lowerExpr(a.value, env)),
          boundArgs(lv).map((a) => a.name || undefined),
        );
        if (port) return { stmt: { kind: "resource-call", call: port }, envAfter: env };
      }
      // `<Repo>.remove(o)` — a repository DELETE
      // (destroy) call written as a bare handler statement.  Recognised BEFORE
      // the generic op-call fallback so a repo head naming a write verb isn't
      // mistaken for an aggregate op-call on a let-binding (which would stamp
      // `aggName: "Unknown"` and re-save the just-deleted entity at exit).
      // Lowers to a `repo-delete` WorkflowStmtIR carrying the target repo +
      // aggregate and the single lowered entity operand.  `computeSaves` never
      // registers a `repo-delete` as a mutation target, so the removed entity
      // is not persisted again on the way out.
      //
      // The verb's effect decides the arm, through the exhaustive
      // `REPO_VERB_EFFECT` table: only `remove` removes.  A `persist`
      // verb (`Repo.save(x)` / insert / update / add / commit) is refused at
      // phase ④ (`loom.workflow-explicit-save`) — the body persists at its
      // exit — so it lowers to NO statement.  A bare read statement discards
      // its value and falls through like any unrecognised name.
      const stmtRepo = reposByName.get(lv.head);
      const effect = stmtRepo ? repoVerbEffect(lv.tail[0]!) : undefined;
      switch (effect) {
        case "delete": {
          const deleteArg = (lv.args ?? [])[0];
          if (!stmtRepo || !deleteArg) break;
          return {
            stmt: {
              kind: "repo-delete",
              op: "remove",
              repoName: stmtRepo.name,
              aggName: stmtRepo.aggregate?.ref?.name ?? "Unknown",
              entity: lowerExpr(deleteArg.value, env),
            },
            envAfter: env,
          };
        }
        case "persist":
          return { stmt: null, envAfter: env };
        case "load":
        case undefined:
          break;
        default: {
          const _exhaustive: never = effect;
          void _exhaustive;
        }
      }
      const aggName = aggNameForLocal(env, lv.head);
      // `seat.destroy()` — the aggregate's own `destroy` on a loaded row: the
      // same delete `Seat.remove(seat)` is, so the body owes the same gate and
      // the row is not saved again at the exit.
      const ownRepo = aggName ? repoForAgg.get(aggName) : undefined;
      const row = env.locals.get(lv.head);
      if (
        aggName &&
        row &&
        ownRepo &&
        lv.tail[0] === "destroy" &&
        (lv.args ?? []).length === 0 &&
        aggsByName.get(aggName)?.members.some((m) => isDestroy(m) && !m.name)
      ) {
        return {
          stmt: {
            kind: "repo-delete",
            op: "remove",
            repoName: ownRepo,
            aggName,
            entity: {
              kind: "ref",
              name: irNameOf(env, lv.head),
              ...writtenOf(env, lv.head),
              refKind: row.kind,
              type: row.type,
            },
          },
          envAfter: env,
        };
      }
      // `name.op(args)` — op-call on a let binding.
      const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
      const local = env.locals.get(lv.head);
      const rowPatch =
        lv.tail[0] === "patch" && local ? rowPatchStmt(aggName, args, env) : undefined;
      const patched = rowPatch
        ? rowPatch
        : local
          ? patchCallArgs(
              lv.tail[0]!,
              boundArgs(lv),
              args,
              {
                kind: "ref",
                name: irNameOf(env, lv.head),
                ...writtenOf(env, lv.head),
                refKind: local.kind,
                type: local.type,
              },
              local.type,
              env,
            )
          : undefined;
      return {
        stmt: {
          kind: "op-call",
          target: irNameOf(env, lv.head),
          ...writtenOf(env, lv.head),
          aggName: aggName ?? "Unknown",
          op: rowPatch?.op ?? lv.tail[0]!,
          args: patched?.args ?? args,
          ...(patched?.fromRecord ? { fromRecord: true as const } : {}),
        },
        envAfter: env,
      };
    }
    // `field := value` / `field += value` / `field -= value` — own-state
    // mutation (workflow.md, "handle = own-state mutation").  Allowed onto one
    // of the workflow's OWN state `Property` members (a single-segment path
    // resolving to `this`).  Cross-aggregate writes (`order.status := …`) and
    // deep paths stay on the `__bad__` path below and are rejected at
    // IR-validate.  Mirrors the aggregate-op `:=` lowering in lower-stmt.ts.
    //
    // The compound forms (`+=`/`-=`) are SCALAR arithmetic on the saga state:
    // they lower to the SAME `assign` IR node, with `value` rewritten to a
    // synthetic `binary` (`<this-prop field> <+|-> <rhs>`).  This rides the
    // shared expression seam — every backend's binary renderer already emits
    // the type-correct form (int `state.x + v`, Java `state.getX().add(v)`,
    // Phoenix `Decimal.add(state.x, v)`, …) — so no new WorkflowStmtIR kind,
    // seam arm, or per-backend emitter is needed: the existing `assign` arm,
    // which renders `state.<field> = <value>` off the expression renderer,
    // carries it for free.  A COLLECTION own-state field (`X id[]`) is OUT OF
    // SCOPE for `+=`/`-=` — it stays `__bad__` (saga-state collection
    // append-mutation isn't supported yet), so the diagnostic still fires.
    if (
      (stmt.op === ":=" || stmt.op === "+=" || stmt.op === "-=") &&
      !lv.call &&
      lv.tail.length === 0 &&
      env.workflow?.members.some((m) => isProperty(m) && m.name === lv.head)
    ) {
      const path: PathIR = { segments: [lv.head] };
      const targetType = passType(lv, env);
      const compound = stmt.op === "+=" || stmt.op === "-=";
      // Collection own-state `+=`/`-=` is out of scope — fall through to
      // `__bad__` (a saga-state list append isn't a recognised form yet).
      if (!(compound && targetType.kind === "array")) {
        // Element-type context so a numeric literal into a money/decimal field
        // elaborates to the precise typed literal — same as the aggregate
        // compound lowering in lower-stmt.ts.
        const value: ExprIR =
          compound && stmt.value
            ? ownSumValue(
                stmt.value,
                { kind: "ref", name: lv.head, refKind: "this-prop", type: targetType },
                stmt.op === "+=" ? "+" : "-",
                targetType,
                env,
              )
            : lowerExprInContext(stmt.value, targetType, env);
        return {
          stmt: { kind: "assign", target: path, value, targetType },
          envAfter: env,
        };
      }
    }
    // Anything else (mutation forms, bare calls, deep paths) becomes
    // an expr-let with no name — represented as an expr-let with a
    // synthetic placeholder so the validator can flag it.
    const placeholder: ExprIR = {
      kind: "ref",
      name: lv.head,
      refKind: "unknown",
    };
    return {
      stmt: {
        kind: "expr-let",
        name: "__bad__",
        type: { kind: "primitive", name: "string" },
        expr: placeholder,
      },
      envAfter: env,
    };
  }
  // Fallback — shouldn't hit, but stay safe.
  return {
    stmt: {
      kind: "expr-let",
      name: "__bad__",
      type: { kind: "primitive", name: "string" },
      expr: { kind: "ref", name: "unknown", refKind: "unknown" },
    },
    envAfter: env,
  };
}

/** `let r = a.op(args)` over an operation of the aggregate local `a` holds →
 *  an `op-call` with a `result`.  Anything else is not a bound mutating call
 *  (undefined).
 *
 *  When the result type is a union with `error` variants the binding carries a
 *  `resultGuard`: the aggregate the call mutates, which a later statement
 *  `match` over the binding saves in its non-error arms (and which
 *  `computeSaves` leaves out of every exit save). */
function lowerBoundMutatingCall(
  stmt: LetStmt,
  env: Env,
  aggsByName: Map<string, Aggregate>,
  repoForAgg: Map<string, string>,
): LoweredWorkflowStmt | undefined {
  const expr = stmt.expr;
  if (!expr || !isPostfixChain(expr) || expr.suffixes.length !== 1) return undefined;
  const suffix = expr.suffixes[0]!;
  if (!isMemberSuffix(suffix) || !suffix.call || !isNameRef(expr.head)) return undefined;
  const target = irNameOf(env, expr.head.name);
  const op = suffix.member;
  const aggName = aggNameForLocal(env, target);
  const agg = aggName ? aggsByName.get(aggName) : undefined;
  if (!aggName || !agg?.members.some((m) => isOperation(m) && m.name === op)) return undefined;
  const lowered = lowerExpr(expr, env);
  if (lowered.kind !== "method-call") return undefined;
  const type = stmt.type ? lowerType(stmt.type, env) : passType(expr, env);
  const errorVariants =
    type.kind === "union"
      ? type.variants.map(variantTag).filter((tag) => isErrorVariantTag(tag, env))
      : [];
  const save = {
    name: target,
    aggName,
    repoName: repoForAgg.get(aggName) ?? repositoryName(aggName),
  };
  const resultGuard = errorVariants.length > 0 ? { saves: [save], errorVariants } : undefined;
  return {
    stmt: {
      kind: "op-call",
      target,
      ...writtenOf(env, target),
      aggName,
      op,
      args: lowered.args,
      result: { name: stmt.name, type, errorVariants },
    },
    envAfter: withLocal(env, stmt.name, "let", type, resultGuard ? { resultGuard } : {}),
  };
}

/** `n.patch(cmd)` on an aggregate with no `patch` member of its own. */
function rowPatchStmt(
  aggName: string | undefined,
  args: ExprIR[],
  env: Env,
): ReturnType<typeof rowPatchCall> {
  const agg = aggName ? findEntityByName(env, aggName) : undefined;
  if (!aggName || !agg || !isAggregate(agg)) return undefined;
  if (agg.members.some((m) => (isOperation(m) || isFunctionDecl(m)) && m.name === "patch")) {
    return undefined;
  }
  const [cmd] = args;
  const type = cmd?.kind === "ref" && cmd.type?.kind === "entity" ? cmd.type : undefined;
  const decl =
    type && type.declKind === "command"
      ? findPayloadByName(homeEnv(env, type), type.name)
      : undefined;
  if (!decl) return undefined;
  const record: PayloadIR = {
    name: decl.name,
    kind: "command",
    fields: decl.fields.map((f) => ({ name: f.name, type: lowerType(f.type, env) })),
  } as PayloadIR;
  return rowPatchCall(aggName, args, record, (name) =>
    aggregateChainProperty(agg, name) ? UNTYPED : undefined,
  );
}

/** `rowPatchCall` asks only whether the aggregate has the field. */
const UNTYPED: TypeIR = { kind: "primitive", name: "string" };

/** Look up the let-binding's bound aggregate name from its local
 *  type.  Returns undefined when the binding doesn't resolve to an
 *  entity. */
function aggNameForLocal(env: Env, name: string): string | undefined {
  const local = env.locals.get(name);
  if (!local) return undefined;
  // Unwrap optional/array wrappers: a CUSTOM-find repo-let binds the find's
  // declared return type (`byLabel(): Item?` → `optional<Item>`), but the
  // with-chain unwraps the `{:ok, i}` so the body receiver is the bare
  // aggregate.  Without unwrapping, `i.markFound()` resolves to "Unknown" and
  // the op-call emits a call to a non-existent `mark_found_unknown` context fn
  // (`get` already binds a bare entity, so only custom finds were affected).
  let t: TypeIR = local.type;
  while (t.kind === "optional" || t.kind === "array") {
    t = t.kind === "optional" ? t.inner : t.element;
  }
  return t.kind === "entity" ? t.name : undefined;
}

interface FactoryMatch {
  aggName: string;
  fields: { name: string; value: Expression }[];
}

function matchFactoryCall(
  expr: Expression | undefined,
  aggsByName: Map<string, Aggregate>,
): FactoryMatch | undefined {
  if (!expr || !isPostfixChain(expr)) return undefined;
  // Factory shape: `<NameRef>.create(…)` — exactly one MemberSuffix with
  // member==="create" and a call payload.
  if (expr.suffixes.length !== 1) return undefined;
  const s = expr.suffixes[0]!;
  if (!isMemberSuffix(s) || !s.call) return undefined;
  const recv = expr.head;
  if (!isNameRef(recv)) return undefined;
  const agg = aggsByName.get(recv.name);
  if (!agg || !isFactoryMember(agg, s.member)) return undefined;
  // The positional and named shapes both mean one record keyed by field name
  // (`language/factory-call.ts`).  The retired record form and an argument
  // list that maps onto no record are refused at phase ④
  // (`loom.create-record-form` / `loom.create-args`); they fall through to
  // the generic `let` here.
  const fields = factoryRecordFields(agg, s.args, s.member);
  return fields ? { aggName: recv.name, fields } : undefined;
}

/** Lower a structural `LoadPath` AST node (`lines[].product`) to its
 *  candidate-rooted segment list (a leading `this` is already stripped by the
 *  grammar) — the workflow-side twin of `lowerLoadPath` in lower.ts. */
function loadPathSegments(p: LoadPath): LoadSegmentIR[] {
  return p.segments.map((seg) => ({ name: seg.name, collection: !!seg.collection }));
}

/** A readable, deterministic suffix rendering an anonymous retrieval's
 *  `sort:` / `loads:` shaping — folded into the synthetic retrieval name so
 *  distinct shapes over one criterion get distinct retrievals while identical
 *  shapes dedupe.  Readable ON PURPOSE (S8, `generated-code-ddd-review-2026-07`):
 *  this name becomes a PUBLIC domain-surface method on every backend
 *  (`findActiveNamedBySequenceDesc` on Hono, the `…Spec` in the .NET
 *  Domain namespace, the snake_cased Phoenix context fn), so the previous
 *  structural hash (`Shaped1g7wy98`) leaked compiler internals into the
 *  ubiquitous language.  The rendering is a canonical function of the shape
 *  content — sort terms as `By<Path><Asc|Desc>` joined with `Then`, load
 *  paths as `Loading<Path>` joined with `And` — so the
 *  distinct-shapes-stay-distinct / identical-shapes-dedupe property the hash
 *  provided is preserved (enrichment's dedup-by-name in
 *  `synthesizeFindAllRetrievals` is untouched). */
function shapeSuffix(sort: SortTermIR[], loads: LoadSegmentIR[][]): string {
  const pathName = (segs: readonly LoadSegmentIR[]): string =>
    segs.map((s) => upperFirst(s.name)).join("");
  const sortPart =
    sort.length > 0
      ? `By${sort
          .map((t) => `${pathName(t.path)}${t.direction === "desc" ? "Desc" : "Asc"}`)
          .join("Then")}`
      : "";
  const loadsPart = loads.length > 0 ? `Loading${loads.map(pathName).join("And")}` : "";
  return `${sortPart}${loadsPart}`;
}

/** `<Workflow>.instances()` / `<Workflow>.instance(key)`, where the head names
 *  a workflow of the enclosing context. */
function matchInstanceRead(
  expr: Expression | undefined,
  at: AstNode,
): { workflowName: string; key?: Expression } | undefined {
  if (!expr || !isPostfixChain(expr) || expr.suffixes.length !== 1) return undefined;
  const s = expr.suffixes[0]!;
  if (!isMemberSuffix(s) || !s.call || !isNameRef(expr.head)) return undefined;
  if (s.member !== "instances" && s.member !== "instance") return undefined;
  const ctx = AstUtils.getContainerOfType(at, isBoundedContext);
  const head = expr.head.name;
  if (!ctx?.members.some((m) => isWorkflow(m) && m.name === head)) return undefined;
  // `instances()` takes no key and `instance(k)` exactly one; any other arity
  // is not an instance read.
  const args = s.args ?? [];
  if (s.member === "instances") return args.length === 0 ? { workflowName: head } : undefined;
  const key = args.length === 1 ? args[0]?.value : undefined;
  return key ? { workflowName: head, key } : undefined;
}

/** `P.all()` / `P.get(k)` over a projection declared in the statement's
 *  context, or `P(args).all()` over a parameterised one.  `all()` takes no
 *  argument and `get(k)` exactly one; any other arity is not a projection
 *  read. */
function matchProjectionRead(
  expr: Expression | undefined,
  at: AstNode,
): { projectionName: string; key?: Expression; args?: Expression[]; single?: true } | undefined {
  if (!expr || !isPostfixChain(expr) || !isNameRef(expr.head)) return undefined;
  const ctx = AstUtils.getContainerOfType(at, isBoundedContext);
  const head = expr.head.name;
  const proj = ctx?.members.find((m) => isProjection(m) && m.name === head);
  if (!proj) return undefined;
  if (expr.suffixes.length === 2) {
    const [call, read] = expr.suffixes;
    if (!isCallSuffix(call!) || !isMemberSuffix(read!) || !read.call) return undefined;
    if ((read.member !== "all" && read.member !== "get") || (read.args ?? []).length !== 0)
      return undefined;
    return {
      projectionName: head,
      args: boundArgs(call).map((a) => a.value),
      ...(read.member === "get" ? { single: true as const } : {}),
    };
  }
  if (expr.suffixes.length !== 1) return undefined;
  const s = expr.suffixes[0]!;
  if (!isMemberSuffix(s) || !s.call) return undefined;
  if (s.member !== "all" && s.member !== "get") return undefined;
  const args = s.args ?? [];
  if (s.member === "all") return args.length === 0 ? { projectionName: head } : undefined;
  // `P.get()` — the one row of a whole-table aggregation.
  if (args.length === 0) return { projectionName: head, single: true };
  const key = args.length === 1 ? args[0]?.value : undefined;
  return key ? { projectionName: head, key } : undefined;
}
