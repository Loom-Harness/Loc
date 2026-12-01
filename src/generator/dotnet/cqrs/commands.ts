import {
  destroyVersionCheck,
  operationVersionCheck,
  readsIfMatch,
} from "../../../ir/enrich/version-check.js";
import { destroyLadder, ladderGates, operationLadder } from "../../../ir/plan/gate-ladder.js";
import { rowScopeWriteGuard } from "../../../ir/plan/row-scope.js";
import { unionInstanceName } from "../../../ir/stdlib/unions.js";
import type {
  AggregateIR,
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  OperationIR,
} from "../../../ir/types/loom-ir.js";
import { canonicalCreate, canonicalDestroy } from "../../../ir/util/canonical-lifecycle.js";
import { disallowedDetail } from "../../../ir/util/denial-detail.js";
import { isMergePatchUpdate, mergePatchFields } from "../../../ir/util/merge-patch.js";
import {
  lifecycleGates,
  lifecycleGatesUseCurrentUser,
  maskWritePresenceParam,
  operationBodyUsesCurrentUser,
  operationGates,
  operationGatesUseCurrentUser,
  type RequiresStmtIR,
} from "../../../ir/util/op-gates.js";
import { plural } from "../../../util/naming.js";
import { ROW_VERSION_PASCAL } from "../../../util/row-version.js";
import { renderDotnetLogCall } from "../../_obs/render-dotnet.js";
import { unionMembers } from "../../_payload/union-wire.js";
import { DOMAIN_NAMES } from "../../_symbols/plan.js";
import { CS_NAME } from "../cs-symbols.js";
import {
  maskNamer,
  projectEntityArgs,
  projectEntityExpr,
  projectToResponse,
  wireType,
} from "../dto-mapping.js";
import { IF_MATCH_EXPECTED_VERSION_CS } from "../emit/version-check-cs.js";
import { renderCommand, renderCommandHandler } from "../emit.js";
import {
  collectCsExprUsings,
  csExistsReadDeps,
  renderCsExpr,
  renderCsType,
} from "../render-expr.js";
import { renderCreateValidator, renderOperationValidator } from "../validator-emit.js";
import { csNotFoundException, csSentence } from "../wire-policy-cs.js";

/** The principal local the hoisted `requires` gates read; bound once, ahead of
 *  both rungs of the gate ladder. */
function principalBind(op: AggregateIR["operations"][number]): string {
  return operationGatesUseCurrentUser(op) ? "        var currentUser = _currentUser.User;\n" : "";
}

/** The value a command handler passes for parameter `name`: the command's,
 *  or, on a merge-patch update (RS-47), the stored value when the body left
 *  the key out.  A post-load gate reads the same value the call passes. */
function opArgExpr(op: AggregateIR["operations"][number], name: string): string {
  const prop = DOMAIN_NAMES.csharp.prop(name);
  return isMergePatchUpdate(op)
    ? `(command.PatchedKeys.Contains(${JSON.stringify(name)}) ? command.${prop} : aggregate.${prop})`
    : `command.${prop}`;
}

/** The hoisted authorization gate — the leading run of `requires` statements,
 *  evaluated by the command HANDLER rather than the aggregate (op-gates.ts), in
 *  the gate-ladder order (`ir/plan/gate-ladder.ts`): the gates that read no row
 *  run before the load (403 for a missing id, a stale `If-Match` and a
 *  wrong-state row alike), the row-reading ones right after it and before the
 *  `when` state gate (403 precedes 409).  Operation params are not locals here
 *  — they ride the command record, which is where the call reads them from. */
function requiresGate(
  op: AggregateIR["operations"][number],
  which: "row-free" | "row-reading",
): string {
  // The gate ladder (`ir/plan/gate-ladder.ts`): a gate that reads no row runs
  // before the load, one that reads the row after it.
  const gates = ladderGates(
    operationLadder(op, { readsIfMatch: false }),
    which === "row-reading" ? "row-requires" : "requires",
  );
  if (gates.length === 0) return "";
  // Bind the principal to a local rather than rendering the accessor inline, so
  // the emitted guard text is IDENTICAL to the one the aggregate used to carry
  // — the hoist changes where the check runs, not what it reads.  The handler
  // binds it once (`principalBind`) ahead of both rungs.
  return gates
    .map((g) => {
      const pred = renderCsExpr(g.expr, {
        thisName: "aggregate",
        paramExpr: (name) =>
          op.params.some((q) => q.name === name) ? opArgExpr(op, name) : undefined,
      });
      // A merge-patch update's mask write gate runs only when the body
      // carries the masked key (an absent key keeps the stored value).
      const present = maskWritePresenceParam(op, g);
      const cond = present
        ? `command.PatchedKeys.Contains(${JSON.stringify(present)}) && !(${pred})`
        : `!(${pred})`;
      return `        if (${cond}) throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(
        `Forbidden: ${g.source}`,
      )});\n`;
    })
    .join("");
}

