import { AstUtils } from "langium";
import { boundArgs } from "../../language/callee-params.js";
import { matchStmtHasElse } from "../../language/enum-match.js";
import {
  type FactoryCall,
  factoryRecordFields,
  observerAppendCallOf,
} from "../../language/factory-call.js";
import type {
  AssignOrCallStmt,
  EmitStmt,
  EventDecl,
  Expression,
  LValue,
  MatchExpr as MatchExprAst,
  Statement,
} from "../../language/generated/ast.js";
import {
  isAggregate,
  isAssignOrCallStmt,
  isBinaryChain,
  isBoundedContext,
  isEmitStmt,
  isEventDecl,
  isForStmt,
  isIfStmt,
  isLetStmt,
  isMatchExpr,
  isMatchStmt,
  isNameRef,
  isParenExpr,
  isPreconditionStmt,
  isProperty,
  isRequiresStmt,
  isReturnStmt,
  isWithStmt,
} from "../../language/generated/ast.js";
import { isPatchStmt } from "../../language/patch-stmt.js";
import { aggregateChainProperty } from "../../language/type-system.js";
import { upperFirst } from "../../util/naming.js";
import { findVerb } from "../resource-verbs.js";
import { typeKey, variantTag as unionVariantTag } from "../stdlib/unions.js";
import type { ExprIR, PathIR, ReturnVariantIR, StmtIR, TypeIR } from "../types/loom-ir.js";
import { isPartGet } from "../util/collection-op-site.js";
import { enumArms } from "./lower-enum-match.js";
import {
  ambientResourceKind,
  boundApiOf,
  isErrorVariantTag,
  lowerEmitFields,
  lowerExpr,
  lowerExprAsDeclared,
  lowerExprInContext,
  pageApiOpCall,
  pageRouteCall,
  passTargetSteps,
  passType,
  patchCallArgs,
  provSiteFor,
  retargetCallArgs,
} from "./lower-expr.js";
import {
  assignTarget,
  ownPartCall,
  partCallStatement,
  partReferencePath,
  walkedPartPath,
} from "./lower-part-write.js";
import {
  cstText,
  type Env,
  findDomainServiceByName,
  findFunctionInEnv,
  findOperationInEnv,
  isOkArm,
  lowerArmType,
  lowerType,
  matchedType,
  withLocal,
} from "./lower-types.js";
import { originFor } from "./origin.js";
import { lowerRuleMessage } from "./rule-message.js";

/** Lower a block of statements, threading the env so a `let` binds for the
 *  statements after it.  Used for match-arm / else bodies (Stage 2); the
 *  post-block env is discarded (a block scope doesn't leak outward). */
export function lowerStatements(stmts: readonly Statement[], env: Env): StmtIR[] {
  const out: StmtIR[] = [];
  let scope = env;
  for (const s of stmts) {
    const lowered = lowerBodyStatement(s, scope);
    out.push(...lowered.stmts);
    scope = lowered.envAfter;
  }
  return out;
}

/** Lower one statement of an operation body to the statements it stands for.
 *  A `with currentTenant = <tenant> { … }` block around emits (the one
 *  `with` an aggregate operation admits, `loom.with-operation`) stands for
 *  its emits, each raised in `<tenant>`: the block has no other effect in a
 *  domain method, which reads no repository and saves nothing.  Every other
 *  statement lowers to itself. */
export function lowerBodyStatement(stmt: Statement, env: Env): { stmts: StmtIR[]; envAfter: Env } {
  if (isPatchStmt(stmt)) return { stmts: lowerPatch(stmt, env), envAfter: env };
  if (isWithStmt(stmt) && stmt.provider === "currentTenant") {
    const inOrg = lowerExpr(stmt.value, env);
    const stmts = lowerStatements(stmt.body, env).map((s) =>
      s.kind === "emit" ? { ...s, inOrg } : s,
    );
    return { stmts, envAfter: env };
  }
  const lowered = lowerStatement(stmt, env);
  return { stmts: [lowered.stmt], envAfter: lowered.envAfter };
}

/** `patch(a, b)` is the assignments `a := a`, `b := b`; the operation's
 *  `patch` flag (`lowerOperation`) is what makes a request able to leave one
 *  out.  An argument the validator refuses (`loom.operation-patch`) lowers to
 *  nothing. */
