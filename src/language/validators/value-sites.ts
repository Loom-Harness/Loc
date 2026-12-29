// A value flowing into a declared slot: the entries of a record construction
// (`Coin { amount: … }`), the fields of a `send`, and the arguments of a call
// (`fee(a)`, `o.bump(a)`, `Scoring.share(a, b)`, `Item.get(id)`).
//
// One walk over the whole model visits every such site, whatever declaration
// holds it, and types it under the scope the typing pass recorded there
// (`envForNode`).  A new expression slot in the grammar is covered without
// being listed here.
//
// Suppressed on `unknown` (a name that resolves to nothing is reported where it
// is written); a bare numeric literal promotes to a `money` / `decimal` slot, as
// it does for `:=`.  A bare call STATEMENT (`o.bump(x)`) is an `LValue`, not a
// `PostfixChain`, and is `statements.ts`' to check through the same
// `checkCallArgs`.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { DataSourceKind } from "../../ir/types/loom-ir.js";
import { nearestName } from "../../util/edit-distance.js";
import { repositoryName } from "../../util/naming.js";
import { repositoryVerb } from "../../util/repository-contract.js";
import { findVerb } from "../../util/resource-verbs.js";
import { CHANGES_FN, SNAPSHOT_FN, TYPE_NAME_FN } from "../../util/snapshot-names.js";
import { contextMembers } from "../builtin-libraries.js";
import { bindCallArgs } from "../call-args.js";
import { calleeParams, resourceNamed, workflowFunction } from "../callee-params.js";
import { endedNullTest } from "../ended-null-test.js";
import { chainProperties } from "../factory-call.js";
import {
  type AssignOrCallStmt,
  type BoundedContext,
  type BuilderCall,
  type BuilderEntry,
  type CallArg,
  type DomainService,
  type EmitStmt,
  type Expression,
  type IfStmt,
  isActionDecl,
  isAggregate,
  isApi,
  isApply,
  isAssignOrCallStmt,
  isBoundedContext,
  isBuilderCall,
  isBuilderEntry,
  isCallSuffix,
  isCapability,
  isComponent,
  isContainment,
  isDerivedProp,
  isDomainService,
  isEmitStmt,
  isEntityPart,
  isFunctionDecl,
  isIfStmt,
  isLetStmt,
  isMemberSuffix,
  isModel,
  isNameRef,
  isObjectLit,
  isParameter,
  isPayloadDecl,
  isPostfixChain,
  isProjection,
  isProperty,
  isSeedRow,
  isSendRhs,
  isStampDecl,
  isStateField,
  isStringLit,
  isTestBlock,
  isTestE2E,
  isUi,
  isWithExpr,
  isWorkflow,
  type LValue,
  type MemberSuffix,
  type Model,
  type ObjectLit,
  type Parameter,
  type PostfixChain,
  type PostfixSuffix,
  type Projection,
  type SeedRow,
  type SendRhs,
  type StateField,
  type WithExpr,
} from "../generated/ast.js";
import { isAnyOperation } from "../operation-decl.js";
import { resolvePageLink } from "../page-link.js";
import {
  inPartWritingBody,
  isPartGetSuffix,
  isPartReference,
  readsContainment,
} from "../part-reference.js";
import { isPatchOperation } from "../patch-stmt.js";
import { classifyRepoArg, queryNamesOf } from "../repo-query-arg.js";
import {
  type Env,
  envForNode,
  freeCallFunction,
  freeCallPredicate,
  isAssignable,
  paramType,
  resolveTypeRef,
  stepIntoNode,
  suffixType,
  T,
  type Ty,
  typeOf,
  typeToString,
} from "../type-system.js";
import { arithmetic, declaresDataMember } from "../typing/elaborate.js";
import { isAggregateSelect } from "../typing/projection-shape.js";
import { typingFor } from "../typing/shared.js";
import { changeableDecl, isPartTy } from "../typing/ty.js";
import { canPromoteLiteralTo, pathString } from "./_shared.js";
import { type Misfit, misfit } from "./branch-values.js";
import { recordFieldTypes, resolveRecordDecl } from "./builder-call.js";
import { modelContents } from "./model-contents.js";
import { checkPatchCall } from "./patch-calls.js";
import { isCurrentTenantRead, isRegistryIdTy, isRowTenantId } from "./types.js";

export function checkValueSites(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    const check = siteCheck(node);
    if (!check) continue;
    const zone = zoneOf(node);
    if (isWithExpr(node) && AstUtils.getContainerOfType(node, isTestE2E))
      accept("error", diagMessage("loom.copy-e2e-test-unsupported"), {
        node,
        code: "loom.copy-e2e-test-unsupported",
      });
    if (zone === "skip") continue;
    // A page sends an id or a date as its text, as a test does.
    check(envForNode(node), accept, zone === "body" ? undefined : admitTestLiteral);
  }
}

type SiteCheck = (env: Env, accept: ValidationAcceptor, admit?: ArgAdmit) => void;

/** The check a node takes, when values flow into slots at it. */
function siteCheck(node: AstNode): SiteCheck | undefined {
  if (isBuilderEntry(node)) return (env, accept) => checkPrimitiveSlot(node, env, accept);
  if (isBuilderCall(node))
    return (env, accept, admit) => checkConstruction(node, env, accept, admit);
  if (isWithExpr(node)) return (env, accept, admit) => checkWith(node, env, accept, admit);
  if (isPostfixChain(node)) return (env, accept, admit) => checkCallChain(node, env, accept, admit);
  if (isEmitStmt(node)) return (env, accept) => checkEmit(node, env, accept);
  if (isSendRhs(node)) return (env, accept) => checkSendFields(node, env, accept);
  if (isStateField(node)) return (env, accept, admit) => checkStateInit(node, env, accept, admit);
  if (isIfStmt(node)) return (env, accept) => checkCondition(node, env, accept);
  if (isSeedRow(node)) return (_env, accept) => checkSeedRow(node, accept);
  if (isProjection(node)) return (_env, accept) => checkProjectionSelects(node, accept);
  if (isAssignOrCallStmt(node)) {
    if (node.op) return (env, accept, admit) => checkAssignment(node, env, accept, admit);
    const lv = node.target;
    if (lv.call && lv.tail.length === 1 && !lv.thisRef)
      return (env, accept) => {
        checkResourceCall(resourceHandle(lv, lv.head, env), lv.head, lv.tail[0]!, lv, env, accept);
        // `Order.remove(o)`; a row's own `remove` operation has a value as its head.
        if (lv.tail[0] === "remove" && namesRepository(lv, env))
          refuseArgNames(`'${lv.head}.remove'`, lv.args, accept);
      };
    if (lv.call && lv.tail.length === 0 && VIEW_EFFECTS.has(lv.head))
      return (_env, accept) => {
        if (!calleeParams(lv)) refuseArgNames(`'${lv.head}'`, lv.args, accept);
      };
  }
  return undefined;
}