/**
 * The canonical `create` / `destroy` authorization gate, rendered into the
 * command HANDLER — .NET's controller is a thin Mediator dispatch, so the
 * handler is the first place holding both the principal
 * (`ICurrentUserAccessor`) and, for a destroy, the loaded aggregate.  Denial
 * throws `ForbiddenException`, which `DomainExceptionFilter` maps to the 403
 * ProblemDetails `errorStatuses(<kind>, true)` declares.
 *
 * `thisName` is undefined for a create (there is no instance yet — the guard
 * reads the principal only) and the loaded local for a destroy.
 */
function lifecycleGate(
  action: OperationIR | null | undefined,
  /** Project root namespace — the gate's `ICurrentUserAccessor` lives in
   *  `<ns>.Auth`. */
  ns: string,
  thisName?: string,
  /** The gates to render (default: every lifecycle gate of `action`), and
   *  whether to bind `currentUser` ahead of them (default: when any gate of
   *  `action` reads it). */
  opts: { gates?: readonly RequiresStmtIR[]; bindUser?: boolean } = {},
): { readonly body: string; readonly deps: DepList; readonly usings: string[] } {
  const gates = opts.gates ?? lifecycleGates(action);
  const usesUser = lifecycleGatesUseCurrentUser(action);
  if (gates.length === 0) {
    return {
      body: opts.bindUser && usesUser ? "        var currentUser = _currentUser.User;\n" : "",
      deps: [],
      usings: [],
    };
  }
  // A create gate's parameters are the create-input fields the command
  // carries (`loom.lifecycle-guard-unreadable` admits no other).
  const params = new Set((action?.params ?? []).map((p) => p.name));
  const usings = new Set<string>();
  for (const g of gates) collectCsExprUsings(g.expr, usings, ns);
  // `ICurrentUserAccessor` lives in `<ns>.Auth`, which the base handler usings
  // do NOT carry — the operation handler adds it the same way.  Without it the
  // emitted handler is CS0246, which no tsc-level test can see.
  if (usesUser) usings.add(`${ns}.Auth`);
  const bind =
    (opts.bindUser ?? usesUser) && usesUser ? "        var currentUser = _currentUser.User;\n" : "";
  const body =
    bind +
    gates
      .map(
        (g) =>
          `        if (!(${renderCsExpr(g.expr, {
            thisName: thisName ?? "this",
            paramExpr: (name) =>
              params.has(name) ? `command.${DOMAIN_NAMES.csharp.prop(name)}` : undefined,
          })}))\n` +
          `        {\n` +
          `            throw new ${CS_NAME.ForbiddenException}(${JSON.stringify(`Forbidden: ${g.source}`)});\n` +
          `        }\n`,
      )
      .join("");
  return {
    body,
    // Only a principal-reading gate needs the accessor injected; a row-only
    // gate reads the local the handler already loaded.
    deps: [
      ...(usesUser ? [{ type: "ICurrentUserAccessor", field: "_currentUser" }] : []),
      ...csExistsReadDeps(gates.map((g) => g.expr)),
    ],
    usings: [...usings],
  };
}

type DepList = readonly { readonly type: string; readonly field: string }[];

/** The `when` canCommand gate (criterion.md use site 2): evaluate the
 *  predicate against the loaded aggregate before the body runs; false →
 *  DisallowedException, which DomainExceptionFilter maps to a 409
 *  ProblemDetails ("Disallowed").  Empty string when the op has no gate. */
function whenGate(agg: AggregateIR, op: AggregateIR["operations"][number]): string {
  if (!op.when) return "";
  const pred = renderCsExpr(op.when, { thisName: "aggregate" });
  return `        if (!(${pred})) throw new ${CS_NAME.DisallowedException}(${JSON.stringify(disallowedDetail(op.name, agg.name))});\n`;
}

/** Namespaces the gates rendered INTO the handler body reach into — the `when`
 *  state gate and the hoisted `requires` gates both render arbitrary predicate
 *  expressions here, and nothing else scans them, so `when this.code.matches(…)`
 *  emitted `Regex.IsMatch` with no `using System.Text.RegularExpressions`
 *  (CS0103 — audit A17).  `lifecycleGate` already does the same for create /
 *  destroy. */
function gateUsings(op: AggregateIR["operations"][number], ns: string): string[] {
  const usings = new Set<string>();
  if (op.when) collectCsExprUsings(op.when, usings, ns);
  for (const g of operationGates(op)) collectCsExprUsings(g.expr, usings, ns);
  return [...usings];
}

// ---------------------------------------------------------------------------
// Create command + handler
// ---------------------------------------------------------------------------