function lowerPatch(stmt: AssignOrCallStmt, env: Env): StmtIR[] {
  const agg = AstUtils.getContainerOfType(stmt, isAggregate);
  return stmt.target.args.flatMap((arg): StmtIR[] => {
    const value = arg.value;
    if (!isNameRef(value)) return [];
    const field = agg && aggregateChainProperty(agg, value.name);
    if (!field) return [];
    const path: PathIR = { segments: [field.name] };
    const ir: StmtIR = {
      kind: "assign",
      target: path,
      value: lowerExpr(value, env),
      targetType: lowerType(field.type, env),
      prov: provSiteFor(path, value, stmt, env),
      origin: originFor(stmt),
    };
    return [ir];
  });
}

/** Lower one statement, then stamp its `.ddd` (or macro-call) origin onto
 *  the result — the single chokepoint every statement passes through,
 *  including nested statements reached via recursive `variant-match` /
 *  match-arm bodies (they recurse back through `lowerStatement`, not
 *  `lowerStatementInner`, so they get stamped too).  An already-set
 *  `origin` (none today, but future-proofed) wins over the derived one. */
/** The subject of an absence `match` read at the arm's variant: a ref or a
 *  member read retyped to `varType`, so reads through the binding see the
 *  narrowed (present) type. */
function narrowedSubject(subject: ExprIR, varType: TypeIR): ExprIR {
  if (subject.kind === "ref") return { ...subject, type: varType };
  if (subject.kind === "member") return { ...subject, memberType: varType };
  return subject;
}

export function lowerStatement(stmt: Statement, env: Env): { stmt: StmtIR; envAfter: Env } {
  const lowered = lowerStatementInner(stmt, env);
  return {
    ...lowered,
    stmt: { ...lowered.stmt, origin: lowered.stmt.origin ?? originFor(stmt) },
  };
}