/** Whether the head of `Order.remove(o)` is a repository: the aggregate's own name or its
 *  repository's, and no value nearer. */
function namesRepository(lv: LValue, env: Env): boolean {
  if (env.resolve(lv.head)) return false;
  const ctx = AstUtils.getContainerOfType(lv, isBoundedContext);
  return !!ctx?.members.some(
    (m) => isAggregate(m) && (m.name === lv.head || repositoryName(m.name) === lv.head),
  );
}

/** The view effects a page calls, each with its arguments in a fixed order. */
const VIEW_EFFECTS: ReadonlySet<string> = new Set([
  "navigate",
  "refetch",
  "signIn",
  "signOut",
  "toast",
]);

/** A capability's body is a template, checked once spliced into each host; a
 *  `test e2e` body's calls are HTTP requests with their own gates. */
function zoneOf(node: AstNode): "skip" | "test" | "ui" | "body" {
  for (let c: AstNode | undefined = node.$container; c; c = c.$container) {
    if (isCapability(c) || isTestE2E(c)) return "skip";
    if (isUi(c) || isComponent(c)) return "ui";
    if (isTestBlock(c)) return "test";
  }
  return "body";
}

/** `X { field: value, … }` — each entry's value fits the record's declared
 *  field type.  Unknown names and missing fields are `checkConstructionFields`'. */
function checkConstruction(
  bc: BuilderCall,
  env: Env,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  const model = AstUtils.getContainerOfType(bc, isModel);
  if (!model) return;
  const decl = resolveRecordDecl(bc, model);
  if (!decl) return; // primitive / component / unknown — not a record
  const types = recordFieldTypes(decl);
  for (const entry of bc.entries) {
    // A positional entry and an unknown field name are `checkConstructionFields`'.
    if (typeof entry.name !== "string") continue;
    const expected = types.get(entry.name);
    if (expected) checkField(entry.name, bc.type, expected, entry, env, accept, admit);
  }
}

/** `x with { field: value, … }` — `x` is a value object or a payload record, and each
 *  value fits the field it replaces. */
function checkWith(expr: WithExpr, env: Env, accept: ValidationAcceptor, admit?: ArgAdmit): void {
  const type = typeOf(expr.value, env);
  if (type.kind === "unknown") return;
  const value = expr.value.$cstNode?.text ?? "x";
  const ended = endedNullTest(expr.value);
  const info = { node: expr, property: "value" as const };
  if (type.kind === "optional") {
    accept(
      "error",
      diagMessage("loom.nullable-receiver#with", {
        value,
        recv: typeToString(type),
        ended: ended?.path,
        endedBy: ended?.by,
      }),
      {
        ...info,
        code: "loom.nullable-receiver",
      },
    );
    return;
  }
  const decl = changeableDecl(type);
  if (!decl) {
    const actual = typeToString(type);
    const of = type.kind === "record" ? type.shape.of : undefined;
    if (of === "part")
      accept("error", diagMessage("loom.copy-not-a-value#part", { value, actual }), {
        ...info,
        code: "loom.copy-not-a-value",
      });
    else if (of === "aggregate")
      accept("error", diagMessage("loom.copy-not-a-value#aggregate", { value, actual }), {
        ...info,
        code: "loom.copy-not-a-value",
      });
    else
      accept("error", diagMessage("loom.copy-not-a-value", { value, actual }), {
        ...info,
        code: "loom.copy-not-a-value",
      });
    return;
  }
  const types = recordFieldTypes(decl);
  for (const change of expr.changes) {
    const seen = new Set<string>();
    for (const field of change.fields) {
      const at = { node: field, property: "name" as const };
      const expected = types.get(field.name);
      if (!expected)
        accept(
          "error",
          diagMessage("loom.unknown-construction-field", {
            type: decl.name,
            name: field.name,
            size: types.size > 0,
            fields: [...types.keys()].join(", "),
            suggestion: nearestName(field.name, types.keys()),
          }),
          { ...at, code: "loom.unknown-construction-field" },
        );
      else if (seen.has(field.name))
        accept("error", diagMessage("loom.copy-duplicate-field", { name: field.name }), {
          ...at,
          code: "loom.copy-duplicate-field",
        });
      else checkField(field.name, decl.name, expected, field, env, accept, admit);
      seen.add(field.name);
    }
  }
}

/** The branch of `value` that does not fit `expected`, if any: suppressed on
 *  `unknown`, with numeric-literal promotion. */
function misfitting(
  value: Expression | undefined,
  expected: Ty,
  env: Env,
  admit?: ArgAdmit,
): Misfit | undefined {
  if (expected.kind === "unknown") return undefined;
  return misfit(
    value,
    env,
    (t, e) =>
      isAssignable(t, expected) ||
      canPromoteLiteralTo(e, expected) ||
      admit?.(e, expected) === true,
  );
}

/** The operating tenant, or a row's own `tenantId`, is a string that holds the
 *  registry's id, and stands where that id is expected. */
function isTenantBridge(value: Expression, expected: Ty): boolean {
  return (isCurrentTenantRead(value) || isRowTenantId(value)) && isRegistryIdTy(expected, value);
}

/** One named value (`field: value`) against the type `owner` declares. */
function checkField(
  name: string,
  owner: string,
  expected: Ty,
  field: AstNode & { value?: Expression },
  env: Env,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  const bad = misfitting(field.value, expected, env, admit);
  if (!bad) return;
  accept(
    "error",
    diagMessage("loom.construction-field-type", {
      name,
      type: owner,
      expected: typeToString(expected),
      actual: typeToString(bad.type),
      branch: bad.branch,
    }),
    { node: field, property: "value", code: "loom.construction-field-type" },
  );
}