/** The repo method a MUTATION command handler loads through: `GetByIdForWriteAsync`
 *  when the aggregate's write scope is narrower than its read scope
 *  (authorization), else the ordinary `GetByIdAsync` (byte-
 *  identical).  Query (read) handlers always use `GetByIdAsync`. */
function writeCmdLoad(agg: AggregateIR): string {
  return rowScopeWriteGuard(agg) ? "GetByIdForWriteAsync" : "GetByIdAsync";
}

export function emitCreateCommandAndHandler(
  agg: AggregateIR,
  requiredFields: AggregateIR["fields"],
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
  /** Emit the FluentValidation create-validator (built from invariants over
   *  the field set).  Skipped for event-sourced aggregates, whose create
   *  input is the command's params (not the field set) and whose invariants
   *  are enforced on the fold.  Defaults true.  `auditCtx` is supplied when the
   *  create action is `audited` — it carries the enclosing context for the wire
   *  projection. */
  opts?: {
    emitValidator?: boolean;
    idClass?: string;
    auditCtx?: EnrichedBoundedContextIR;
  },
): void {
  const emitValidator = opts?.emitValidator ?? true;
  const idClass = opts?.idClass ?? `${agg.name}Id`;
  out.set(
    `Application/${aggFolder}/Commands/Create${agg.name}Command.cs`,
    renderCommand({
      ns,
      aggName: agg.name,
      commandName: `Create${agg.name}Command`,
      commandParams: requiredFields
        .map((f) => `${renderCsType(f.type)} ${DOMAIN_NAMES.csharp.prop(f.name)}`)
        .join(", "),
      returnType: idClass,
    }),
  );
  // Audited create (lifecycle parity with the per-op path): the row is STAGED
  // onto the request-scoped unit of work (IAuditWriter.Stage → AppDbContext.Add)
  // BEFORE the aggregate save, so the single `_repo.SaveAsync` flushes the audit
  // row in the SAME transaction.  Asymmetry: `Before` is the JSON null literal
  // ("null"), `After` is the freshly-created wire snapshot, keyed by the
  // generated id; actor + correlation/scope/parent ids come from RequestContext.
  const auditCreate = !!opts?.auditCtx;
  const createAfterExpr = auditCreate
    ? projectEntityExpr("aggregate", agg as EnrichedAggregateIR, opts!.auditCtx!, {
        unmasked: true,
      })
    : "";
  const createAuditStage = auditCreate
    ? `        _audit.Stage(new AuditRecord\n` +
      `        {\n` +
      `            AuditId = Guid.NewGuid().ToString(),\n` +
      `            OperationId = ${JSON.stringify(`create${agg.name}`)},\n` +
      `            Action = "create",\n` +
      `            TargetType = ${JSON.stringify(agg.name)},\n` +
      `            TargetId = aggregate.Id.Value.ToString(),\n` +
      `            Actor = ${CS_NAME.RequestContext}.Current?.PrincipalJson(),\n` +
      `            Before = null,\n` +
      `            After = System.Text.Json.JsonSerializer.SerializeToNode(${createAfterExpr}),\n` +
      `            At = ${CS_NAME.DateTime}.UtcNow,\n` +
      `            Status = "ok",\n` +
      `            CorrelationId = ${CS_NAME.RequestContext}.Current?.CorrelationId,\n` +
      `            ScopeId = ${CS_NAME.RequestContext}.Current?.ScopeId,\n` +
      `            ParentId = ${CS_NAME.RequestContext}.Current?.ParentId,\n` +
      `        });\n` +
      `        ${renderDotnetLogCall("auditRecorded", [
        { name: "action", valueExpr: `"create"` },
        { name: "target", valueExpr: JSON.stringify(agg.name) },
        { name: "actor", valueExpr: `${CS_NAME.RequestContext}.Current?.PrincipalJson()` },
      ])}\n`
    : "";
  const createAuditDeps = auditCreate
    ? [
        { type: "IAuditWriter", field: "_audit" },
        { type: `ILogger<Create${agg.name}Handler>`, field: "_log" },
      ]
    : [];
  // The canonical create's authorization gate (no receiver — the guard reads
  // the principal only, there being no instance yet).
  const createGate = lifecycleGate(canonicalCreate(agg), ns);
  // `Domain.Common` is already in the base handler usings — don't repeat it
  // here (CS0105 duplicate-using is an error under /warnaserror).
  const createAuditUsings = auditCreate
    ? [
        `${ns}.Application.Common`,
        `${ns}.Application.${plural(agg.name)}.Responses`,
        `${ns}.Infrastructure.Persistence`,
        `Microsoft.Extensions.Logging`,
      ]
    : [];
  out.set(
    `Application/${aggFolder}/Commands/Create${agg.name}Handler.cs`,
    renderCommandHandler({
      ns,
      aggName: agg.name,
      handlerName: `Create${agg.name}Handler`,
      commandName: `Create${agg.name}Command`,
      returnType: idClass,
      extraDeps: [...createAuditDeps, ...createGate.deps],
      extraUsings: [...createAuditUsings, ...createGate.usings],
      body:
        // The gate runs BEFORE the factory: a denied create constructs nothing
        // and stages no audit row.
        createGate.body +
        // NAMED arguments, not positional: the factory trails its defaultable
        // parameters (C# CS1737 requires optional params last), so its
        // signature order does not match the declared field order this list is
        // in.  Naming them decouples the two — and a create factory is exactly
        // the call site where positional args read worst.
        `        var aggregate = ${agg.name}.Create(${requiredFields
          .map(
            (f) =>
              `${DOMAIN_NAMES.csharp.binding(f.name)}: command.${DOMAIN_NAMES.csharp.prop(f.name)}`,
          )
          .join(", ")});\n` +
        createAuditStage +
        `        await _repo.SaveAsync(aggregate, cancellationToken);\n` +
        `        return aggregate.Id;\n`,
    }),
  );
  // FluentValidation rules — emitted only when at least one
  // wire-translatable invariant exists for this command.  See
  // `validator-emit.ts` for the classification + chain emission.
  if (emitValidator) {
    const validator = renderCreateValidator(agg, ns);
    if (validator.content) {
      out.set(
        `Application/${aggFolder}/Commands/Create${agg.name}CommandValidator.cs`,
        validator.content,
      );
    }
  }
}