function lowerStatementInner(stmt: Statement, env: Env): { stmt: StmtIR; envAfter: Env } {
  if (isPreconditionStmt(stmt)) {
    return {
      stmt: {
        kind: "precondition",
        expr: lowerExpr(stmt.expr, env),
        source: cstText(stmt.expr),
        message: lowerRuleMessage(stmt),
      },
      envAfter: env,
    };
  }
  if (isRequiresStmt(stmt)) {
    // `requires` lowers like `precondition` but with a different
    // statement kind so the renderer can throw a 403-mapping
    // exception instead of the 400-mapping DomainException.
    return {
      stmt: {
        kind: "requires",
        expr: lowerExpr(stmt.expr, env),
        source: cstText(stmt.expr),
      },
      envAfter: env,
    };
  }
  if (isLetStmt(stmt)) {
    // `let x: T = e` binds `T` and lowers `e` against it (a bare literal
    // promotes: `let z: long = 1`).
    const t = stmt.type ? lowerType(stmt.type, env) : passType(stmt.expr, env);
    const expr = stmt.type ? lowerExprAsDeclared(stmt.expr, t, env) : lowerExpr(stmt.expr, env);
    const partPath = isPartGet(expr) ? partReferencePath(expr, env) : undefined;
    const next = withLocal(env, stmt.name, "let", t, partPath ? { partPath } : undefined);
    return {
      stmt: { kind: "let", name: stmt.name, expr, type: t },
      envAfter: next,
    };
  }
  if (isForStmt(stmt)) {
    const iterable = lowerExpr(stmt.iterable, env);
    const list = passType(stmt.iterable, env);
    // `loom.for-not-list` refuses anything else.
    const elementType = list.kind === "array" ? list.element : list;
    const partPath = walkedPartPath(iterable, elementType, env);
    const row = withLocal(env, stmt.var, "let", elementType, partPath ? { partPath } : undefined);
    return {
      stmt: {
        kind: "for-each",
        var: stmt.var,
        iterable,
        elementType,
        body: lowerStatements(stmt.body, row),
      },
      envAfter: env,
    };
  }
  if (isMatchStmt(stmt)) {
    // Effect-form variant match (async-actions-and-effects.md Stage 2).  Lower
    // the subject once (an `await <call>` becomes a call ExprIR with
    // `awaited: true`); resolve its `or`-union type for the variant set; lower
    // each arm's statement block, binding the (optional) narrowed variant value
    // as a real local (`match-binding`) so member reads inside the arm resolve.
    //
    // A `T?` subject (or one carrying the absence runtime shape) is a presence
    // check, exactly as in the expression form: its arm binding is an alias of
    // the subject narrowed to the arm's variant (Env.refAliases), so backends
    // read the subject itself and no tagged carrier is bound.
    const subject = lowerExpr(stmt.subject, env);
    const subjectType = matchedType(
      subject.kind === "ref" ? subject.type : passType(stmt.subject, env),
      env,
    );
    const overEnum = enumArms(
      () => lowerExpr(stmt.subject, env),
      subjectType,
      cstText(stmt.subject),
      stmt.varArms,
      matchStmtHasElse(stmt),
    );
    if (overEnum) {
      const chain = overEnum.reduceRight<StmtIR[]>(
        (rest, { arm, cond }) => {
          const body = lowerStatements(arm.body, env);
          if (!cond) return body;
          return [
            {
              kind: "if",
              overEnum: true,
              cond,
              thenBody: body,
              ...(rest.length > 0 ? { elseBody: rest } : {}),
              origin: originFor(arm),
            },
          ];
        },
        lowerStatements(stmt.elseBody, env),
      );
      const only = chain.length === 1 ? chain[0] : undefined;
      if (only?.kind === "if" && only.overEnum) return { stmt: only, envAfter: env };
      // One arm that covers the enum: its statements, always.
      return {
        stmt: {
          kind: "if",
          overEnum: true,
          cond: { kind: "literal", lit: "bool", value: "true" },
          thenBody: chain,
        },
        envAfter: env,
      };
    }
    const absenceSubject =
      // A page's subject is an awaited call: its arm binds what came back.
      (!env.ui && subjectType?.kind === "optional") ||
      (subject.kind === "ref" && env.locals.get(subject.name)?.absenceUnion === true);
    const arms = stmt.varArms.map((arm) => {
      const ok = isOkArm(arm.varType);
      const varType: TypeIR = ok ? { kind: "none" } : lowerArmType(arm.varType, env);
      const armEnv = !arm.binding
        ? env
        : absenceSubject
          ? {
              ...env,
              refAliases: new Map([
                ...(env.refAliases ?? []),
                [arm.binding, narrowedSubject(subject, varType)],
              ]),
            }
          : withLocal(env, arm.binding, "match-binding", varType);
      return {
        varType,
        binding: arm.binding,
        body: lowerStatements(arm.body, armEnv),
        isError: !ok && isErrorVariantTag(unionVariantTag(varType), env),
        ...(ok ? { ok: true as const } : {}),
      };
    });
    return {
      stmt: {
        kind: "variant-match",
        subject,
        subjectType,
        ...(absenceSubject ? { subjectShape: "absence" as const } : {}),
        arms,
        ...(matchStmtHasElse(stmt) ? { elseBody: lowerStatements(stmt.elseBody, env) } : {}),
      },
      envAfter: env,
    };
  }
  if (isIfStmt(stmt)) {
    // Plain boolean conditional.  Both branches are their own scope — a `let`
    // inside one does not leak out (`lowerStatements` already discards the
    // post-block env), so `envAfter` is the env we came in with.  An `else if`
    // chain lowers to a single-statement else-body holding the nested `if`, so
    // every consumer sees one shape instead of a third branch field.
    const elseBody = stmt.elseIf
      ? [lowerStatement(stmt.elseIf, env).stmt]
      : stmt.elseBody.length > 0
        ? lowerStatements(stmt.elseBody, env)
        : undefined;
    return {
      stmt: {
        kind: "if",
        cond: lowerExpr(stmt.cond, env),
        thenBody: lowerStatements(stmt.thenBody, env),
        ...(elseBody ? { elseBody } : {}),
      },
      envAfter: env,
    };
  }
  if (isReturnStmt(stmt)) {
    const value = lowerExpr(stmt.value, env);
    // In a union-returning operation, tag the return with the variant whose
    // structural key matches the returned value's type (producer).  A value
    // `match` whose arms build variants is tagged PER ARM instead: the whole
    // value has no single variant, so tagging it with one (the first arm's)
    // mislabels every other arm on the wire.
    if (env.returnVariants) {
      const variants = env.returnVariants;
      if (unparenValue(value).kind === "match") {
        const r = tagAnswer(stmt.value, value, env, (t) => returnVariantOf(t, variants));
        if (r && Array.isArray(r.tag)) {
          const armVariants = armVariantsOf(r.tag);
          return { stmt: { kind: "return", value: r.value, armVariants }, envAfter: env };
        }
      }
      const whole = returnVariantOf(passType(stmt.value, env), env.returnVariants);
      return { stmt: { kind: "return", value, ...whole }, envAfter: env };
    }
    return {
      stmt: { kind: "return", value },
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
  if (isAssignOrCallStmt(stmt)) {
    const lv: LValue = stmt.target;
    // `Agg.create(…)` in an `observe` body: the row the observed save appends.
    const append = stmt.op ? undefined : observerAppendCallOf(lv);
    if (append) return { stmt: lowerAppend(append, env), envAfter: env };
    const partCall = stmt.op ? undefined : partCallStatement(lv, env);
    if (partCall) return { stmt: { kind: "expression", expr: partCall }, envAfter: env };
    if (!stmt.op && lv.thisRef) {
      // `this.<…>` with no mutation suffix — an explicitly this-rooted CALL.
      //
      // This branch exists to be the ONLY one a this-rooted lvalue can reach.
      // Every arm below resolves `lv.head` as a FREE name — a sibling action, a
      // store, a domain service, an ambient resource handle — and `this.` is
      // precisely the spelling that says the head is not free.  Letting
      // `this.files.put(k, v)` fall through to the resource arm because some
      // `resource files` is in scope would lower a member call on the enclosing
      // aggregate into an infrastructure call, silently.
      const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
      if (lv.call && lv.tail.length === 0) {
        // `this.recalc()` — a self-call on the enclosing aggregate.  Same IR as
        // the bare `recalc()` spelling, minus the free-name arms.
        const fn = findFunctionInEnv(env, lv.head);
        const own = fn ? undefined : ownPartCall(lv, env);
        if (own) return { stmt: { kind: "expression", expr: own }, envAfter: env };
        const target: "function" | "private-operation" = fn ? "function" : "private-operation";
        const targetPrivate =
          target === "private-operation"
            ? (findOperationInEnv(env, lv.head)?.private ?? false)
            : undefined;
        return {
          stmt: {
            kind: "call",
            target,
            name: lv.head,
            // A bare enum value in ARGUMENT position is typed by the callee's
            // parameter, exactly as in the expression-position call path
            // (F-022) — without this a call STATEMENT loses the contextual
            // type the same call inside an expression keeps.
            args: retargetCallArgs(lv.head, args, undefined, env),
            ...(targetPrivate ? { targetPrivate } : {}),
          },
          envAfter: env,
        };
      }
      if (lv.call) {
        // `this.<prop>.<verb>(args)` — a call whose receiver is a this-prop.
        // Built as `member(this, prop)`, the same IR the EXPRESSION path
        // produces for `this.prop.verb(...)`, so the two spellings agree.
        const segs = [lv.head, ...lv.tail];
        let recv: ExprIR = { kind: "this" };
        const steps = passTargetSteps(lv);
        let recvType: TypeIR = steps[0] ?? { kind: "primitive", name: "string" };
        for (let i = 0; i < segs.length - 1; i++) {
          const memberType = steps[i + 1] ?? { kind: "primitive", name: "string" };
          recv = {
            kind: "member",
            receiver: recv,
            member: segs[i]!,
            receiverType: recvType,
            memberType,
          };
          recvType = memberType;
        }
        return {
          stmt: {
            kind: "expression",
            expr: {
              kind: "method-call",
              receiver: recv,
              member: segs[segs.length - 1]!,
              args,
              receiverType: recvType,
              isCollectionOp: false,
            },
          },
          envAfter: env,
        };
      }
      // `this.x` alone — not a call and not an assignment.  Mirrors the
      // fallback the un-prefixed form takes; the AST validator rejects it
      // ("Bare statement must be an assignment, collection mutation, or
      // function/operation call.").
      return {
        stmt: { kind: "call", target: "function", name: lv.head, args: [] },
        envAfter: env,
      };
    }
    if (!stmt.op) {
      // `name(args)` — sibling action, local function, or private operation.
      if (lv.call && lv.tail.length === 0) {
        const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
        // A bare call inside a page/component action body that names a SIBLING
        // action on the same surface lowers to a `target: "action"` call so the
        // frontend walkers invoke the callee's handler (and mark it used) rather
        // than treating it as a backend private-operation (Proposal A Stage 1).
        if (env.actions?.has(lv.head)) {
          return {
            stmt: { kind: "call", target: "action", name: lv.head, args },
            envAfter: env,
          };
        }
        const fn = findFunctionInEnv(env, lv.head);
        const own = fn ? undefined : ownPartCall(lv, env);
        if (own) return { stmt: { kind: "expression", expr: own }, envAfter: env };
        const target: "function" | "private-operation" = fn ? "function" : "private-operation";
        // Carry the target operation's resolved privacy (see the IR `call`
        // node's `targetPrivate`) so backends render the self-call against the
        // right def-site name.
        const targetPrivate =
          target === "private-operation"
            ? (findOperationInEnv(env, lv.head)?.private ?? false)
            : undefined;
        return {
          stmt: {
            kind: "call",
            target,
            name: lv.head,
            // A bare enum value in ARGUMENT position is typed by the callee's
            // parameter, exactly as in the expression-position call path
            // (F-022) — without this a call STATEMENT loses the contextual
            // type the same call inside an expression keeps.
            args: retargetCallArgs(lv.head, args, undefined, env),
            ...(targetPrivate ? { targetPrivate } : {}),
          },
          envAfter: env,
        };
      }
      // `<Store>.<action>(args)` — a store-action call from a page/store
      // action body (Stage 5).  Lowers to a `target: "store-action"` call
      // carrying the resolved store, so frontends bind + invoke the store
      // action (and a store→store call stays acyclic, gated by the validator)
      // rather than treating the dotted form as an arbitrary host call.
      if (lv.call && lv.tail.length === 1 && env.stores?.has(lv.head)) {
        const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
        return {
          stmt: { kind: "call", target: "store-action", name: lv.tail[0]!, store: lv.head, args },
          envAfter: env,
        };
      }
      // `Pricing.quote(args)` — a domain-service member call written as a
      // STATEMENT (`Penalty.charge(this, amount)`).  Mirrors the expression-path
      // domain-service arm so it lowers to a `call` with `callKind:
      // "domain-service"` + the structured `serviceRef` — backends emit a real
      // call without re-resolving, and the `infra-call-from-aggregate` validator
      // gate (which scans for `callKind === "domain-service"`) can see a
      // reading service reached from inside an aggregate body.  Checked
      // before the generic chained-call path so a service name isn't mistaken
      // for an aggregate-local receiver.
      if (lv.call && lv.tail.length === 1 && !env.locals.has(lv.head)) {
        const svc = findDomainServiceByName(env, lv.head);
        if (svc) {
          const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
          const expr: ExprIR = {
            kind: "call",
            callKind: "domain-service",
            name: lv.tail[0]!,
            args,
            serviceRef: { service: svc.name, op: lv.tail[0]! },
          };
          return { stmt: { kind: "expression", expr }, envAfter: env };
        }
      }
      // `<Api>.<operationId>(args)` as a page or component STATEMENT.
      if (env.ui && lv.call && lv.tail.length === 1 && !env.locals.has(lv.head)) {
        const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
        const argNames = boundArgs(lv).map((a) => a.name || undefined);
        const expr =
          pageApiOpCall(lv.head, lv.tail[0]!, args, argNames) ??
          pageRouteCall(lv.head, lv.tail[0]!, args, argNames);
        if (expr) return { stmt: { kind: "expression", expr }, envAfter: env };
      }
      // `files.put(k, v)` — a verb call on an ambient resource handle written
      // as a STATEMENT.  The EXPRESSION path (`applySuffixToRecv`) already
      // lowers `let x = files.get(k)` to `callKind: "resource-op"`, but this
      // statement path knew nothing about `env.resources`, so the bare form
      // fell through to the generic chained-call arm below and lowered to a
      // `method-call` on a `refKind: "unknown"` receiver — an IR node that
      // claims to be resolved and isn't.  Every consumer then read it wrong:
      // the TS backend emitted a bare `files.put(…)` against a symbol the file
      // never imports, `deriveNeeds` derived no capability need for it, and the
      // resource placement gate below could not see it at all.  Lowering it
      // here restores the invariant that the IR is fully resolved, and the two
      // spellings of one call now produce one IR shape.  (Workflow bodies take
      // their own `resource-call` path in `lower-workflow.ts` and are
      // unaffected.)
      const stmtResourceKind =
        lv.call && lv.tail.length === 1 ? ambientResourceKind(lv.head, env) : undefined;
      if (stmtResourceKind) {
        const resourceKind = stmtResourceKind;
        const verb = lv.tail[0]!;
        const args = boundArgs(lv).map((a) => lowerExpr(a.value, env));
        const verbDef = findVerb(resourceKind, verb);
        const expr: ExprIR = {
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
        };
        return { stmt: { kind: "expression", expr }, envAfter: env };
      }
      // `a.b.c(args)` — chained call.  Two shapes share this path:
      //   - an e2e body chain (`SalesApi.addLine(...)`, `ui.orders.addLine(...)`) whose head is not an
      //     in-scope local — receiver stays an `unknown` ref / string types, as
      //     before;
      //   - a `param.op(args)` call on an in-scope aggregate-typed LOCAL
      //     (`src.withdraw(amount)`).  When the head names a local, RESOLVE it so the receiver
      //     carries its real `refKind` (`param`/`let`) and entity type — the IR
      //     stays fully resolved (architecture invariant: backends never
      //     re-resolve), and the validator can refuse the call in a domain
      //     service body (`loom.domain-service-changes-aggregate`).
      if (lv.call && lv.tail.length > 0) {
        const headLocal = env.locals.get(lv.head);
        const stringType: TypeIR = { kind: "primitive", name: "string" };
        let recv: ExprIR = headLocal
          ? { kind: "ref", name: lv.head, refKind: headLocal.kind, type: headLocal.type }
          : { kind: "ref", name: lv.head, refKind: "unknown" };
        // The receiver type entering the final call: the head local's type when
        // the call is directly on the head (`src.withdraw(...)` — the common
        // `param.op()` shape, single tail); intermediate members in a longer
        // chain (e2e `ui.orders.addLine`) stay string-typed as before.
        let recvType: TypeIR = headLocal?.type ?? stringType;
        for (let i = 0; i < lv.tail.length - 1; i++) {
          recv = {
            kind: "member",
            receiver: recv,
            member: lv.tail[i]!,
            receiverType: recvType,
            memberType: stringType,
          };
          recvType = stringType;
        }
        const lastMember = lv.tail[lv.tail.length - 1]!;
        const written = boundArgs(lv).map((a) => lowerExpr(a.value, env));
        const args =
          patchCallArgs(lastMember, boundArgs(lv), written, recv, recvType, env)?.args ?? written;
        const expr: ExprIR = {
          kind: "method-call",
          receiver: recv,
          member: lastMember,
          args,
          ...(boundArgs(lv).some((a) => a.name)
            ? { argNames: boundArgs(lv).map((a) => a.name || undefined) }
            : {}),
          receiverType: recvType,
          isCollectionOp: false,
        };
        return { stmt: { kind: "expression", expr }, envAfter: env };
      }
      return {
        stmt: { kind: "call", target: "function", name: lv.head, args: [] },
        envAfter: env,
      };
    }
    const path = assignTarget(lv, env);
    const counts = lv.tail.length === 0 ? env.aggregate || env.workflow : path.into;
    if (stmt.op !== ":=" && stmt.value && counts) {
      const type = passType(lv, env);
      if (type.kind !== "array")
        return { stmt: ownSum(stmt, stmt.value, path, type, env), envAfter: env };
    }
    const prov = provSiteFor(path, stmt.value, stmt, env, stmt.op);
    if (stmt.op === ":=") {
      // Contextual lowering: a numeric literal flowing into a
      // money-typed target lowers as money — `subtotal := 0.50`
      // becomes `lit("money", "0.50")` so the backend emits the
      // precise constructor.
      const targetType = passType(lv, env);
      const value = lowerExprInContext(stmt.value, targetType, env);
      return {
        stmt: { kind: "assign", target: path, value, targetType, prov },
        envAfter: env,
      };
    }
    if (stmt.op === "+=" || stmt.op === "-=") {
      const targetType = passType(lv, env);
      const collection = targetType.kind === "array";
      const elementType = collection ? targetType.element : targetType;
      // Element-type context applies for both array push (`+=`) and
      // remove (`-=`) — same numeric-literal-into-money elaboration.
      const value = lowerExprInContext(stmt.value, elementType, env);
      return {
        stmt: {
          kind: stmt.op === "+=" ? "add" : "remove",
          target: path,
          value,
          elementType,
          // True when the target is a collection (`xs += item` →
          // append / `xs -= item` → remove); false for scalar compound
          // assignment (`count += 1` → arithmetic) in a projection fold or a
          // page handler.  An aggregate's own sum is an `assign` (`ownSum`).
          collection,
          prov,
        },
        envAfter: env,
      };
    }
  }
  // Fallback no-op
  return {
    stmt: { kind: "call", target: "function", name: "<unknown>", args: [] },
    envAfter: env,
  };
}

/** The new value of a scalar member written with `n += v` / `n -= v`: the sum
 *  `n + v` / `n - v`, typed as the one written out, so it renders with the same
 *  checks. */
export function ownSumValue(
  value: Expression,
  left: ExprIR,
  op: "+" | "-",
  type: TypeIR,
  env: Env,
): ExprIR {
  const right = lowerExprInContext(value, type, env);
  const written = passType(value, env);
  // A literal is promoted to the member's type (`price += 0.5`).
  const promoted = right.kind === "literal" && type.kind === "primitive";
  return {
    kind: "binary",
    op,
    left,
    right,
    leftType: type,
    rightType: promoted ? type : written,
    resultType: type,
  };
}

/** `n += v` / `n -= v` on a scalar member of an aggregate, one of its parts or a
 *  workflow: the assignment `n := n + v`, so every reader of an assignment (a
 *  write gate, a mask, provenance, a backend's statement table) sees the one form. */
function ownSum(
  stmt: AssignOrCallStmt,
  value: Expression,
  target: PathIR,
  type: TypeIR,
  env: Env,
): Extract<StmtIR, { kind: "assign" }> {
  const op = stmt.op === "+=" ? "+" : "-";
  const { into } = target;
  const left: ExprIR =
    into && into.ref.kind !== "this"
      ? {
          kind: "member",
          receiver: into.ref,
          member: into.member,
          receiverType: { kind: "entity", name: into.part, declKind: "part" },
          memberType: type,
        }
      : { kind: "ref", name: stmt.target.head, refKind: "this-prop", type };
  // The write's rule is the whole sum: `n += q` and `n -= q` are two rules.
  const text = isBinaryChain(value) ? `(${cstText(value)})` : cstText(value);
  const written = [stmt.target.head, ...stmt.target.tail].join(".");
  return {
    kind: "assign",
    target,
    value: ownSumValue(value, left, op, type, env),
    targetType: type,
    prov: provSiteFor(target, value, stmt, env, ":=", { op, text: `${written} ${op} ${text}` }),
  };
}

/** The declared union variant a returned value of type `t` produces, or none
 *  when no variant's structural key matches. */
export function returnVariantOf(
  t: TypeIR,
  variants: readonly TypeIR[],
): ReturnVariantIR | undefined {
  const match = variants.find((v) => typeKey(v) === typeKey(t));
  if (!match) return undefined;
  return {
    variantTag: unionVariantTag(match),
    variantShape:
      match.kind === "none"
        ? "none"
        : match.kind === "entity" || match.kind === "valueobject"
          ? "record"
          : "scalar",
  };
}

/** The variant tag of a returned value: a leaf where the value produces one
 *  declared variant, or a list — index-aligned with a value `match`'s arms
 *  (`arms` for the predicate form, `variantArms` for the variant form), then
 *  its `else` — where it decides between several. */
export type Tagged<L> = L | Tagged<L>[];

type MatchExpr = Extract<ExprIR, { kind: "match" }>;

function unparenValue(value: ExprIR): ExprIR {
  return value.kind === "paren" ? unparenValue(value.inner) : value;
}

/** Tag one answered value of a union result.  A nested `match` is tagged arm by
 *  arm, and a value that already has a union type is re-dispatched on its own
 *  variants (`passThroughMatch`), so every leaf names exactly one variant.  The
 *  returned `value` is the one to render — it differs from the input where a
 *  union-typed value became a `match`.  Undefined when some leaf has no
 *  declared variant, or a `match` can fall through without answering. */
export function tagAnswer<L>(
  ast: Expression,
  value: ExprIR,
  env: Env,
  leaf: (t: TypeIR) => L | undefined,
): { value: ExprIR; tag: Tagged<L> } | undefined {
  let at = ast;
  while (isParenExpr(at)) at = at.inner;
  const inner = unparenValue(value);
  if (isMatchExpr(at) && inner.kind === "match") {
    const m = tagMatch(at, inner, env, leaf);
    return m && { value: m.value, tag: m.tags };
  }
  const t = passType(at, env);
  if (t.kind === "union") {
    if (inner.kind !== "ref") return undefined;
    const through = passThroughMatch(inner, t, env);
    const tags = t.variants.map(leaf);
    if (!tags.every((x) => x !== undefined)) return undefined;
    return { value: through, tag: tags as Tagged<L>[] };
  }
  const tag = leaf(t);
  return tag === undefined ? undefined : { value, tag };
}

function tagMatch<L>(
  ast: MatchExprAst,
  value: MatchExpr,
  env: Env,
  leaf: (t: TypeIR) => L | undefined,
): { value: MatchExpr; tags: Tagged<L>[] } | undefined {
  const subject = value.subject;
  const tags: Tagged<L>[] = [];
  const one = (arm: Expression, lowered: ExprIR, at: Env): ExprIR | undefined => {
    const r = tagAnswer(arm, lowered, at, leaf);
    if (r) tags.push(r.tag);
    return r?.value;
  };
  let arms = value.arms;
  let variantArms = value.variantArms;
  let fallthrough: Expression | undefined = ast.elseExpr;
  if (subject) {
    const subjectVariants = value.subjectType?.kind === "union" ? value.subjectType.variants : [];
    const named = new Set(value.variantArms.map((a) => typeKey(a.varType)));
    const exhaustive =
      subjectVariants.length > 0 && subjectVariants.every((v) => named.has(typeKey(v)));
    if (!ast.elseExpr && !exhaustive) return undefined;
    const out: MatchExpr["variantArms"] = [];
    for (const [i, arm] of ast.varArms.entries()) {
      const low = value.variantArms[i];
      if (!low) return undefined;
      // The arm value reads its binding narrowed to the arm's variant, exactly
      // as `lowerExpr` bound it (an alias of the subject on an absence
      // subject, a match-binding local otherwise).
      const armEnv: Env = !arm.binding
        ? env
        : value.subjectShape === "absence" && subject.kind === "ref"
          ? {
              ...env,
              refAliases: new Map([
                ...(env.refAliases ?? []),
                [arm.binding, { ...subject, type: low.varType }],
              ]),
            }
          : withLocal(env, arm.binding, "match-binding", low.varType);
      const v = one(arm.value, low.value, armEnv);
      if (!v) return undefined;
      out.push({ ...low, value: v });
    }
    variantArms = out;
  } else {
    // Over an enum value the arms are its `varArms`, and the last of them is the
    // fallthrough where no `else` is written.
    const written: readonly { value: Expression }[] = ast.subject ? ast.varArms : ast.arms;
    fallthrough ??= written[value.arms.length]?.value;
    if (!fallthrough) return undefined;
    const out: MatchExpr["arms"] = [];
    for (const [i, low] of value.arms.entries()) {
      const arm = written[i];
      const v = arm && one(arm.value, low.value, env);
      if (!v) return undefined;
      out.push({ ...low, value: v });
    }
    arms = out;
  }
  let otherwise = value.otherwise;
  if (fallthrough) {
    otherwise = otherwise && one(fallthrough, otherwise, env);
    if (!otherwise) return undefined;
  }
  return { value: { ...value, arms, variantArms, ...(otherwise ? { otherwise } : {}) }, tags };
}

/** A value `match` over `r`, a ref that already has a union type, whose every
 *  arm answers its own binding. */
export function passThroughMatch(
  subject: Extract<ExprIR, { kind: "ref" }>,
  t: Extract<TypeIR, { kind: "union" }>,
  env: Env,
): MatchExpr {
  const absence = env.locals.get(subject.name)?.absenceUnion === true;
  const variantArms = t.variants.map((varType) => {
    const binding = `${subject.name}${upperFirst(unionVariantTag(varType))}`;
    const value: ExprIR = absence
      ? { ...subject, type: varType }
      : { kind: "ref", name: binding, refKind: "match-binding", type: varType };
    return {
      varType,
      binding,
      value,
      isError: isErrorVariantTag(unionVariantTag(varType), env),
    };
  });
  return {
    kind: "match",
    subject,
    subjectType: t,
    ...(absence ? { subjectShape: "absence" as const } : {}),
    arms: [],
    variantArms,
  };
}

/** `StmtIR.return.armVariants` for a tagged `match`. */
function armVariantsOf(tags: Tagged<ReturnVariantIR>[]): ReturnVariantIR[] {
  return tags.map((t) =>
    Array.isArray(t) ? { variantTag: "", variantShape: "record", arms: armVariantsOf(t) } : t,
  );
}

/** An `observe` body's `Agg.create(…)` statement: its arguments map onto the
 *  create input exactly as a factory call's do (`factoryRecordFields`), each
 *  value typed by the property it fills.  An argument list that maps onto no
 *  record is refused at phase ④ (`loom.create-args`) and lowers to none. */
function lowerAppend(fc: FactoryCall, env: Env): StmtIR {
  const fieldType = new Map<string, TypeIR>();
  for (const m of fc.agg.members) if (isProperty(m)) fieldType.set(m.name, lowerType(m.type, env));
  const fields = factoryRecordFields(fc.agg, fc.call.args) ?? [];
  return {
    kind: "append",
    aggName: fc.agg.name,
    args: fields.map((f) => {
      const target = fieldType.get(f.name);
      return {
        name: f.name,
        value: target ? lowerExprInContext(f.value, target, env) : lowerExpr(f.value, env),
      };
    }),
  };
}

/** The event an `emit` raises.  A macro-built `emit` carries an unlinked
 *  reference (its `$refText` only): it resolves against the enclosing
 *  context's events by name. */
export function emitEventOf(stmt: EmitStmt): EventDecl | undefined {
  return (
    stmt.event?.ref ??
    (stmt.event?.$refText
      ? AstUtils.getContainerOfType(stmt, isBoundedContext)?.members.find(
          (m): m is EventDecl => isEventDecl(m) && m.name === stmt.event.$refText,
        )
      : undefined)
  );
}