/** The arguments of every call in one postfix chain, by shape:
 *
 *   - **free call** (`name(args)`): a user function (`freeCallFunction`, kept in
 *     lockstep with `typeOfFreeCall`), or a criterion / policy function, whose
 *     arity has its own model-wide gate;
 *   - **static call** (`Item.get(id)`, `Scoring.share(a, b)`): the head names a
 *     declaration, not a value, so it is resolved by name;
 *   - **member call** (`recv.method(args)`): each segment steps the running
 *     receiver type; collection ops and scalar intrinsics have their own gates. */
function checkCallChain(
  chain: PostfixChain,
  env: Env,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  checkPartGets(chain, env, accept, admit);
  const first = chain.suffixes[0];
  if (first && isCallSuffix(first) && isNameRef(chain.head)) {
    // Free call at the front (`fee(args)`).  Member accesses on its return
    // (`fee(x).bar`) are a niche running-type case we don't chase here.
    const name = chain.head.name;
    const bound = env.resolve(name)?.origin;
    // An operation of a domain service calls its siblings by their bare name.
    const sibling =
      bound === undefined
        ? AstUtils.getContainerOfType(chain, isDomainService)?.operations.find(
            (o) => o.name === name,
          )
        : undefined;
    if (sibling) {
      checkCallArgs(sibling.params, first.args, env, `'${name}'`, first, accept, admit);
      return;
    }
    const uncallable = notCallable(chain, name, bound, first);
    if (uncallable) {
      accept("error", diagMessage("loom.unknown-name#not-callable", { name, what: uncallable }), {
        node: chain,
        property: "head",
        code: "loom.unknown-name",
      });
      return;
    }
    if (checkFiredAction(name, first.args, env, first, accept, admit)) return;
    const fn =
      freeCallFunction(name, env) ??
      // A page has no context to look a root function up from, and one may be
      // declared in another file.
      (bound || freeCallPredicate(name, env)
        ? undefined
        : typingFor(chain).index.find("function", name, chain)) ??
      workflowFunction(chain, name);
    if (fn) {
      checkCallArgs(
        fn.params,
        first.args,
        env,
        `Function '${chain.head.name}'`,
        first,
        accept,
        admit,
      );
    } else {
      // Criterion / policy-function predicate (`InRegion(r)`, `CanApprove(c)`),
      // or a retrieval / parameterised projection.  The ARITY has its own gates
      // (loom.criterion-arity, checkPolicyFns, the read checks), so the args are
      // bound and type-checked only when it lines up, to avoid mis-pairing after
      // a separately-reported miscount.
      const predParams = freeCallPredicate(name, env);
      const params = predParams ?? calleeParams(first);
      if (params && params.length === first.args.length) {
        const ordered = bindOrReport(
          params.map((p) => p.name),
          first.args,
          `'${name}'`,
          accept,
        );
        if (ordered && predParams)
          checkArgTypesPositional(predParams, ordered, env, `'${name}'`, accept, admit);
      } else if (!params && ROW_FUNCTIONS.has(name))
        refuseArgNames(`'${name}'`, first.args, accept);
    }
    return;
  }
  const head = chain.head;
  if (first && isMemberSuffix(first) && first.call && isNameRef(head)) {
    if (checkDeclarationCall(head.name, first.member, first.args, env, chain, accept, admit)) {
      return;
    }
    if (checkResourceCall(typeOf(head, env), head.name, first.member, first, env, accept)) return;
    if (checkRepositoryRead(chain, head.name, first, env, accept, admit)) return;
    if (checkRowRead(chain, head.name, first, env, accept)) return;
  }
  // Member-call chain (`recv.method(args)`): thread the running receiver type.
  let curType: Ty = typeOf(chain.head, env);
  for (const s of chain.suffixes) {
    if (isMemberSuffix(s) && s.call && curType.kind !== "unknown") {
      const member = stepIntoNode(curType, s.member);
      if (member && (isFunctionDecl(member) || isAnyOperation(member))) {
        checkCallArgs(member.params, s.args, env, `'${s.member}'`, s, accept, admit);
      }
    }
    curType = suffixType(s);
  }
}

/** `lines.get(id)`: one id of that part, on a containment itself, in a body that
 *  may change the part. */
function checkPartGets(
  chain: PostfixChain,
  env: Env,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  chain.suffixes.forEach((s, i) => {
    if (!isMemberSuffix(s) || !isPartGetSuffix(s)) return;
    const part = typingFor(chain).synthAt(s);
    if (part?.kind !== "record" || part.shape.of !== "part") return;
    const list = chain.suffixes
      .slice(0, i)
      .reduce((path, x) => `${path}${x.$cstNode?.text ?? ""}`, chain.head.$cstNode?.text ?? "");
    if (!inPartWritingBody(s))
      accept("error", diagMessage("loom.part-get-placement#body", { list }), {
        node: s,
        property: "member",
        code: "loom.part-get-placement",
      });
    else if (!readsContainment(s))
      accept("error", diagMessage("loom.part-get-placement#receiver", { list }), {
        node: s,
        property: "member",
        code: "loom.part-get-placement",
      });
    const label = `'${list}.get'`;
    if (s.args.length !== 1) reportCount(label, 1, s.args.length, s, accept);
    else {
      refuseArgNames(label, s.args, accept, ["id"]);
      checkArgType(T.id(part.shape.ref), s.args[0]!.value, 0, env, label, accept, admit);
    }
  });
}

/** The built-in functions over a row (`typeName(o)`, `changes(before, after)`). */
const ROW_FUNCTIONS: ReadonlySet<string> = new Set([TYPE_NAME_FN, SNAPSHOT_FN, CHANGES_FN]);

/** The key of `Totals.get(k)` and `Fulfilment.instance(k)`: a row of a projection or a
 *  workflow.  A projection's key may be named. */
function checkRowRead(
  chain: PostfixChain,
  head: string,
  s: MemberSuffix,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  if (env.resolve(head)) return false;
  const ctx = AstUtils.getContainerOfType(chain, isBoundedContext);
  const source = ctx?.members.find((m) => (isProjection(m) || isWorkflow(m)) && m.name === head);
  if (!isProjection(source) && !isWorkflow(source)) return false;
  const key = isProjection(source) ? source.key : undefined;
  refuseArgNames(`'${head}.${s.member}'`, s.args, accept, key ? [key] : []);
  return true;
}