/** The `if-match` precondition of a `versioned` row's DELETE: the client's tag
 *  (parsed once at the HTTP edge into `RequestContext.ExpectedVersion`) must
 *  equal the loaded row's version; with no tag the loaded version stands.  A
 *  stale tag throws the exception a stale save throws, so the same filter arm
 *  answers 409. */
function destroyIfMatchCheck(agg: AggregateIR, usingDapper?: boolean): string {
  const check = destroyVersionCheck(agg);
  if (!readsIfMatch(check)) return "";
  // A save-time precondition compares the tag against the stored row inside the
  // DELETE itself, so no in-memory comparison runs here.
  if (check.checksVersion !== "none" && check.guard === "save-precondition") return "";
  const stale = usingDapper
    ? `new ConcurrencyConflictException(${JSON.stringify(agg.name)}, aggregate.Id.Value)`
    : `new Microsoft.EntityFrameworkCore.DbUpdateConcurrencyException(${csSentence("version-conflict", `${agg.name} {aggregate.Id.Value}`)})`;
  return (
    `        if (${IF_MATCH_EXPECTED_VERSION_CS} is int __ifMatch && __ifMatch != aggregate.${ROW_VERSION_PASCAL})\n` +
    `            throw ${stale};\n`
  );
}

/** The arguments of the destroy handler's `DeleteAsync` after the aggregate:
 *  the client's `If-Match` when a save-time precondition compares a `token`
 *  field against the stored row, else the cancellation token alone. */
function destroyDeleteArgs(agg: AggregateIR): string {
  const check = destroyVersionCheck(agg);
  return check.checksVersion !== "none" && check.guard === "save-precondition"
    ? `${IF_MATCH_EXPECTED_VERSION_CS}, cancellationToken`
    : "cancellationToken";
}

/** Canonical hard-delete: `Destroy<Agg>Command(<Agg>Id Id)` + handler that
 * loads (404 if absent), then hard-deletes via the repo.  Mirrors the
 * operation-handler load→act→return shape; crudish's destroy is empty-bodied
 * so there's no domain `destroy()` method to invoke. */
export function emitDestroyCommandAndHandler(
  agg: AggregateIR,
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
  idClass: string = `${agg.name}Id`,
  /** Supplied when the destroy action is `audited` — carries the enclosing
   *  context for the before-snapshot wire projection. */
  auditCtx?: EnrichedBoundedContextIR,
  /** `persistence: dapper` — names the stale-version exception the repository's
   *  own guarded save throws, so the DELETE precondition answers the same 409. */
  usingDapper?: boolean,
): void {
  out.set(
    `Application/${aggFolder}/Commands/Destroy${agg.name}Command.cs`,
    renderCommand({
      ns,
      aggName: agg.name,
      commandName: `Destroy${agg.name}Command`,
      commandParams: `${idClass} Id`,
    }),
  );
  // Audited destroy (lifecycle parity with the per-op path): snapshot the
  // loaded wire shape, STAGE the audit row, THEN hard-delete — the single
  // `_repo.DeleteAsync` SaveChangesAsync flushes the audit insert + the delete
  // in ONE transaction (a failed delete rolls back the spurious record).
  // Asymmetry: `Before` is the last wire snapshot, `After` is the JSON null
  // literal ("null"); actor + correlation/scope/parent ids from RequestContext.
  const auditDestroy = !!auditCtx;
  const destroyBeforeExpr = auditDestroy
    ? projectEntityExpr("aggregate", agg as EnrichedAggregateIR, auditCtx, { unmasked: true })
    : "";
  const destroyAuditStage = auditDestroy
    ? `        _audit.Stage(new AuditRecord\n` +
      `        {\n` +
      `            AuditId = Guid.NewGuid().ToString(),\n` +
      `            OperationId = ${JSON.stringify(`destroy${agg.name}`)},\n` +
      `            Action = "destroy",\n` +
      `            TargetType = ${JSON.stringify(agg.name)},\n` +
      `            TargetId = command.Id.Value.ToString(),\n` +
      `            Actor = ${CS_NAME.RequestContext}.Current?.PrincipalJson(),\n` +
      `            Before = System.Text.Json.JsonSerializer.SerializeToNode(${destroyBeforeExpr}),\n` +
      `            After = null,\n` +
      `            At = ${CS_NAME.DateTime}.UtcNow,\n` +
      `            Status = "ok",\n` +
      `            CorrelationId = ${CS_NAME.RequestContext}.Current?.CorrelationId,\n` +
      `            ScopeId = ${CS_NAME.RequestContext}.Current?.ScopeId,\n` +
      `            ParentId = ${CS_NAME.RequestContext}.Current?.ParentId,\n` +
      `        });\n` +
      `        ${renderDotnetLogCall("auditRecorded", [
        { name: "action", valueExpr: `"destroy"` },
        { name: "target", valueExpr: JSON.stringify(agg.name) },
        { name: "actor", valueExpr: `${CS_NAME.RequestContext}.Current?.PrincipalJson()` },
      ])}\n`
    : "";
  const destroyAuditDeps = auditDestroy
    ? [
        { type: "IAuditWriter", field: "_audit" },
        { type: `ILogger<Destroy${agg.name}Handler>`, field: "_log" },
      ]
    : [];
  // `Domain.Common` is already in the base handler usings — don't repeat it
  // here (CS0105 duplicate-using is an error under /warnaserror).
  // The canonical destroy's gates in ladder order (`destroyLadder`): one that
  // reads no row refuses before the load, so a missing id answers the refused
  // caller's 403; one that reads the row runs against the loaded aggregate.
  const destroyGate = lifecycleGate(canonicalDestroy(agg), ns, "aggregate");
  const destroySteps = destroyLadder(canonicalDestroy(agg), { readsIfMatch: false });
  const destroyPre = lifecycleGate(canonicalDestroy(agg), ns, undefined, {
    gates: ladderGates(destroySteps, "requires"),
    bindUser: true,
  });
  const destroyPost = lifecycleGate(canonicalDestroy(agg), ns, "aggregate", {
    gates: ladderGates(destroySteps, "row-requires"),
    bindUser: false,
  });
  const destroyAuditUsings = auditDestroy
    ? [
        `${ns}.Application.Common`,
        `${ns}.Application.${plural(agg.name)}.Responses`,
        `${ns}.Infrastructure.Persistence`,
        `Microsoft.Extensions.Logging`,
      ]
    : [];
  out.set(
    `Application/${aggFolder}/Commands/Destroy${agg.name}Handler.cs`,
    renderCommandHandler({
      ns,
      aggName: agg.name,
      handlerName: `Destroy${agg.name}Handler`,
      commandName: `Destroy${agg.name}Command`,
      extraDeps: [...destroyAuditDeps, ...destroyGate.deps],
      extraUsings: [...destroyAuditUsings, ...destroyGate.usings],
      body:
        destroyPre.body +
        `        var aggregate = await _repo.${writeCmdLoad(agg)}(command.Id, cancellationToken)\n` +
        `            ?? throw ${csNotFoundException(null, `${agg.name} {command.Id}`)};\n` +
        // Every gate runs BEFORE the audit stage AND the delete: a gate below
        // `DeleteAsync` would deny a delete that already happened.
        destroyPost.body +
        destroyIfMatchCheck(agg, usingDapper) +
        destroyAuditStage +
        `        await _repo.DeleteAsync(aggregate, ${destroyDeleteArgs(agg)});\n` +
        `        return Unit.Value;\n`,
    }),
  );
}

// ---------------------------------------------------------------------------
// One command + handler per public operation
// ---------------------------------------------------------------------------

export function emitOperationCommandsAndHandlers(
  agg: AggregateIR,
  ctx: EnrichedBoundedContextIR,
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
  idClass: string = `${agg.name}Id`,
): void {
  for (const op of agg.operations.filter((o) => o.visibility === "public")) {
    emitOperationCommandAndHandler(agg, op, ctx, ns, aggFolder, out, idClass);
  }
}

/** The per-OPERATION slice of the loop above (F5d decomposition): every
 *  artifact one public mutation operation produces — command, optional
 *  FluentValidation validator, Mediator handler, and (extern ops) the
 *  user-implementable interface + dev stub.  `emitOperationCommandsAndHandlers`
 *  delegates here per op; the cqrs StyleAdapter's `emitHandlerOrService(op)`
 *  calls it directly for one op. */