/** The arguments of `Scoring.share(a, b)` and `Bank.quote(m)`: the head names a
 *  domain service or a port, a declaration rather than a value, so it has no
 *  receiver type to step into and the operation is found by name.  `node` holds
 *  the call's `head`, as a value (a chain) or as a statement (an lvalue).
 *  Answers whether the head names such an operation. */
export function checkDeclarationCall(
  name: string,
  member: string,
  args: readonly CallArg[],
  env: Env,
  node: PostfixChain | LValue,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): boolean {
  if (env.resolve(name)) return false;
  const called = domainServiceNamed(node, name);
  if (called?.foreign) {
    accept(
      "error",
      diagMessage("loom.foreign-service-call", {
        name,
        home: called.foreign.name,
        here: AstUtils.getContainerOfType(node, isBoundedContext)?.name,
      }),
      { node, property: "head", code: "loom.foreign-service-call" },
    );
    return true;
  }
  const declares = called?.service ?? typingFor(node).index.find("port", name, node);
  const op = declares?.operations.find((o) => o.name === member);
  if (!op) return false;
  checkCallArgs(op.params, args, env, `'${name}.${member}'`, node, accept, admit);
  return true;
}

/** The arguments of `name(args)` where `name` is a page, component or store
 *  `action`, or a component's `action` / `action(T)` parameter: such a parameter
 *  is fired with one `T`, a bare `action` with nothing.  Answers whether `name`
 *  is either, so the caller stops there. */
export function checkFiredAction(
  name: string,
  args: readonly CallArg[],
  env: Env,
  node: AstNode,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): boolean {
  const bound = env.resolve(name);
  if (!bound) return false;
  const label = `Action '${name}'`;
  if (isActionDecl(bound.origin)) {
    checkCallArgs(bound.origin.params, args, env, label, node, accept, admit);
    return true;
  }
  const type = bound.type.kind === "optional" ? bound.type.inner : bound.type;
  if (type.kind !== "action") return false;
  const wanted = type.arg ? 1 : 0;
  refuseArgNames(label, args, accept);
  if (args.length !== wanted) reportCount(label, wanted, args.length, node, accept);
  else if (type.arg) checkArgType(type.arg, args[0]!.value, 0, env, label, accept, admit);
  return true;
}

/** What `name` is, when `name(…)` calls something that holds a value or names a
 *  type: the call would be emitted as one of a function nothing declares. */
export function notCallable(
  at: AstNode,
  name: string,
  bound: AstNode | undefined,
  call: PostfixSuffix,
): string | undefined {
  // `Home()` in a ui links to its page, also beside an enum value of that name.
  if (isPostfixChain(at) && resolvePageLink(at)) return undefined;
  // `minutes(5)` is the built-in, also beside a field of that name.
  if (suffixType(call).kind !== "unknown") return undefined;
  if (bound) {
    if (isProperty(bound) || isDerivedProp(bound) || isContainment(bound)) return "a field";
    return isLetStmt(bound) ? "a `let` binding" : undefined;
  }
  const ctx = AstUtils.getContainerOfType(at, isBoundedContext);
  const decl = ctx && contextMembers(ctx).find((m) => "name" in m && m.name === name);
  if (decl) return isAggregate(decl) ? "an aggregate" : undefined;
  return typingFor(at).index.enumsDeclaringValue(name, at).length > 0 ? "an enum value" : undefined;
}

function checkEmit(stmt: EmitStmt, env: Env, accept: ValidationAcceptor): void {
  const ev = stmt.event?.ref;
  if (!ev) return;
  const declared = new Map(ev.fields.map((f) => [f.name, resolveTypeRef(f.type)] as const));
  const seen = new Set<string>();
  for (const f of stmt.fields) {
    seen.add(f.name);
    const expected = declared.get(f.name);
    if (!expected) {
      accept(
        "error",
        diagMessage("loom.emit-unknown-field", {
          evName: ev.name,
          f: f.name,
          suggestion: nearestName(f.name, declared.keys()),
        }),
        {
          node: f,
          property: "name",
          code: "loom.emit-unknown-field",
        },
      );
      continue;
    }
    // Suppress on `unknown` like the sibling gates (`checkAssignOrCall`,
    // `checkDerived`, …): an unresolvable value (e.g. a typo'd bare name)
    // is reported once at its source by `checkUnknownNameRefs` /
    // `checkUnknownMemberAccess`.  Without this guard `checkEmit` was the
    // only typo catch in emit args, and it produced a second, misleading
    // "expects X but got unknown" error (finding 1 / A2.2).
    // Admit literal promotion (`amount: 5` into a `money` field) exactly as
    // `checkPropertyDefault` / `checkDerived` / `:=` do — otherwise emit args
    // reject the same ergonomic numeric-literal forms defaults accept (C1).
    const bad = misfit(
      f.value,
      env,
      (t, e) => isAssignable(t, expected) || canPromoteLiteralTo(e, expected),
    );
    if (bad) {
      accept(
        "error",
        diagMessage("loom.emit-field-type", {
          name: f.name,
          expected: typeToString(expected),
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        { node: f, property: "value", code: "loom.emit-field-type" },
      );
    }
  }
  // A workflow body's omission is reported once, by
  // `loom.workflow-emit-missing-field`.
  const inWorkflow = AstUtils.getContainerOfType(stmt, isWorkflow) !== undefined;
  for (const [name, type] of declared) {
    // An optional field left out is filled with `null` at lowering; a required
    // one has no value to construct the event with.
    if (!seen.has(name) && type.kind !== "optional" && !inWorkflow) {
      accept("error", diagMessage("loom.emit-field-missing", { name }), {
        node: stmt,
        property: "event",
        code: "loom.emit-field-missing",
      });
    }
  }
}

/** `send <Record> { field: value }` — each value fits the record's field.  The
 *  record and its field names are `loom.workflow-send-record`'s. */
function checkSendFields(send: SendRhs, env: Env, accept: ValidationAcceptor): void {
  const ctx = send.target?.context?.ref ?? AstUtils.getContainerOfType(send, isBoundedContext);
  const record = ctx?.members.find((m) => isPayloadDecl(m) && m.name === send.target.record);
  if (!record || !isPayloadDecl(record)) return;
  const types = recordFieldTypes(record);
  for (const field of send.fields) {
    const expected = types.get(field.name);
    if (expected) checkField(field.name, record.name, expected, field, env, accept);
  }
}

/** An assignment whose path goes into a value object, which is immutable: the
 *  model replaces it, which runs its invariants.  The first value object on the
 *  path decides, because it is the one its holder can replace.  A page's state
 *  is no stored value: a write into it renders as a replacement.  Returns true
 *  when it refused. */
function checkAssignInto(stmt: AssignOrCallStmt, env: Env, accept: ValidationAcceptor): boolean {
  if (AstUtils.getContainerOfType(stmt, isUi) || AstUtils.getContainerOfType(stmt, isComponent))
    return false;
  const lv = stmt.target;
  // A head that names a local is `loom.assign-through-local`'s, unless it refers to a part.
  const owner =
    AstUtils.getContainerOfType(stmt, isEntityPart) ??
    AstUtils.getContainerOfType(stmt, isAggregate);
  if (!lv.thisRef && !(owner && declaresDataMember(owner, lv.head))) {
    const bound = env.resolve(lv.head)?.origin;
    if ((isLetStmt(bound) && !isPartReference(bound)) || isParameter(bound)) return false;
  }
  const steps = typingFor(lv).lvalueStepsAt(lv) ?? [];
  const path = [lv.head, ...lv.tail];
  const holder = (i: number): Ty | undefined => {
    const t = steps[i + 1];
    return t?.kind === "optional" ? t.inner : t;
  };
  const first = path.slice(0, -1).findIndex((_, i) => holder(i)?.kind === "valueobject");
  if (first < 0) return checkPartPresent(lv, steps, accept);

  const value = stmt.value?.$cstNode?.text ?? "…";
  const target = path.join(".");
  const last = steps.at(-1);
  const written =
    stmt.op === "+="
      ? `${target} + ${value}`
      : stmt.op === "-="
        ? last && isNumber(last)
          ? `${target} - ${value}`
          : `${target}.where(x => x != ${value})`
        : value;
  // `addr := addr with { geo: addr.geo with { lat: 1 } }`, from the innermost holder out.
  let whole = `${path.at(-1)}: ${written}`;
  for (let i = path.length - 2; i >= first; i--) {
    const at = path.slice(0, i + 1).join(".");
    whole = `${i === first ? `${at} :=` : `${path[i]}:`} ${at} with { ${whole} }`;
  }
  accept(
    "error",
    diagMessage("loom.assign-into-value-object", {
      path: pathString(lv),
      holder: path.slice(0, first + 1).join("."),
      type: typeToString(holder(first)!),
      whole,
    }),
    { node: stmt, property: "target", code: "loom.assign-into-value-object" },
  );
  return true;
}

/** An optional part is written only where a test has found it there, as it is
 *  read.  Returns true when it refused. */
export function checkPartPresent(
  lv: LValue,
  steps: readonly Ty[],
  accept: ValidationAcceptor,
): boolean {
  // The last step of an assignment is the member it writes.
  const holders = lv.call ? steps.slice(1) : steps.slice(1, -1);
  const at = holders.findIndex((t) => t.kind === "optional" && isPartTy(t.inner));
  if (at < 0) return false;
  const holder = [...(lv.thisRef ? ["this"] : []), lv.head, ...lv.tail.slice(0, at)].join(".");
  const path = pathString(lv);
  const type = typeToString(steps[at + 1]!);
  const test = endedNullTest(lv, holder);
  const [ended, endedBy] = [test?.path, test?.by];
  accept(
    "error",
    lv.call
      ? diagMessage("loom.nullable-receiver#call", { path, holder, type, ended, endedBy })
      : diagMessage("loom.nullable-receiver#write", { path, holder, type, ended, endedBy }),
    { node: lv, code: "loom.nullable-receiver" },
  );
  return true;
}

/** `field := value` / `items += value` — the value fits the target the typing
 *  pass resolved, in every body that writes state: an operation, an `apply`, a
 *  workflow, a projection's fold. */
function checkAssignment(
  stmt: AssignOrCallStmt,
  env: Env,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  const target = typingFor(stmt).lvalueStepsAt(stmt.target)?.at(-1);
  if (!target || !stmt.value) return;
  if (checkAssignInto(stmt, env, accept)) return;
  if (stmt.op === ":=") {
    // `createdBy := currentUser` in a `stamp` writes the principal's id.
    const t = typeOf(stmt.value, env);
    if (isStampDecl(stmt.$container) && t.kind === "record" && t.shape.of === "principal") return;
    const bad = misfitting(stmt.value, target, env, admit);
    if (bad)
      accept(
        "error",
        diagMessage("loom.assign-type-mismatch", {
          actual: typeToString(bad.type),
          expected: typeToString(target),
          branch: bad.branch,
        }),
        { node: stmt, property: "value", code: "loom.assign-type-mismatch" },
      );
    return;
  }
  if (target.kind !== "array") {
    // The sum fits what it is written to: `n += e.amount`.  An aggregate's action counts
    // in a number only (`loom.collection-mutation-non-collection`).
    const host = AstUtils.getContainerOfType(stmt, isAggregate);
    if (host && !AstUtils.getContainerOfType(stmt, isApply) && !isNumber(target)) return;
    const added = typeOf(stmt.value, env);
    const operand = canPromoteLiteralTo(stmt.value, target) ? target : added;
    if (target.kind === "unknown" || operand.kind === "unknown") return;
    const op = stmt.op === "+=" ? "+" : "-";
    // An absent total counts from zero.
    const total = target.kind === "optional" ? target.inner : target;
    if (!isAssignable(arithmetic(total, operand, op), total))
      accept(
        "error",
        diagMessage("loom.operator-operand-mismatch", {
          op: stmt.op,
          left: typeToString(target),
          right: typeToString(added),
          hint: "",
        }),
        { node: stmt, property: "value", code: "loom.operator-operand-mismatch" },
      );
    return;
  }
  const bad =
    target.element.kind === "unknown"
      ? undefined
      : misfit(stmt.value, env, (t) => isAssignable(t, target.element));
  if (bad)
    accept(
      "error",
      diagMessage("loom.collection-mutation-element-type", {
        verb: stmt.op === "+=" ? "add" : "remove",
        actual: typeToString(bad.type),
        element: typeToString(target.element),
        branch: bad.branch,
      }),
      { node: stmt, property: "value", code: "loom.collection-mutation-element-type" },
    );
}

type SlotKind = "list" | "bool" | "number" | "string";

/** What a page primitive reads from a named slot, where only one kind of value
 *  makes sense.  `bind:` is read and written: the control's own value type. */
const SLOT_KINDS: Readonly<Record<string, Readonly<Record<string, SlotKind>>>> = {
  Anchor: { to: "string", href: "string" },
  Avatar: { src: "string", alt: "string" },
  Button: { to: "string", disabled: "bool", loading: "bool" },
  DataGrid: { rows: "list" },
  Field: { bind: "string" },
  For: { each: "list" },
  Image: { src: "string", alt: "string" },
  MultilineField: { bind: "string" },
  NumberField: { bind: "number" },
  PasswordField: { bind: "string" },
  Table: {
    rows: "list",
    page: "number",
    totalPages: "number",
    sortKey: "string",
    sortDir: "string",
    filter: "string",
  },
  Toggle: { bind: "bool" },
};

function checkPrimitiveSlot(entry: BuilderEntry, env: Env, accept: ValidationAcceptor): void {
  const call = entry.$container;
  if (!isBuilderCall(call)) return;
  if (!entry.name) {
    if (TEXT_PRIMITIVES.has(call.type)) checkTextValue(call.type, entry, env, accept);
    return;
  }
  const kind = SLOT_KINDS[call.type]?.[entry.name];
  if (!kind) return;
  const bad = misfit(entry.value, env, (t) => {
    const one = t.kind === "optional" ? t.inner : t;
    // A link to a page, and the id a link ends in, are written as a string.
    if (kind === "string") return !isKind(one, "bool") && !isKind(one, "number");
    if (kind === "list") return one.kind === "array" || one.kind === "generic";
    return isKind(one, kind);
  });
  if (bad)
    accept(
      "error",
      diagMessage("loom.ui-slot-type", {
        primitive: call.type,
        slot: entry.name,
        kind,
        actual: typeToString(bad.type),
        branch: bad.branch,
      }),
      { node: entry, property: "value", code: "loom.ui-slot-type" },
    );
}

/** The primitives whose positional value is shown as text. */
const TEXT_PRIMITIVES: ReadonlySet<string> = new Set([
  "Badge",
  "Bold",
  "Heading",
  "Italic",
  "Text",
]);

/** `Text { order }` — a whole row or a list has no text of its own.  A value
 *  object is `loom.valueobject-in-text-slot`'s. */
function checkTextValue(
  primitive: string,
  entry: BuilderEntry,
  env: Env,
  accept: ValidationAcceptor,
): void {
  const bad = misfit(entry.value, env, (t) => {
    const one = t.kind === "optional" ? t.inner : t;
    return one.kind !== "record" && one.kind !== "array";
  });
  if (bad)
    accept(
      "error",
      diagMessage("loom.ui-slot-type#text", {
        primitive,
        actual: typeToString(bad.type),
        branch: bad.branch,
      }),
      { node: entry, property: "value", code: "loom.ui-slot-type" },
    );
}

/** A type `+=` / `-=` counts in. */
export function isNumber(t: Ty): boolean {
  return t.kind === "primitive" && ["int", "long", "decimal", "money"].includes(t.name);
}

const isKind = (t: Ty, kind: "bool" | "number"): boolean =>
  t.kind === "primitive" && (kind === "bool" ? t.name === "bool" : isNumber(t));

/** `state { note: string = "" }` — the initial value fits the field. */
function checkStateInit(
  field: StateField,
  env: Env,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  const declared = resolveTypeRef(field.type);
  const bad = misfitting(field.init, declared, env, admit);
  if (bad)
    accept(
      "error",
      diagMessage("loom.property-default-type-mismatch", {
        name: field.name,
        actual: typeToString(bad.type),
        declared: typeToString(declared),
        branch: bad.branch,
      }),
      { node: field, property: "init", code: "loom.property-default-type-mismatch" },
    );
}

/** `if cond { … }` — the condition is a `bool`. */
function checkCondition(stmt: IfStmt, env: Env, accept: ValidationAcceptor): void {
  const bad = misfit(stmt.cond, env, (t) => t.kind === "primitive" && t.name === "bool");
  if (bad)
    accept(
      "error",
      diagMessage("loom.if-not-bool", { actual: typeToString(bad.type), branch: bad.branch }),
      { node: stmt, property: "cond", code: "loom.if-not-bool" },
    );
}

/** A seed row's literal: an id or a date written as text, as in a test body, an
 *  enum value written as text, as a `raw` row holds it, or a number in an
 *  optional `money` column, which the seeder writes as a decimal. */
const admitSeedLiteral: ArgAdmit = (arg, expected) => {
  if (admitTestLiteral(arg, expected)) return true;
  const t = expected.kind === "optional" ? expected.inner : expected;
  return (
    canPromoteLiteralTo(arg, t) ||
    (isStringLit(arg) &&
      t.kind === "enum" &&
      t.ref?.values.some((v) => v.name === arg.value) === true)
  );
};

/** `Item { name: "a", qty: 1 }` in a `seed` — each literal fits its field.  The
 *  field names are `loom.seed-unknown-field`'s. */
function checkSeedRow(row: SeedRow, accept: ValidationAcceptor): void {
  const agg = row.aggregate?.ref;
  if (!agg) return;
  const types = new Map(chainProperties(agg).map((p) => [p.name, resolveTypeRef(p.type)]));
  checkSeedFields(row.value, agg.name, types, accept);
}

function checkSeedFields(
  value: ObjectLit | undefined,
  owner: string,
  types: ReadonlyMap<string, Ty>,
  accept: ValidationAcceptor,
): void {
  for (const f of value?.fields ?? []) {
    const expected = types.get(f.name);
    if (!expected) continue;
    const one = expected.kind === "optional" ? expected.inner : expected;
    if (isObjectLit(f.value) && one.kind === "valueobject" && one.ref)
      checkSeedFields(f.value, one.name, recordFieldTypes(one.ref), accept);
    else checkField(f.name, owner, expected, f, envForNode(f), accept, admitSeedLiteral);
  }
}

/** An id or an enum value in a `string` column: a row travels as JSON, where
 *  both are text. */
function isTextOnWire(value: Ty, column: Ty): boolean {
  const v = value.kind === "optional" && column.kind === "optional" ? value.inner : value;
  const c = column.kind === "optional" ? column.inner : column;
  return c.kind === "primitive" && c.name === "string" && (v.kind === "id" || v.kind === "enum");
}

/** `select column = expr` — the value fits the column the projection declares. */
function checkProjectionSelects(p: Projection, accept: ValidationAcceptor): void {
  const types = new Map(p.members.filter(isProperty).map((m) => [m.name, resolveTypeRef(m.type)]));
  for (const s of p.selects) {
    const declared = types.get(s.field);
    // An aggregation (`sum(o.total)`) is `loom.projection-aggregate-type-mismatch`'s.
    if (!declared || isAggregateSelect(s)) continue;
    const bad = misfitting(
      s.expr,
      declared,
      envForNode(s.expr),
      (e, column) => isTenantBridge(e, column) || isTextOnWire(typeOf(e, envForNode(e)), column),
    );
    if (bad)
      accept(
        "error",
        diagMessage("loom.projection-select-type", {
          projection: p.name,
          field: s.field,
          declared: typeToString(declared),
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        { node: s, property: "expr", code: "loom.projection-select-type" },
      );
  }
}

/** The type of a call statement's head, when it names a resource serving the
 *  context and nothing nearer. */
function resourceHandle(node: AstNode, name: string, env: Env): Ty | undefined {
  if (env.resolve(name)) return undefined;
  const ref = resourceNamed(node, name);
  return ref && { kind: "record", shape: { of: "resource", ref } };
}

/** The arguments of a resource verb (`files.put(key, body)`), against the verb
 *  vocabulary.  A `json` slot takes anything; a verb the kind does not have, and
 *  any verb of an api-bound handle, is `loom.resource-verb-invalid`'s. */
function checkResourceCall(
  recv: Ty | undefined,
  head: string,
  verb: string,
  call: LValue | MemberSuffix,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  if (recv?.kind !== "record" || recv.shape.of !== "resource") return false;
  const api = recv.shape.ref.kind === "api" ? recv.shape.ref.use?.ref : undefined;
  const row = call.args[0]?.value;
  // A typed call on another deployable's api: its row is named by an id.
  if (isApi(api) && row && typingFor(call).apiRowOperation(api, verb)) {
    if (typeOf(row, env).kind === "optional")
      accept("error", diagMessage("loom.resource-api-args#optional", { name: `${head}.${verb}` }), {
        node: call.args[0]!,
        code: "loom.resource-api-args",
      });
    return true;
  }
  const def = findVerb(recv.shape.ref.kind as DataSourceKind, verb);
  if (!def || isApi(api)) return true;
  const label = `'${head}.${verb}'`;
  if (call.args.length !== def.params.length) {
    reportCount(label, def.params.length, call.args.length, call, accept);
    return true;
  }
  const ordered = bindOrReport(
    def.params.map((p) => p.name),
    call.args,
    label,
    accept,
  );
  def.params.forEach((p, i) => {
    if (ordered && p.type === "string")
      checkArgType(T.prim("string"), ordered[i]!, i, env, label, accept);
  });
  return true;
}

/** The arguments of a by-id read (`Item.get(id)`, `find`, `history`, `events`)
 *  and of a by-key read (`Item.getBy(sku: s)`).  True when `receiver` reads a
 *  repository, whatever the verb: the criterion and retrieval forms are
 *  `repo-verbs.ts`'. */
function checkRepositoryRead(
  chain: PostfixChain,
  receiver: string,
  s: MemberSuffix,
  env: Env,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): boolean {
  const verb = repositoryVerb(s.member);
  if (!verb || env.resolve(receiver)) return false;
  const target = AstUtils.getContainerOfType(chain, isTestBlock)?.target?.ref;
  const ctx = isBoundedContext(target)
    ? target
    : AstUtils.getContainerOfType(chain, isBoundedContext);
  // The receiver is the aggregate's own name, or its repository's.
  const agg = ctx?.members
    .filter(isAggregate)
    .find((a) => a.name === receiver || repositoryName(a.name) === receiver);
  if (!ctx || !agg) return false;
  const label = `'${agg.name}.${s.member}'`;
  if (verb.args === "key") {
    const fields = new Map(chainProperties(agg).map((p) => [p.name, resolveTypeRef(p.type)]));
    s.args.forEach((a, i) => {
      const expected = a.name ? fields.get(a.name) : undefined;
      if (expected) checkArgType(expected, a.value, i, env, label, accept, admit);
    });
    return true;
  }
  const byId = verb.args === "id" || s.member === "find";
  if (!byId) {
    for (const a of s.args) {
      if (!a.name || a.name === "page") continue;
      accept(
        "error",
        diagMessage("loom.call-arg-unknown", { name: a.name, label, params: "page, sort" }),
        { node: a, property: "name", code: "loom.call-arg-unknown" },
      );
    }
    return true;
  }
  const [id, ...more] = s.args;
  // `events` takes its page beside the id.
  if (!id || (more.length > 0 && s.member !== "events")) {
    reportCount(label, 1, s.args.length, s, accept);
    return true;
  }
  refuseArgNames(label, s.args, accept, ["id", "page"]);
  const query = classifyRepoArg(id.value, queryNamesOf(ctx));
  if (query === "criterion" || query === "retrieval") return true;
  checkArgType(T.id(agg), id.value, 0, env, label, accept, admit);
  return true;
}

/** The domain service `name` calls at `node`: its own context's, else one of
 *  the same document, which the caller cannot reach. */
function domainServiceNamed(
  node: AstNode,
  name: string,
): { service: DomainService; foreign: BoundedContext | undefined } | undefined {
  const here = AstUtils.getContainerOfType(node, isBoundedContext);
  const named = (domainServicesOf(AstUtils.findRootNode(node)).get(name) ?? []).map((service) => ({
    service,
    home: AstUtils.getContainerOfType(service, isBoundedContext),
  }));
  const own = named.find((s) => s.home === here);
  if (own) return { service: own.service, foreign: undefined };
  // The caller's own declaration of that name is meant before another context's.
  if (here && contextMembers(here).some((m) => "name" in m && m.name === name)) return undefined;
  const other = named[0];
  return other && { service: other.service, foreign: here ? other.home : undefined };
}

/** A document's domain services by name.  Indexed once per document: every
 *  member call of the model asks. */
const domainServicesByRoot = new WeakMap<AstNode, ReadonlyMap<string, DomainService[]>>();
function domainServicesOf(root: AstNode): ReadonlyMap<string, DomainService[]> {
  let index = domainServicesByRoot.get(root);
  if (!index) {
    const built = new Map<string, DomainService[]>();
    for (const n of AstUtils.streamAst(root)) {
      if (isDomainService(n)) built.set(n.name, [...(built.get(n.name) ?? []), n]);
    }
    domainServicesByRoot.set(root, built);
    index = built;
  }
  return index;
}

/** Arity + per-argument type check for a resolved domain call (`bump("hi")`,
 *  `o.bump(a)`) — the statement-call twin of `checkAsyncEffectArgs` /
 *  `checkEmit`.  The callee is already resolved to an operation / function
 *  with a fixed, all-required param list (the grammar has no optional/defaulted
 *  params), so the discipline mirrors the sibling gates: strict arity, then
 *  per-arg `isAssignable` with `unknown`-suppression (a typo'd bare arg is
 *  reported once at its source) + numeric-literal promotion (`bump(5)` into a
 *  `money`/`decimal` param).  On an arity mismatch we stop before the per-arg
 *  loop — the positions do not line up, so per-arg type errors would be
 *  noise. */
/** An extra per-argument admission a call site layers over `isAssignable` +
 *  numeric-literal promotion — the test body's literal coercion, below. */
export type ArgAdmit = (arg: Expression, expected: Ty) => boolean;

/** The language-side mirror of `decideLiteralCoercion`
 *  (`src/generator/_test/arg-coercion.ts` — not importable here, layering): a
 *  bare STRING literal in an `X id` / `datetime` / `date` position, optional or not, is
 *  coerced by every backend's test emitter, so it type-checks in a test body. */
export const admitTestLiteral: ArgAdmit = (arg, expected) => {
  if (!isStringLit(arg)) return false;
  const t = expected.kind === "optional" ? expected.inner : expected;
  return (
    t.kind === "id" || (t.kind === "primitive" && (t.name === "datetime" || t.name === "date"))
  );
};

/** One argument against its parameter's type: suppressed on `unknown`, with
 *  numeric-literal promotion. */
function checkArgType(
  expected: Ty,
  arg: Expression,
  i: number,
  env: Env,
  label: string,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  const bad = misfitting(arg, expected, env, admit);
  if (!bad) return;
  accept(
    "error",
    diagMessage("loom.call-arg-type", {
      i: i + 1,
      label,
      expected: typeToString(expected),
      actual: typeToString(bad.type),
      branch: bad.branch,
    }),
    { node: arg, code: "loom.call-arg-type" },
  );
}

/** Per-argument type check, over the overlap of params and args. */
function checkArgTypesPositional(
  params: readonly Parameter[],
  args: readonly Expression[],
  env: Env,
  label: string,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  params.slice(0, args.length).forEach((p, i) => {
    checkArgType(paramType(p), args[i]!, i, env, label, accept, admit);
  });
}

function reportCount(
  label: string,
  expected: number,
  got: number,
  node: AstNode,
  accept: ValidationAcceptor,
): void {
  accept(
    "error",
    diagMessage("loom.call-arg-count", {
      label,
      length: expected,
      length2: expected === 1 ? "" : "s",
      argsLength: got,
    }),
    { node, code: "loom.call-arg-count" },
  );
}

/** The values of a call with as many arguments as parameters, in the parameters' order, or
 *  `undefined` after reporting a name that is no parameter or one given twice. */
function bindOrReport(
  names: readonly string[],
  callArgs: readonly CallArg[],
  label: string,
  accept: ValidationAcceptor,
): Expression[] | undefined {
  const bound = bindCallArgs(names, callArgs);
  for (const i of bound.unknown) {
    accept(
      "error",
      diagMessage("loom.call-arg-unknown", {
        name: callArgs[i]!.name,
        label,
        params: names.join(", "),
      }),
      { node: callArgs[i]!, property: "name", code: "loom.call-arg-unknown" },
    );
  }
  for (const i of bound.duplicate) {
    const at = callArgs[i]!;
    accept(
      "error",
      diagMessage("loom.call-arg-duplicate", {
        label,
        param: at.name ?? names[i] ?? String(i + 1),
      }),
      { node: at, code: "loom.call-arg-duplicate" },
    );
  }
  if (bound.unknown.length > 0 || bound.duplicate.length > 0) return undefined;
  return bound.byParam.flatMap((i) => (i === undefined ? [] : [callArgs[i]!.value]));
}

/** Refuse a name on an argument of a callee that takes its arguments by position.  `names`
 *  are the ones each position may still be written with (`Order.get(id: x)`). */
export function refuseArgNames(
  label: string,
  args: readonly CallArg[],
  accept: ValidationAcceptor,
  names: readonly string[] = [],
): void {
  args.forEach((a, i) => {
    if (!a.name || a.name === names[i]) return;
    accept("error", diagMessage("loom.call-arg-unknown#positional", { name: a.name, label }), {
      node: a,
      property: "name",
      code: "loom.call-arg-unknown",
    });
  });
}

export function checkCallArgs(
  params: Parameter[],
  callArgs: readonly CallArg[],
  env: Env,
  label: string,
  node: AstNode,
  accept: ValidationAcceptor,
  admit?: ArgAdmit,
): void {
  // A call without a receiver runs inside the aggregate, which has no request.
  const onRow = !(isAssignOrCallStmt(node) && node.target.tail.length === 0);
  if (onRow && isPatchOperation(params[0]?.$container)) {
    const checkArg = (param: Parameter, value: Expression): void =>
      checkArgTypesPositional([param], [value], env, label, accept, admit);
    if (checkPatchCall(params, callArgs, env, label, node, accept, checkArg)) return;
  }
  if (callArgs.length !== params.length) {
    reportCount(label, params.length, callArgs.length, node, accept);
    return;
  }
  const ordered = bindOrReport(
    params.map((p) => p.name),
    callArgs,
    label,
    accept,
  );
  if (!ordered) return;
  // Type-check each argument against the parameter it is bound to.
  checkArgTypesPositional(params, ordered, env, label, accept, admit);
}