export function emitOperationCommandAndHandler(
  agg: AggregateIR,
  op: AggregateIR["operations"][number],
  ctx: EnrichedBoundedContextIR,
  ns: string,
  aggFolder: string,
  out: Map<string, string>,
  idClass: string = `${agg.name}Id`,
): void {
  {
    // A merge-patch update (RS-47) also carries the keys its body held; the
    // handler passes the stored value for every other one.
    const patch = mergePatchFields(op);
    const params = [
      `${idClass} Id`,
      ...op.params.map((p) => `${renderCsType(p.type)} ${DOMAIN_NAMES.csharp.prop(p.name)}`),
      ...(patch ? ["IReadOnlySet<string> PatchedKeys"] : []),
    ].join(", ");
    // Exception-less return-typed op (exception-less.md): the command carries
    // the Domain union as its result (`ICommand<Union>`), the handler returns it
    // (the aggregate method produces the tagged value), and the controller maps
    // it to HTTP.  `null` ⇒ a plain void mutation command.
    const returnUnion =
      op.returnType?.kind === "union" ? unionInstanceName(op.returnType.variants) : undefined;
    // A SCALAR return (`operation describe(): string` — non-void, non-`or`-union,
    // BUG-003): the command carries the value's WIRE type as its result
    // (`ICommand<string>` etc.), the handler projects the domain value to wire
    // and returns it, and the controller returns `Ok(result)` at 200.  A union
    // scalar-success arm serializes `v.Value` the same way (`wireType`), but here
    // the RAW value is returned, not a Union wrapper.  `undefined` for void ops.
    const scalarWireType =
      op.returnType && op.returnType.kind !== "union"
        ? wireType(op.returnType, ctx, "response")
        : undefined;
    // An entity return (`return this`) answers its `<Agg>Response`, which
    // lives in the aggregate's `Responses` namespace.
    const responseUsing =
      op.returnType?.kind === "entity" && !op.audited
        ? `${ns}.Application.${plural(agg.name)}.Responses`
        : undefined;
    out.set(
      `Application/${aggFolder}/Commands/${DOMAIN_NAMES.csharp.type(op.name)}Command.cs`,
      renderCommand({
        ns,
        aggName: agg.name,
        commandName: `${DOMAIN_NAMES.csharp.type(op.name)}Command`,
        commandParams: params,
        returnType: returnUnion ?? scalarWireType,
        extraUsings: returnUnion
          ? [`${ns}.Domain.${plural(agg.name)}`]
          : responseUsing
            ? [responseUsing]
            : undefined,
      }),
    );
    // Per-op FluentValidation rules from wire-translatable
    // preconditions.  Server-side `requires`, helper-fn calls,
    // and aggregate-state references stay in the domain layer
    // (the existing `Check<Op>` / `<Op>` body still asserts them).
    const opValidator = renderOperationValidator(agg, op, ns);
    if (opValidator.content) {
      out.set(
        `Application/${aggFolder}/Commands/${DOMAIN_NAMES.csharp.type(op.name)}CommandValidator.cs`,
        opValidator.content,
      );
    }
    // When the op body references `currentUser`, the aggregate
    // method's signature picks up a trailing `User currentUser`
    // parameter; the handler injects ICurrentUserAccessor and passes
    // its `User` into the call.  Any non-auth-aware op stays
    // untouched — no DI changes, no handler-ctor surface widening.
    const usesUser = operationBodyUsesCurrentUser(op);
    // The handler evaluates the gate, so it needs the accessor injected even
    // when the remaining body takes no principal.
    const gateUsesUser = operationGatesUseCurrentUser(op);
    const baseCallArgs = op.params.map((p) => opArgExpr(op, p.name));
    const callArgs = (usesUser ? [...baseCallArgs, "_currentUser.User"] : baseCallArgs).join(", ");
    const userExtraDeps = [
      ...(usesUser || gateUsesUser
        ? [{ type: "ICurrentUserAccessor", field: "_currentUser" }]
        : []),
      // The repositories an in-app `exists` in the gates reads through.
      ...csExistsReadDeps([op.when, ...operationGates(op).map((g) => g.expr)]),
    ];
    const userExtraUsings = [
      ...(usesUser || gateUsesUser ? [`${ns}.Auth`] : []),
      ...gateUsings(op, ns),
    ];
    // Extern (b): an `extern` op is now an ordinary aggregate method
    // (its body runs preconditions, calls the `<Op>Core` partial hook, and
    // re-asserts invariants — see `emit/entity.ts`), so it flows through the
    // SAME command-handler path below as any other op (`aggregate.<Op>(...)`).
    // No injected `I<Op><Agg>Handler`, no dev-stub, no dispatch dance.
    // Per-operation audit (audit-and-logging.md): an `audited` op records a
    // who/what/when + before/after wire snapshot.  The before/after are the
    // aggregate's wire projection either side of the mutation; the record is
    // STAGED onto the request-scoped unit of work (IAuditWriter.Stage → adds to
    // the same AppDbContext) so `_repo.SaveAsync` commits it in the SAME
    // transaction as the state change.  The actor (principal), correlation id,
    // and scope id are stamped from the ambient RequestContext (M3 consumer).
    const audited = op.audited;
    // The before/after snapshots are TWO projections rendered into ONE handler
    // body, so they must not reuse the same `is { } __maskUser…` pattern
    // variable — that is CS0128 on any aggregate carrying a `mask unless`
    // field.  One shared namer spans the whole method scope and hands each
    // wrap its own name (see `MaskNamer` in dto-mapping.ts).  This is also why
    // the two projections are rendered SEPARATELY rather than hoisted into one
    // shared string: an identical string emitted twice is exactly the duplicate
    // declaration, and the namer only helps if each wrap is rendered once.
    const maskNames = maskNamer();
    const auditBefore = audited
      ? `        var __before = System.Text.Json.JsonSerializer.SerializeToNode(${projectEntityExpr(
          "aggregate",
          agg as EnrichedAggregateIR,
          ctx,
          { maskNames, unmasked: true },
        )});\n`
      : "";
    const auditStage = audited
      ? `        var __after = System.Text.Json.JsonSerializer.SerializeToNode(${projectEntityExpr(
          "aggregate",
          agg as EnrichedAggregateIR,
          ctx,
          { maskNames, unmasked: true },
        )});\n` +
        `        _audit.Stage(new AuditRecord\n` +
        `        {\n` +
        `            AuditId = Guid.NewGuid().ToString(),\n` +
        `            OperationId = ${JSON.stringify(`${op.name}${agg.name}`)},\n` +
        `            Action = ${JSON.stringify(op.name)},\n` +
        `            TargetType = ${JSON.stringify(agg.name)},\n` +
        `            TargetId = command.Id.Value.ToString(),\n` +
        `            Actor = ${CS_NAME.RequestContext}.Current?.PrincipalJson(),\n` +
        `            Before = __before,\n` +
        `            After = __after,\n` +
        `            At = ${CS_NAME.DateTime}.UtcNow,\n` +
        `            Status = "ok",\n` +
        `            CorrelationId = ${CS_NAME.RequestContext}.Current?.CorrelationId,\n` +
        `            ScopeId = ${CS_NAME.RequestContext}.Current?.ScopeId,\n` +
        `            ParentId = ${CS_NAME.RequestContext}.Current?.ParentId,\n` +
        `        });\n` +
        `        ${renderDotnetLogCall("auditRecorded", [
          { name: "action", valueExpr: JSON.stringify(op.name) },
          { name: "target", valueExpr: JSON.stringify(agg.name) },
          { name: "actor", valueExpr: `${CS_NAME.RequestContext}.Current?.PrincipalJson()` },
        ])}\n`
      : "";
    const auditDeps = audited
      ? [
          { type: "IAuditWriter", field: "_audit" },
          { type: `ILogger<${DOMAIN_NAMES.csharp.type(op.name)}Handler>`, field: "_log" },
        ]
      : [];
    // `Domain.Common` is already in the base handler usings — don't repeat it
    // here (CS0105 duplicate-using is an error under /warnaserror).
    const auditUsings = audited
      ? [
          `${ns}.Application.Common`,
          `${ns}.Application.${plural(agg.name)}.Responses`,
          `${ns}.Infrastructure.Persistence`,
          `Microsoft.Extensions.Logging`,
        ]
      : [];
    // A return-typed op threads the union value: capture the method result,
    // save, then return it (the aggregate produces the tagged Domain union).
    const loadLine =
      principalBind(op) +
      requiresGate(op, "row-free") +
      `        var aggregate = await _repo.${writeCmdLoad(agg)}(command.Id, cancellationToken)\n` +
      `            ?? throw ${csNotFoundException(null, `${agg.name} {command.Id}`)};\n` +
      requiresGate(op, "row-reading") +
      whenGate(agg, op);
    // An error variant leaves no trace (D-FAILURE-MODEL): the handler returns
    // it before the audit row is staged and before the save, so the mutated
    // aggregate and its pending events are dropped with the unit of work.
    // The variant records are named from `global::` — an audited handler also
    // imports the same-named wire union from `Responses`, and a namespace
    // segment equal to the root (`Orders.Application.Orders`) would capture a
    // bare `Orders.Domain…`.
    const variants = op.returnType?.kind === "union" ? op.returnType.variants : [];
    const errorTags = unionMembers(variants, ctx)
      .filter((_, i) => {
        const v = variants[i]!;
        return v.kind === "entity" && v.declKind === "error";
      })
      .map((m) => m.tag);
    const errorGuard =
      returnUnion && errorTags.length > 0
        ? `        if (result is ${errorTags
            .map((t) => `global::${ns}.Domain.${plural(agg.name)}.${returnUnion}_${t}`)
            .join(" or ")}) return result;\n`
        : "";
    // The operation's own save is the one write path that reads the client's
    // `If-Match` (the `checksVersion` fact says `if-match`); every other save
    // checks the version its handle was loaded at.
    const saveArgs = readsIfMatch(operationVersionCheck(agg, op))
      ? `${IF_MATCH_EXPECTED_VERSION_CS}, cancellationToken`
      : "cancellationToken";
    // A success arm that is the aggregate itself (`return this`) is answered
    // as the aggregate's wire projection read AFTER the save, as a plain
    // `: Agg` return is; the domain method cannot project its own response.
    const hostTag = variants.some((v) => v.kind === "entity" && v.name === agg.name)
      ? unionMembers(variants, ctx).find((_, i) => {
          const v = variants[i]!;
          return v.kind === "entity" && v.name === agg.name;
        })?.tag
      : undefined;
    const hostArmProjection =
      returnUnion && hostTag
        ? (() => {
            const arm = `global::${ns}.Domain.${plural(agg.name)}.${returnUnion}_${hostTag}`;
            return `        if (result is ${arm}) result = new ${arm}(${projectEntityArgs("aggregate", agg as EnrichedAggregateIR, ctx, { unionVariant: true })});\n`;
          })()
        : "";
    // The projection constructs the contained parts' `<Part>Response` records,
    // which live in the aggregate's `Responses` namespace.  That namespace also
    // declares an application-side twin of the domain union, so it is imported
    // as one alias per part record rather than as a whole namespace (which
    // would make the handler's union return type ambiguous).
    const responsesNs = `global::${ns}.Application.${plural(agg.name)}.Responses`;
    const partResponseAliases = [
      ...new Set([...hostArmProjection.matchAll(/new (\w+Response)\(/g)].map((m) => m[1]!)),
    ].map((r) => `${r} = ${responsesNs}.${r}`);
    const handlerBody = returnUnion
      ? loadLine +
        auditBefore +
        `        var result = aggregate.${DOMAIN_NAMES.csharp.op(op.name)}(${callArgs});\n` +
        errorGuard +
        auditStage +
        `        await _repo.SaveAsync(aggregate, ${saveArgs});\n` +
        hostArmProjection +
        `        return result;\n`
      : scalarWireType
        ? // Scalar return (BUG-003): capture the domain value, save, then project
          // it to wire on the way out (`projectToResponse` handles money →
          // InvariantCulture string, datetime → ISO-8601, identity for the plain
          // scalars) so the handler's `<WireType>` result is returned, not Unit.
          loadLine +
          auditBefore +
          `        var result = aggregate.${DOMAIN_NAMES.csharp.op(op.name)}(${callArgs});\n` +
          auditStage +
          `        await _repo.SaveAsync(aggregate, ${saveArgs});\n` +
          `        return ${projectToResponse("result", op.returnType!, ctx)};\n`
        : loadLine +
          auditBefore +
          `        aggregate.${DOMAIN_NAMES.csharp.op(op.name)}(${callArgs});\n` +
          auditStage +
          `        await _repo.SaveAsync(aggregate, ${saveArgs});\n` +
          `        return Unit.Value;\n`;
    // An AUDITED returning op's handler imports `Application.<Agg>.Responses`
    // (for the `<Agg>Response.From(...)` before/after snapshots) beside
    // `Domain.<Agg>` — and the wire twin of the domain union carries the SAME
    // bare name (`intOrNotFound` in both namespaces), so the bare return type
    // is CS0104-ambiguous there.  Name the Domain union in full on that path
    // only; the unaudited handler has no `Responses` using and stays bare.
    const handlerReturnType =
      audited && returnUnion
        ? `${ns}.Domain.${plural(agg.name)}.${returnUnion}`
        : (returnUnion ?? scalarWireType);
    out.set(
      `Application/${aggFolder}/Commands/${DOMAIN_NAMES.csharp.type(op.name)}Handler.cs`,
      renderCommandHandler({
        ns,
        aggName: agg.name,
        handlerName: `${DOMAIN_NAMES.csharp.type(op.name)}Handler`,
        commandName: `${DOMAIN_NAMES.csharp.type(op.name)}Command`,
        returnType: handlerReturnType,
        extraDeps: [...userExtraDeps, ...auditDeps],
        extraUsings: [
          ...userExtraUsings,
          ...auditUsings,
          ...(responseUsing ? [responseUsing] : []),
          ...partResponseAliases,
        ],
        body: handlerBody,
      }),
    );
  }
}
