// Type-system checks — binary operand compatibility, primitive
// conversions, and the leaf type-gates for property checks,
// invariants, derived fields, and function bodies.

import { type AstNode, AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type CollectionOpSignature,
  collectionOp,
  collectionOpArity,
  renderCollectionSignature,
} from "../../util/collection-ops.js";
import { parseFormatPattern, TIME_FIELDS } from "../../util/format-pattern.js";
import { intrinsicMatcherSig, isIntrinsicMatcher } from "../../util/intrinsic-matchers.js";
import { intrinsicFor, intrinsicMinArity, intrinsicsForReceiver } from "../../util/intrinsics.js";
import { isMoneyZeroCall } from "../../util/money-algebra.js";
import { PRINCIPAL_COPY_MEMBER } from "../../util/observe-ambient.js";
import { parseMethod } from "../../util/parse-methods.js";
import { CURRENT_TENANT_ACCESSOR } from "../../util/principal.js";
import { TENANT_FIELD } from "../../util/tenant-names.js";
import {
  isValueObjectEqualsIntrinsic,
  valueObjectEqualsSignature,
} from "../../util/value-object-intrinsics.js";
import { roleNamed, roleOperands } from "../catalogue.js";
import { endedNullTest } from "../ended-null-test.js";
import type {
  Aggregate,
  BinaryChain,
  DerivedProp,
  EntityPart,
  Expression,
  FunctionDecl,
  IfStmt,
  Invariant,
  MemberSuffix,
  Model,
  Parameter,
  PostfixChain,
  PrimitiveConversion,
  Property,
  Statement,
  TernaryExpr,
} from "../generated/ast.js";
import {
  isAggregate,
  isBinaryChain,
  isBoolLit,
  isBoundedContext,
  isComponent,
  isContainment,
  isCreate,
  isCriterion,
  isDerivedProp,
  isDestroy,
  isEntityPart,
  isEnumDecl,
  isFunctionDecl,
  isIfStmt,
  isLambda,
  isLetStmt,
  isMemberSuffix,
  isNameRef,
  isObserveDecl,
  isParameter,
  isPolicyDecl,
  isPostfixChain,
  isPreconditionStmt,
  isProperty,
  isRequiresStmt,
  isReturnStmt,
  isStringLit,
  isTernaryExpr,
  isTestE2E,
  isUi,
  isUnaryExpr,
  isValueObject,
  type UnaryExpr,
} from "../generated/ast.js";
import { isWellFormedMoneyLiteral, moneyLiteralText } from "../money-literal.js";
import { isAnyOperation } from "../operation-decl.js";
import { tenancyAt, tenancyDecls } from "../tenancy-scope.js";
import {
  absentPrimitiveMember,
  absentRecordMember,
  absentUserClaim,
  comparable,
  type Env,
  envForNode,
  isAssignable,
  makeEnv,
  resolveTypeRef,
  responseWithout,
  suffixType,
  T,
  type Ty,
  ternaryJoin,
  typeOf,
  typeToString,
} from "../type-system.js";
import { moneyOperand } from "../typing/elaborate.js";
import { typingFor } from "../typing/shared.js";
import {
  canPromoteLiteralTo,
  checkRuleNaming,
  envForAggregate,
  envForPart,
  isInfallibleConversion,
} from "./_shared.js";
import { type Misfit, misfit, notBool } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

// ---------------------------------------------------------------------------
// Binary operand-compatibility check.
//
// Loom's type-system layer (`typeOf`) already detects invalid
// binary expressions — the typing pass's fold types them `unknown` for
// mixes like `string + int`, `bool + decimal`, `money + decimal` —
// but every downstream gate that consumes a typed expression
// (`checkDerived`, `checkAssignOrCall`, etc.) suppresses errors
// when `actual.kind === "unknown"` to avoid cascading from upstream
// resolution failures.  That suppression is correct for the
// "couldn't figure it out" case (broken ref, missing member) but
// silently swallows the "this expression IS invalid" case — the
// exact bug the type-system is meant to catch.
//
// This pass walks every binary node in the model and emits an
// explicit diagnostic for operand combinations the type-system
// rejects (rather than letting the unknown propagate into the
// suppression).  Three classes:
//
//   • Arithmetic (`+ - * / %`)  — the fold's result is
//     unknown.  Covers numeric / string mismatches, money / non-
//     money mixes outside the closed rules, etc.
//   • Comparison (`== != < <= > >=`) — operand types aren't
//     `comparable`.  typeOf always returns bool for these (no
//     "unknown" signal); without this rule, `string == int` would
//     silently typecheck.
//   • Logical (`&& ||`) — both operands must be bool.
//
// Cascade prevention: skips when either operand type is already
// unknown (an upstream checker has reported it; the second
// diagnostic here would duplicate the noise).
//
// Audit confirms zero impact on the existing example / fixture
// corpus (see `scripts/audit-binary-operands.mts`); pre-#506
// every silent-invalid expression had to be hand-fixed via a
// per-feature validator pass (e.g. the money rule that this
// function replaces).
// ---------------------------------------------------------------------------

/** A `File`'s wire-reference fields — the shape the boundary emits and the
 *  frontend prop declares (`_frontend/component-prop-type.ts::FILE_REF_TS`).
 *  Readable in a page / component body; not in domain logic. */
const FILE_WIRE_FIELDS: ReadonlySet<string> = new Set(["url", "key", "contentType", "size"]);

/** True when `node` sits inside a `ui` or a `component` — the frontend
 *  subtree, where a `File` prop is a real object rather than an opaque
 *  reference.  Mirrors `builder-call.ts`'s helper of the same name. */
function inFrontendDecl(node: AstNode): boolean {
  return (
    AstUtils.getContainerOfType(node, isUi) !== undefined ||
    AstUtils.getContainerOfType(node, isComponent) !== undefined
  );
}

export function checkBinaryOperands(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (isUnaryExpr(node)) checkUnaryOperand(node, accept);
    if (!isBinaryChain(node)) continue;
    checkSingleBinaryOperands(node, accept);
  }
}

/** `!x` takes a `bool`, `-x` a number, a `money` or a `Money`. */
function checkUnaryOperand(node: UnaryExpr, accept: ValidationAcceptor): void {
  const numeric = ["int", "long", "decimal", "money", "duration"];
  const bad = misfit(node.operand, envForNode(node), (t) =>
    node.op === "!"
      ? t.kind === "primitive" && t.name === "bool"
      : (t.kind === "primitive" && numeric.includes(t.name)) || moneyOperand(t) === "money",
  );
  if (!bad) return;
  accept(
    "error",
    diagMessage("loom.operator-operand-mismatch#unary", {
      op: node.op,
      actual: typeToString(bad.type),
      expected: node.op === "!" ? "a 'bool'" : "a number",
    }),
    { node, property: "operand", code: "loom.operator-operand-mismatch" },
  );
}

/** Reject member access on a `slot`-typed receiver — slots are
 *  opaque JSX values with no addressable fields.  Without this
 *  check, `heading.foo` on a `(heading: slot)` param silently
 *  cascades to `T.unknown` and produces either a generic
 *  "unknown member" error or no error at all (depending on the
 *  surrounding type-aware suppression).  Emits a precise
 *  diagnostic at the member position pointing the author at the
 *  type mistake. */
export function checkSlotMemberAccess(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node)) continue;
    const chain = node as PostfixChain;
    const env = envForNode(chain);
    let recvType = typeOf(chain.head, env);
    let flagged = false;
    for (const suffix of chain.suffixes) {
      if (!flagged && recvType.kind === "slot" && isMemberSuffix(suffix)) {
        const ms = suffix as MemberSuffix;
        accept("error", diagMessage("loom.slot-member-access", { member: ms.member }), {
          node: ms,
          property: "member",
          code: "loom.slot-member-access",
        });
        flagged = true;
        // Cascade suppression for the rest of this chain — one
        // diagnostic per offending access is enough.
      }
      recvType = suffixType(suffix);
    }
  }
}

/** Reject access to a member that doesn't exist on a fully-resolved record
 *  receiver — `order.totl`, `paid.amont`, `this.noSuchField`.  Without this
 *  an undefined-field access cascades silently to `T.unknown`, and because
 *  the operand validators suppress on `unknown` (anti-double-reporting), the
 *  typo produces *no* diagnostic anywhere.  Fail-open by construction
 *  (`absentRecordMember`): fires only when the receiver is a record we can
 *  fully enumerate (aggregate / entity / value object / event / payload, or
 *  an `X id` resolving to one) and the member is definitively absent — never
 *  on arrays (collection ops), primitives (`.length`), magic identifiers, or
 *  any receiver that already typed as `unknown`. */
/** The ops that fold a collection into one value through a lambda.  None has a
 *  renderable bare form — `prices.sum` types as a value but emits a
 *  non-existent `.sum` property; the documented form is `xs.sum(x => …)`. */
const isReducer = (op: CollectionOpSignature): boolean =>
  op.returns === "total" || op.returns === "extremum" || op.returns === "mean";

const isReducerName = (name: string): boolean => {
  const op = collectionOp(name);
  return op !== undefined && isReducer(op);
};

/** A chain `E.m` whose head is a bare name that is not a typed binding but
 *  names enum(s) declared in this document, none of which declares `m`.
 *  Fail-open: several same-named enums count as the union of their values, and
 *  a name with no enum in the document is never reported here. */
function absentQualifiedEnumValue(
  chain: PostfixChain,
  headType: Ty,
): { suffix: MemberSuffix; member: string; enumName: string } | undefined {
  if (!isNameRef(chain.head) || headType.kind !== "unknown") return undefined;
  const first = chain.suffixes[0];
  if (!first || !isMemberSuffix(first) || first.call) return undefined;
  const enumName = chain.head.name;
  const values = enumValuesByName(AstUtils.findRootNode(chain)).get(enumName);
  if (!values || values.has(first.member)) return undefined;
  return { suffix: first, member: first.member, enumName };
}

/** Per-root index of enum name → the union of its declared values, built
 *  once per document root so the check stays linear in model size (a
 *  re-parse yields a new root, which invalidates the entry). */
const ENUM_VALUES_BY_ROOT = new WeakMap<AstNode, Map<string, Set<string>>>();
function enumValuesByName(root: AstNode): Map<string, Set<string>> {
  let index = ENUM_VALUES_BY_ROOT.get(root);
  if (!index) {
    index = new Map();
    for (const n of modelContents(root)) {
      if (!isEnumDecl(n)) continue;
      const values = index.get(n.name) ?? new Set<string>();
      for (const v of n.values) values.add(v.name);
      index.set(n.name, values);
    }
    ENUM_VALUES_BY_ROOT.set(root, index);
  }
  return index;
}

export function checkUnknownMemberAccess(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node)) continue;
    const chain = node as PostfixChain;
    // `currentTenant.<m>` — the operating-scope accessor's surface is
    // owned by `loom.tenant-context-surface` (validators/tenancy.ts), which
    // admits no member; it types against the principal record, so
    // without this an unknown member would ALSO read as an undeclared claim.
    if (isNameRef(chain.head) && chain.head.name === CURRENT_TENANT_ACCESSOR) continue;
    // A `test e2e` body reads RESPONSE fields through the generated client;
    // `loom.e2e-unknown-response-field` (IR) owns those, and its message names
    // the call and what the body can carry.
    if (AstUtils.getContainerOfType(chain, isTestE2E)) continue;
    const env = envForNode(chain);
    let recvType = typeOf(chain.head, env);
    // `Status.live` — a qualified enum value whose member the enum does not
    // declare.  The head `Status` is a bare name (no type), so the record
    // gate below never sees it; the lowerer then leaves the access
    // unresolved and the backends emit a non-existent member.
    const absentEnumValue = absentQualifiedEnumValue(chain, recvType);
    if (absentEnumValue) {
      accept(
        "error",
        diagMessage("loom.unknown-member", {
          member: absentEnumValue.member,
          record: absentEnumValue.enumName,
        }),
        { node: absentEnumValue.suffix, property: "member", code: "loom.unknown-member" },
      );
      continue;
    }
    for (const suffix of chain.suffixes) {
      if (isMemberSuffix(suffix)) {
        const ms = suffix as MemberSuffix;
        // Test-assertion matchers (`expect(x).toThrow()` / `.toBe(…)`) are an
        // intrinsic surface, not domain members — they may sit on any receiver
        // type (a value-object `expect(Money{…}).toThrow()` included), so the
        // matcher terminates the chain rather than reporting an unknown member.
        if (intrinsicMatcherSig(ms.member)) break;
        // The negated form `expect(x).not.toBe(…)`: `.not` is the matcher's
        // prefix, not a member of `x`'s type.
        if (ms.member === "not" && !ms.call) {
          const next = chain.suffixes[chain.suffixes.indexOf(suffix) + 1];
          if (next && isMemberSuffix(next) && intrinsicMatcherSig(next.member)) break;
        }
        // Bare collection aggregation (`prices.sum`, no lambda call) — admitted
        // by the type system but unrenderable.  Reject with the lambda form (C11).
        if (recvType.kind === "array" && !ms.call && isReducerName(ms.member)) {
          accept("error", diagMessage("loom.bare-collection-accessor", { member: ms.member }), {
            node: ms,
            property: "member",
            code: "loom.bare-collection-accessor",
          });
          break;
        }
        // `currentUser.<undeclared-claim>` — the principal is the one record
        // whose member typing fails OPEN (unknown ⇒ `string`), so without this
        // the bad claim reaches the generated backend verbatim and breaks its
        // own compile.  Its own code, not `loom.unknown-member`: the fix is to
        // declare the claim in `user { }`, not to correct a typo on a domain
        // record, and the message has to say so.
        //
        // SOURCE-WRITTEN ACCESSES ONLY (`ms.$cstNode`).  A capability / macro
        // splice carries no CST node, and a claim it reads is not text the
        // author wrote: the `tenantOwned` capability reads the claim
        // `tenant: user.<claim>` declares, or `tenantId` when the workspace
        // declares no tenancy, and the tenancy checks own that pairing.  A
        // hand-written access always has a CST node, and where a macro CLONES
        // a user expression the original still carries its own CST and is
        // reported exactly once.
        // `currentUser.copy` is the copy of the caller in an `observe` body.
        const observerCopy =
          ms.member === PRINCIPAL_COPY_MEMBER && !!AstUtils.getContainerOfType(ms, isObserveDecl);
        const claims =
          ms.$cstNode && !observerCopy
            ? absentUserClaim(
                recvType,
                ms.member,
                typingFor(chain).index.hasTenantMembership(chain),
              )
            : undefined;
        if (claims) {
          const declared =
            recvType.kind === "record" &&
            recvType.shape.of === "principal" &&
            recvType.shape.ref !== undefined;
          accept(
            "error",
            declared
              ? diagMessage("loom.unknown-user-claim", {
                  member: ms.member,
                  claims: claims.length ? claims.join(", ") : "(none)",
                })
              : diagMessage("loom.unknown-user-claim#no-user-block", { member: ms.member }),
            { node: ms, property: "member", code: "loom.unknown-user-claim" },
          );
          break;
        }
        // A BARE member read on a PRIMITIVE receiver — the last fail-open
        // hole in this funnel.  The CALL form has been gated since the stdlib
        // landed (`loom.intrinsic-unknown`, `checkIntrinsicCalls` below), but
        // a bare `s.totallyMadeUp` / `n.alsoInvented` / `m.amount` typed as
        // `unknown`, every operand validator suppressed on `unknown`
        // (anti-double-reporting), and the invented member reached the
        // emitters verbatim.  node/.NET/Java then failed their OWN compile;
        // python/elixir did NOT — `m.amount` is an `AttributeError` /
        // `KeyError` on a Decimal at request time, and on a dynamically-typed
        // read path an `invariant m.amount > 0` is a business rule that never
        // fires.  Routed through the SAME member table the call form uses
        // (`intrinsicsForReceiver` + `PRIMITIVE_FIELDS`), not a second one.
        //
        // Calls are left to `checkIntrinsicCalls` — it owns arity, argument
        // types and the nullable-receiver deref, and reports them under their
        // own codes.  Bare reads of a name that IS reachable (`s.trim` without
        // its parens) are likewise its business (`loom.intrinsic-bare`):
        // `absentPrimitiveMember` resolves those, so one mistake still yields
        // exactly one diagnostic.
        const prim = ms.call ? undefined : absentPrimitiveMember(recvType, ms.member);
        if (prim) {
          const known = prim.known.length
            ? ` Available on '${prim.prim}': ${prim.known.join(", ")}.`
            : "";
          // Three primitives get their OWN wording, because for each of them
          // the fix is not "correct the spelling" and the generic
          // "a primitive has no fields" line would send the author looking
          // for a typo that isn't there:
          //   • `money` — the author wanted a record (`.amount`/`.currency`);
          //   • `json`  — the interior is deliberately unmodelled;
          //   • `File`  — it HAS a fixed wire shape (`{url, key, …}`), it is
          //     just not readable from an expression; `FileLink` renders it.
          // One `accept` per variant, each with the key and the `code:`
          // spelled out inline — `diagnostic-catalog.test.ts` reads the call
          // site, so a message hidden behind a local is invisible to it.
          if (prim.prim === "money") {
            accept(
              "error",
              diagMessage("loom.unknown-primitive-member#money", { member: ms.member, known }),
              { node: ms, property: "member", code: "loom.unknown-primitive-member" },
            );
          } else if (prim.prim === "json") {
            accept(
              "error",
              diagMessage("loom.unknown-primitive-member#json", { member: ms.member }),
              {
                node: ms,
                property: "member",
                code: "loom.unknown-primitive-member",
              },
            );
          } else if (prim.prim === "File" && FILE_WIRE_FIELDS.has(ms.member)) {
            // A `File`'s four wire fields ARE readable in a FRONTEND body and
            // nowhere else, so the refusal is scoped rather than absolute.
            //
            // The emitted component prop is that object literally —
            // `doc: { url: string; key: string; contentType: string; size: number }`
            // (`component-prop-type.ts::FILE_REF_TS`) — so `Text { doc.url }`
            // renders `<Text>{doc.url}</Text>` and type-checks. Refusing it
            // rejected a model whose generated code was correct.
            //
            // In DOMAIN logic the reverse holds and the refusal stands: no
            // backend exposes the members, so `.url` in an invariant reaches
            // the generated code verbatim — node/.NET/Java fail their own
            // compile, python and elixir do not, and the invariant silently
            // never fires. Same asymmetry `builder-call.ts::inFrontendDecl`
            // already draws, for the same reason.
            if (!inFrontendDecl(ms)) {
              accept(
                "error",
                diagMessage("loom.unknown-primitive-member#file", { member: ms.member }),
                {
                  node: ms,
                  property: "member",
                  code: "loom.unknown-primitive-member",
                },
              );
            }
          } else if (prim.prim === "File") {
            accept(
              "error",
              diagMessage("loom.unknown-primitive-member#file", { member: ms.member }),
              {
                node: ms,
                property: "member",
                code: "loom.unknown-primitive-member",
              },
            );
          } else {
            accept(
              "error",
              diagMessage("loom.unknown-primitive-member", {
                member: ms.member,
                prim: prim.prim,
                known,
              }),
              { node: ms, property: "member", code: "loom.unknown-primitive-member" },
            );
          }
          break;
        }
        const record = absentRecordMember(recvType, ms.member);
        if (record) {
          accept("error", diagMessage("loom.unknown-member", { member: ms.member, record }), {
            node: ms,
            property: "member",
            code: "loom.unknown-member",
          });
          // Stop walking this chain — the receiver is now indeterminate and
          // any further suffix would cascade off the unresolved access.
          break;
        }
        const response = inFrontendDecl(ms) ? responseWithout(recvType, ms.member) : undefined;
        if (response) {
          accept(
            "error",
            diagMessage("loom.unknown-member#not-answered", { member: ms.member, response }),
            { node: ms, property: "member", code: "loom.unknown-member" },
          );
          break;
        }
        if (ms.call && ms.sorted && ms.member === "sortBy") checkSortKeys(ms, recvType, accept);
      }
      recvType = suffixType(suffix);
    }
  }
}

/** Numeric primitives an `avg(λ)` projection may average over. */
const AVG_NUMERIC_PRIMITIVES: ReadonlySet<string> = new Set(["int", "long", "decimal", "money"]);

/** AST-level gate for `avg(λ)`.  Unlike `min`/`max`, `avg` DESUGARS during
 *  lowering to `count == 0 ? null : sum(λ) / count` — so the IR validator
 *  (which runs post-lowering) never sees an `avg` node.  The two checks it
 *  would otherwise carry must therefore fire here, at the AST level:
 *   • `loom.avg-non-numeric` — the λ-body must be int/long/decimal/money;
 *     an average of anything else is meaningless.
 *   • `loom.collection-op-in-ui` — like the other reducing collection ops
 *     (`min`/`max`/`sortBy`/…), `avg` has no renderable page-body form.
 *  Fail-open on an `unknown` λ-body (an upstream checker already reported it). */
/** The key paths of an in-memory multi-key sort (`xs.sortBy(sort: [a.b])`)
 *  are member reads over the element, so an absent member is refused as it is
 *  in `x => x.a.b`. */
function checkSortKeys(ms: MemberSuffix, recvType: Ty, accept: ValidationAcceptor): void {
  const list = recvType.kind === "optional" ? recvType.inner : recvType;
  if (list.kind !== "array") return;
  for (const item of ms.sort) {
    let t: Ty = list.element;
    for (const seg of item.path.segments) {
      const prim = absentPrimitiveMember(t, seg.name);
      if (prim) {
        const known = prim.known.length
          ? ` Available on '${prim.prim}': ${prim.known.join(", ")}.`
          : "";
        accept(
          "error",
          diagMessage("loom.unknown-primitive-member", {
            member: seg.name,
            prim: prim.prim,
            known,
          }),
          { node: seg, property: "name", code: "loom.unknown-primitive-member" },
        );
        break;
      }
      const record = absentRecordMember(t, seg.name);
      if (record) {
        accept("error", diagMessage("loom.unknown-member", { member: seg.name, record }), {
          node: seg,
          property: "name",
          code: "loom.unknown-member",
        });
        break;
      }
      t = typingFor(seg).synthAt(seg) ?? T.unknown;
    }
  }
}

export function checkAvgProjection(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node)) continue;
    const chain = node as PostfixChain;
    const env = envForNode(chain);
    let recvType = typeOf(chain.head, env);
    for (const suffix of chain.suffixes) {
      if (isMemberSuffix(suffix) && suffix.member === "avg" && recvType.kind === "array") {
        const ms = suffix as MemberSuffix;
        const elem = recvType.element;
        // UI page-body position — no renderable frontend form (parity with the
        // IR-level `loom.collection-op-in-ui` gate the desugar bypasses).
        if (AstUtils.getContainerOfType(ms, isUi)) {
          accept("error", diagMessage("loom.collection-op-in-ui#avg"), {
            node: ms,
            property: "member",
            code: "loom.collection-op-in-ui",
          });
        }
        // λ-body must be a numeric primitive.
        const lambdaArg = ms.args[0]?.value;
        if (lambdaArg && isLambda(lambdaArg) && lambdaArg.body) {
          const lambdaEnv = makeEnv(
            env,
            new Map([[lambdaArg.param, { type: elem, origin: lambdaArg }]]),
          );
          const bodyT = typeOf(lambdaArg.body, lambdaEnv);
          if (
            bodyT.kind !== "unknown" &&
            !(bodyT.kind === "primitive" && AVG_NUMERIC_PRIMITIVES.has(bodyT.name))
          ) {
            accept("error", diagMessage("loom.avg-non-numeric"), {
              node: ms,
              property: "member",
              code: "loom.avg-non-numeric",
            });
          }
        }
      }
      recvType = suffixType(suffix);
    }
  }
}

/** `<vo>.equals(other)` (src/util/value-object-intrinsics.ts) — the same
 *  call-shape judgements `checkIntrinsicCalls` makes for a scalar intrinsic,
 *  under the same `loom.intrinsic-*` codes: a call (not a bare member), with
 *  exactly one positional argument of the SAME value object type.  Fail-open on an `unknown` argument.  Returns true when it
 *  reported (the caller stops walking the chain). */
function checkValueObjectEquals(
  ms: MemberSuffix,
  vo: Extract<Ty, { kind: "valueobject" }>,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  const signature = valueObjectEqualsSignature(vo.name);
  if (!ms.call) {
    accept(
      "error",
      diagMessage("loom.intrinsic-bare", {
        member: ms.member,
        signature: signature.split("):")[0],
      }),
      { node: ms, property: "member", code: "loom.intrinsic-bare" },
    );
    return true;
  }
  if (ms.args.length !== 1) {
    accept(
      "error",
      diagMessage("loom.intrinsic-arity", { member: ms.member, expected: "1", signature }),
      { node: ms, property: "args", code: "loom.intrinsic-arity" },
    );
    return true;
  }
  const argWrap = ms.args[0]!;
  if (argWrap.name) {
    accept("error", diagMessage("loom.intrinsic-named-arg", { member: ms.member }), {
      node: argWrap,
      property: "name",
      code: "loom.intrinsic-named-arg",
    });
    return true;
  }
  const bad = misfit(argWrap.value, env, (t) => isAssignable(t, vo));
  if (bad) {
    accept(
      "error",
      diagMessage("loom.intrinsic-arg-type", {
        member: ms.member,
        i: 1,
        actual: typeToString(bad.type),
        signature,
        expected: typeToString(vo),
        branch: bad.branch,
      }),
      { node: argWrap, property: "value", code: "loom.intrinsic-arg-type" },
    );
    return true;
  }
  return false;
}

/** The one call check of a collection op, read off its catalogue row
 *  (src/util/collection-ops.ts): arity, named arguments and argument types.
 *  Lowering and every renderer read only the parameters a row declares, so
 *  anything else — `xs.first(pred)`, `xs.count(pred)` — would validate and
 *  answer as if it were not there.  `result` is the call's own type.  Returns
 *  true when it reported. */
function checkCollectionCall(
  ms: MemberSuffix,
  element: Ty,
  result: Ty,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  const report = (
    code: "loom.intrinsic-arity" | "loom.intrinsic-arg-type" | "loom.intrinsic-named-arg",
    message: string,
    node: AstNode = ms,
  ): boolean => {
    accept("error", message, { node, code });
    return true;
  };
  if (ms.member === "length") {
    return report("loom.intrinsic-arity", diagMessage("loom.intrinsic-arity#length-call"));
  }
  const op = collectionOp(ms.member);
  if (!op) return false;
  const named = new Set(op.params.filter((p) => p.named).map((p) => p.name));
  const positional = ms.args.filter((a) => !a.name || !named.has(a.name));
  const stray = positional.find((a) => a.name);
  if (stray) {
    return report(
      "loom.intrinsic-named-arg",
      diagMessage("loom.intrinsic-named-arg", { member: ms.member }),
      stray,
    );
  }
  const got = positional.length;
  // The multi-key form carries its keys in the `sort:` slot and reads nothing else.
  if (op.sortKeys && ms.sorted) {
    return (
      got > 0 &&
      report("loom.intrinsic-arity", diagMessage("loom.intrinsic-arity#sort-keys", { got }))
    );
  }
  const { min, max } = collectionOpArity(op);
  if (got > max && max === 0 && (op.returns === "element" || op.returns === "element?")) {
    return report(
      "loom.intrinsic-arity",
      diagMessage("loom.intrinsic-arity#element-pick", { member: ms.member, got }),
    );
  }
  if (got < min || got > max) {
    return report(
      "loom.intrinsic-arity",
      diagMessage("loom.intrinsic-arity#collection", {
        member: ms.member,
        expected: min === max ? `${min}` : `${min}–${max}`,
        got,
        signature: renderCollectionSignature(op),
      }),
    );
  }
  let next = 0;
  for (const arg of ms.args) {
    const param = arg.name
      ? op.params.find((p) => p.named && p.name === arg.name)
      : op.params.filter((p) => !p.named)[next++];
    if (!param) continue;
    if (param.kind === "flag") {
      if (isBoolLit(arg.value)) continue;
      return report(
        "loom.intrinsic-arg-type",
        diagMessage("loom.intrinsic-arg-type#desc-literal"),
        arg,
      );
    }
    if (param.kind === "result") {
      const t = result.kind === "optional" ? result.inner : result;
      // `zero:` is read by the Money fold alone.
      if (t.kind === "unknown" || moneyOperand(t) === "money") continue;
      return report("loom.intrinsic-arity", diagMessage("loom.intrinsic-arity#zero"), arg);
    }
    const expected: Ty =
      param.kind === "int" ? T.prim("int") : param.kind === "string" ? T.prim("string") : element;
    const bad: Misfit | undefined =
      param.kind === "lambda"
        ? isLambda(arg.value)
          ? undefined
          : { node: arg.value, type: typeOf(arg.value, env) }
        : misfit(
            arg.value,
            env,
            (t, e) =>
              isAssignable(t, expected) ||
              canPromoteLiteralTo(e, expected) ||
              (param.kind === "element" && comparable(t, expected)),
          );
    if (!bad) continue;
    return report(
      "loom.intrinsic-arg-type",
      diagMessage("loom.intrinsic-arg-type", {
        member: ms.member,
        i: next,
        actual: typeToString(bad.type),
        signature: renderCollectionSignature(op),
        expected: param.kind === "lambda" ? "a lambda" : typeToString(expected),
        branch: bad.branch,
      }),
      arg,
    );
  }
  return false;
}

/** A collection op written without the parentheses it needs: it lowers to a
 *  property read the collection does not have.  The reducers are
 *  `loom.bare-collection-accessor`'s site, which names the lambda form. */
function checkBareCollectionOp(ms: MemberSuffix, accept: ValidationAcceptor): boolean {
  const op = collectionOp(ms.member);
  if (!op || op.bare || isReducer(op)) return false;
  accept(
    "error",
    diagMessage("loom.intrinsic-arity#bare", {
      member: ms.member,
      signature: renderCollectionSignature(op),
    }),
    { node: ms, property: "member", code: "loom.intrinsic-arity" },
  );
  return true;
}

/** Validate scalar-intrinsic calls (src/util/intrinsics.ts) against their
 *  catalogue signature — call form, arity, no named args, and argument
 *  primitive types.  Fail-open everywhere the receiver or an argument
 *  types as `unknown` (anti-double-reporting, like the operand checks).
 *
 *  NULLABLE RECEIVERS.  A `T?` receiver is UNWRAPPED before the catalogue is
 *  consulted, so `s.totallyMadeUp("")` is the same `loom.intrinsic-unknown`
 *  on a `string?` as on a `string`.  A member that DOES exist on a `T?`
 *  receiver is `checkNullableReceivers`' site (`loom.nullable-receiver`, one
 *  rule for every member); its arity and arguments are not judged here too,
 *  so the site carries one diagnostic. */
export function checkIntrinsicCalls(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isPostfixChain(node)) continue;
    const chain = node as PostfixChain;
    const env = envForNode(chain);
    let recvType = typeOf(chain.head, env);
    // `Money.zero(c)` is built from the currency alone, so lowering reads
    // the first argument and no other.
    const factory = chain.suffixes[0];
    if (
      isNameRef(chain.head) &&
      factory &&
      isMemberSuffix(factory) &&
      factory.call &&
      isMoneyZeroCall(chain.head.name, factory.member) &&
      factory.args.length !== 1
    ) {
      accept(
        "error",
        diagMessage("loom.intrinsic-arity", {
          member: "Money.zero",
          expected: "1",
          signature: "(currency: Currency): Money",
        }),
        { node: factory, property: "args", code: "loom.intrinsic-arity" },
      );
      continue;
    }
    for (const suffix of chain.suffixes) {
      // A single optional level is transparent to member RESOLUTION (as it
      // already is in `absentRecordMember` / `membersOfType`).
      const bare = recvType.kind === "optional" ? recvType.inner : recvType;
      const nullableReceiver = recvType.kind === "optional";
      if (isMemberSuffix(suffix) && bare.kind === "array") {
        const ms = suffix as MemberSuffix;
        // A `T[]?` receiver is `checkNullableReceivers`' site.
        if (
          !nullableReceiver &&
          (ms.call
            ? checkCollectionCall(ms, bare.element, suffixType(suffix), env, accept)
            : checkBareCollectionOp(ms, accept))
        )
          break;
      } else if (
        isMemberSuffix(suffix) &&
        bare.kind === "valueobject" &&
        bare.ref !== undefined &&
        isValueObjectEqualsIntrinsic(bare.ref.members, (suffix as MemberSuffix).member)
      ) {
        if (nullableReceiver) break;
        if (checkValueObjectEquals(suffix as MemberSuffix, bare, env, accept)) break;
      } else if (isMemberSuffix(suffix) && bare.kind === "primitive") {
        const ms = suffix as MemberSuffix;
        const sig = intrinsicFor(bare.name, ms.member);
        // `matches` is the string regex operation — not a catalogue row, but
        // a real call that derefs its receiver exactly like one.
        const isStringMatches = bare.name === "string" && ms.member === "matches";
        if ((sig || isStringMatches) && nullableReceiver) break;
        if (bare.name === "string" && parseMethod(ms.member)) {
          if (nullableReceiver) break;
          if (!ms.call || ms.args.length > 0) {
            accept("error", diagMessage("loom.intrinsic-parse#call", { member: ms.member }), {
              node: ms,
              property: "member",
              code: "loom.intrinsic-parse",
            });
          } else if (!AstUtils.getContainerOfType(ms, isBoundedContext)) {
            accept(
              "error",
              diagMessage("loom.intrinsic-parse#outside-context", { member: ms.member }),
              {
                node: ms,
                property: "member",
                code: "loom.intrinsic-parse",
              },
            );
          }
          break;
        }
        if (sig?.internal) {
          accept("error", diagMessage("loom.intrinsic-parse#internal", { member: ms.member }), {
            node: ms,
            property: "member",
            code: "loom.intrinsic-parse",
          });
          break;
        }
        if (sig) {
          if (!ms.call) {
            accept(
              "error",
              diagMessage("loom.intrinsic-bare", {
                member: ms.member,
                signature: sig.signature.split("):")[0],
              }),
              { node: ms, property: "member", code: "loom.intrinsic-bare" },
            );
            break;
          }
          const min = intrinsicMinArity(sig);
          if (ms.args.length < min || ms.args.length > sig.params.length) {
            const expected = min === sig.params.length ? `${min}` : `${min}–${sig.params.length}`;
            accept(
              "error",
              diagMessage("loom.intrinsic-arity", {
                member: ms.member,
                expected,
                signature: sig.signature,
              }),
              { node: ms, property: "args", code: "loom.intrinsic-arity" },
            );
            break;
          }
          for (let i = 0; i < ms.args.length; i++) {
            const argWrap = ms.args[i]!;
            if (argWrap.name) {
              accept("error", diagMessage("loom.intrinsic-named-arg", { member: ms.member }), {
                node: argWrap,
                property: "name",
                code: "loom.intrinsic-named-arg",
              });
              break;
            }
            const expected = T.prim(sig.params[i]!.replace("?", "") as never);
            const bad = misfit(
              argWrap.value,
              env,
              (t, e) => isAssignable(t, expected) || canPromoteLiteralTo(e, expected),
            );
            if (bad) {
              accept(
                "error",
                diagMessage("loom.intrinsic-arg-type", {
                  member: ms.member,
                  i: i + 1,
                  actual: typeToString(bad.type),
                  signature: sig.signature,
                  expected: typeToString(expected),
                  branch: bad.branch,
                }),
                { node: argWrap, property: "value", code: "loom.intrinsic-arg-type" },
              );
            }
          }
          if (ms.member === "format" && (bare.name === "date" || bare.name === "datetime")) {
            checkFormatPattern(ms, bare.name, accept);
          }
        } else if (ms.call && !isIntrinsicMatcher(ms.member) && !isStringMatches) {
          // Strict unknown-intrinsic gate: a CALL on a known primitive
          // receiver that matches no catalogue row (and is neither the
          // string regex `matches` nor a test matcher) is REJECTED, not
          // failed open — failing open renders garbage per backend.  Bare
          // member ACCESS is gated too, one funnel up:
          // `checkUnknownMemberAccess` → `absentPrimitiveMember`, over this
          // same catalogue plus the field table (`string.length`), under
          // `loom.unknown-primitive-member`.  A `T?` receiver reaches here too — the member doesn't
          // exist at all, which outranks its nullability, so this is the
          // one diagnostic the site gets.  The rendered receiver keeps its
          // `?` so the message names the type the author actually wrote.
          const known = intrinsicsForReceiver(bare.name)
            .map((s) => s.name)
            .join(", ");
          accept(
            "error",
            diagMessage("loom.intrinsic-unknown", {
              name: typeToString(recvType),
              member: ms.member,
              known: known ? ` — available: ${known}` : "",
            }),
            { node: ms, property: "member", code: "loom.intrinsic-unknown" },
          );
          break;
        } else if (!ms.call && isStringMatches) {
          // The string regex `matches` is a real OPERATION that happens not to
          // be a catalogue row, so `loom.intrinsic-bare` (which keys off a
          // signature) never covered its bare form, and
          // `absentPrimitiveMember` resolves the name — leaving `s.matches`
          // the one reachable-but-uncallable member with no diagnostic.  It
          // renders a property read of a function on every backend.
          accept(
            "error",
            diagMessage("loom.intrinsic-bare", {
              member: ms.member,
              signature: "(pattern: string",
            }),
            { node: ms, property: "member", code: "loom.intrinsic-bare" },
          );
          break;
        }
      }
      recvType = suffixType(suffix);
    }
  }
}

/** The bare identifier an operand is, or `undefined` when it is anything
 *  more than one name.  A suffix-less chain is admitted too: the grammar
 *  leaves a no-suffix head as a plain `NameRef`, but callers that build one
 *  by hand may not. */
/** `currentTenant` — the operating tenant's id, typed as the tenancy
 *  claim (`string`) so it compares with the `tenantOwned` floor's `tenantId`.
 *  It also names a registry row, so `==` / `!=` against a `<Registry> id`
 *  (a share's grantee tenant) is admitted: every query renderer compares that
 *  pair as text, so a claim that is not an id matches nothing. */
export function isCurrentTenantRead(e: Expression | undefined): boolean {
  if (!e) return false;
  if (isPostfixChain(e))
    return e.suffixes.length === 0 && isNameRef(e.head) && e.head.name === CURRENT_TENANT_ACCESSOR;
  return isNameRef(e) && e.name === CURRENT_TENANT_ACCESSOR;
}

/** `<row>.tenantId` — a tenant-owned row's tenant, the tenancy claim's text.  Like
 *  `currentTenant` it names a registry row, so `==` / `!=` against a
 *  `<Registry> id` (a link row's `other`) is admitted and compared as text. */
export function isRowTenantId(e: Expression | undefined): boolean {
  if (!e || !isPostfixChain(e) || e.suffixes.length === 0) return false;
  const last = e.suffixes[e.suffixes.length - 1]!;
  return isMemberSuffix(last) && !last.call && last.member === TENANT_FIELD;
}

/** Is `t` (optionally) the `id` of the `tenancy using <Registry>` aggregate? */
export function isRegistryIdTy(t: Ty, from: AstNode): boolean {
  const inner = t.kind === "optional" ? t.inner : t;
  if (inner.kind !== "id") return false;
  const root = AstUtils.findRootNode(from) as Model;
  return tenancyAt(from, tenancyDecls(root.members))?.registry === inner.name;
}

function bareOperandName(e: Expression | undefined): string | undefined {
  if (!e) return undefined;
  if (isNameRef(e)) return e.name;
  if (isPostfixChain(e) && e.suffixes.length === 0 && isNameRef(e.head)) return e.head.name;
  return undefined;
}

/** When one operand is a bare name that IS a case of the other operand's
 *  enum, the comparison failed because something in scope shadowed the case.
 *  Returns the case and its enum so the diagnostic can spell the qualified
 *  form (`Status.Open`) the author can always fall back to. */
function shadowedEnumCase(
  operand: Expression | undefined,
  other: Ty,
): { name: string; enumName: string } | undefined {
  if (other.kind !== "enum" || !other.ref) return undefined;
  const name = bareOperandName(operand);
  if (!name) return undefined;
  return other.ref.values.some((v) => v.name === name)
    ? { name, enumName: other.ref.name }
    : undefined;
}

/** The role a bare operand would name if nothing nearer had its name, and what does. */
function shadowedRole(
  chain: BinaryChain,
  operand: Expression | undefined,
): { name: string; kind: string } | undefined {
  const name = bareOperandName(operand);
  if (!operand || !name || !roleOperands(chain).includes(operand)) return undefined;
  if (!roleNamed(chain, name)) return undefined;
  for (let n: AstNode | undefined = chain; n; n = n.$container) {
    for (const c of AstUtils.streamContents(n)) {
      if (isParameter(c) && c.name === name) return { name, kind: "parameter" };
      if ((isProperty(c) || isContainment(c)) && c.name === name) return { name, kind: "field" };
    }
  }
  // A row rule reads the fields of the aggregate it names, which does not contain it.
  return { name, kind: "field" };
}

/** What kind of declaration won the name, for the hint's wording.  Searched
 *  rather than resolved because the shadow is exactly the case where the
 *  name did NOT resolve to the enum case — and this runs only on an error
 *  path, so the walk costs nothing in the common case. */
function shadowingDeclKind(node: AstNode, name: string): string {
  const root = AstUtils.getContainerOfType(node, isBoundedContext) ?? AstUtils.findRootNode(node);
  if (!root) return "declaration";
  for (const n of modelContents(root)) {
    if (isCriterion(n) && n.name === name) return "criterion";
    if (isPolicyDecl(n) && n.name === name) return "policy function";
    if (isFunctionDecl(n) && n.name === name) return "function";
  }
  return "declaration";
}

/** The node type of the left operand of a chain's first step ("" for a later one,
 *  whose left is the chain so far). */
const leftmost = (chain: BinaryChain, step: number): string => (step === 0 ? chain.head.$type : "");

/** Do two values of `t` have an order?  A list, a record, a value object other
 *  than the built-in `Money`, an id, a `bool` and a `json` do not. */
function hasOrder(t: Ty): boolean {
  const one = t.kind === "optional" ? t.inner : t;
  if (moneyOperand(one) === "money") return true;
  if (one.kind === "primitive") return !["bool", "json", "File"].includes(one.name);
  return !["array", "record", "valueobject", "id"].includes(one.kind);
}

/** Validate each fold-step of a binary chain (`a + b + c` → `(a+b)+c`).
 *  Diagnostics attach with `property: "rest"` and the rhs index so
 *  the editor underlines the offending right-hand operand. */
export function checkSingleBinaryOperands(chain: BinaryChain, accept: ValidationAcceptor): void {
  // The single typing pass folds the chain (M-T5.47): each step's operand
  // types are already ELABORATED — a bare literal beside money / long /
  // decimal promoted, an ambiguous enum value retargeted — exactly as
  // lowering stamps them, so the check and the emitted code read one answer.
  const folds = typingFor(chain).foldsAt(chain) ?? [];
  let leftExprForPromotion: Expression | undefined = chain.head;
  for (let i = 0; i < chain.ops.length; i++) {
    const op = chain.ops[i]!;
    const rhsExpr = chain.rest[i]!;
    const fold = folds[i];
    if (!fold) continue;
    const lt = fold.left;
    const rt = fold.right;
    // Cascade suppression — broken upstream already reports.
    if (lt.kind === "unknown" || rt.kind === "unknown") {
      leftExprForPromotion = undefined;
      continue;
    }
    const info = { node: chain, property: "rest" as const, index: i };
    if (op === "??") {
      // Nullish coalescing takes ANY operand pair — it is sugar for
      // `lhs == null ? rhs : lhs` (lowered in `lowerCoalesceChain`), so there
      // is no operand rule to enforce beyond the join the type-system already
      // computes.  Strip the optional off the left as the operator does, so a
      // later fold-step (`a ?? b ?? c`) sees the bare type.  Two operands with
      // no common type have no join, and a literal on the left is never absent.
      if (lt.kind !== "optional" && /^(Int|Dec|String|Bool|Money)Lit$/.test(leftmost(chain, i)))
        accept("error", diagMessage("loom.operator-operand-mismatch#never-absent"), {
          ...info,
          code: "loom.operator-operand-mismatch",
        });
      else if (!comparable(lt, rt))
        accept(
          "error",
          diagMessage("loom.operator-operand-mismatch#coalesce", {
            left: typeToString(lt),
            right: typeToString(rt),
          }),
          { ...info, code: "loom.operator-operand-mismatch" },
        );
      leftExprForPromotion = undefined;
      continue;
    }
    if (op === "&&" || op === "||") {
      const lBool = lt.kind === "primitive" && lt.name === "bool";
      const rBool = rt.kind === "primitive" && rt.name === "bool";
      if (!lBool || !rBool) {
        accept(
          "error",
          diagMessage("loom.operator-non-bool-operands", {
            op,
            left: typeToString(lt),
            right: typeToString(rt),
          }),
          { ...info, code: "loom.operator-non-bool-operands" },
        );
      }
      leftExprForPromotion = undefined;
      continue;
    }
    if (op === "==" || op === "!=" || op === "<" || op === "<=" || op === ">" || op === ">=") {
      const orgBridge =
        (op === "==" || op === "!=") &&
        (((isCurrentTenantRead(rhsExpr) || isRowTenantId(rhsExpr)) && isRegistryIdTy(lt, chain)) ||
          ((isCurrentTenantRead(leftExprForPromotion) || isRowTenantId(leftExprForPromotion)) &&
            isRegistryIdTy(rt, chain)));
      const isNull = (t: Ty) => t.kind === "optional" && t.inner.kind === "never";
      if (op !== "==" && op !== "!=" && (isNull(lt) || isNull(rt))) {
        accept("error", diagMessage("loom.compare-type-mismatch#null-order", { op }), {
          ...info,
          code: "loom.compare-type-mismatch",
        });
        leftExprForPromotion = undefined;
        continue;
      }
      const unordered = [lt, rt].find((t) => !hasOrder(t));
      if (op !== "==" && op !== "!=" && unordered) {
        accept(
          "error",
          diagMessage("loom.compare-type-mismatch#no-order", { op, type: typeToString(unordered) }),
          { ...info, code: "loom.compare-type-mismatch" },
        );
        leftExprForPromotion = undefined;
        continue;
      }
      if (!orgBridge && !comparable(lt, rt)) {
        // The shadowed-enum-case case (finding F13).  `status == Open` reads
        // as an enum comparison, but a same-named criterion / policy function
        // / helper in scope resolves `Open` to a BOOLEAN and wins — so the
        // author gets "cannot compare 'Status' with 'bool'" and no hint that
        // the enum case they wrote is still reachable as `Status.Open`.
        const shadowed =
          shadowedEnumCase(rhsExpr, lt) ?? shadowedEnumCase(leftExprForPromotion, rt);
        const role = shadowed
          ? undefined
          : (shadowedRole(chain, rhsExpr) ?? shadowedRole(chain, leftExprForPromotion));
        if (role) {
          accept(
            "error",
            diagMessage("loom.compare-type-mismatch#role-shadowed", {
              op,
              lt: typeToString(lt),
              rt: typeToString(rt),
              name: role.name,
              kind: role.kind,
            }),
            { ...info, code: "loom.compare-type-mismatch" },
          );
          leftExprForPromotion = undefined;
          continue;
        }
        accept(
          "error",
          shadowed
            ? diagMessage("loom.compare-type-mismatch#enum-case-shadowed", {
                op,
                lt: typeToString(lt),
                rt: typeToString(rt),
                name: shadowed.name,
                enumName: shadowed.enumName,
                kind: shadowingDeclKind(chain, shadowed.name),
              })
            : diagMessage("loom.compare-type-mismatch", {
                op,
                lt: typeToString(lt),
                rt: typeToString(rt),
              }),
          { ...info, code: "loom.compare-type-mismatch" },
        );
      }
      leftExprForPromotion = undefined;
      continue;
    }
    // Arithmetic: the fold's result is `unknown` for an invalid combination.
    const result = fold.result;
    const isList = (t: typeof lt) => (t.kind === "optional" ? t.inner : t).kind === "array";
    const illTyped = result.kind === "unknown";
    if (illTyped && (isList(lt) || isList(rt))) {
      const p = { op, left: typeToString(lt), right: typeToString(rt) };
      accept(
        "error",
        op === "-" && lt.kind === "array"
          ? diagMessage("loom.operator-operand-mismatch#list-minus", {
              left: p.left,
              right: p.right,
            })
          : diagMessage("loom.operator-operand-mismatch#list", {
              op: p.op,
              left: p.left,
              right: p.right,
            }),
        { ...info, code: "loom.operator-operand-mismatch" },
      );
    } else if (illTyped) {
      const isMoney = (t: typeof lt) => t.kind === "primitive" && t.name === "money";
      const isDate = (t: typeof lt) => t.kind === "primitive" && t.name === "date";
      const moneyHint =
        isMoney(lt) || isMoney(rt)
          ? ` Allowed for money: money ± money, money × {int|long|decimal}, money ÷ {int|long|decimal}.`
          : isDate(lt) && (op === "+" || op === "-")
            ? ` A date moves by calendar methods: \`addDays(n)\`, \`addMonths(n)\`, \`addYears(n)\` (a negative \`n\` steps back); \`daysUntil\` / \`monthsUntil\` measure between two dates.`
            : op === "+"
              ? ` Numeric arithmetic requires both operands in the int / long / decimal chain; ` +
                `string concatenation requires both operands 'string'.`
              : ` Numeric arithmetic requires both operands in the int / long / decimal chain.`;
      const ended =
        (lt.kind === "optional" && endedNullTest(leftExprForPromotion)) ||
        (rt.kind === "optional" && endedNullTest(rhsExpr)) ||
        undefined;
      accept(
        "error",
        diagMessage("loom.operator-operand-mismatch", {
          op,
          left: typeToString(lt),
          right: typeToString(rt),
          hint: moneyHint,
          ended: ended?.path,
          endedBy: ended?.by,
        }),
        { ...info, code: "loom.operator-operand-mismatch" },
      );
    }
    leftExprForPromotion = undefined;
  }
}

// ---------------------------------------------------------------------------
// Ternary expression check (`cond ? a : b`).
//
// `typeOf(TernaryExpr)` returns the JOIN of the two branches, but — like the
// binary-operand class above — it can't *reject* an ill-formed ternary on its
// own: a non-bool condition and two branches that share no supertype both
// produce a type silently (the then-branch), and every downstream gate then
// suppresses on `unknown` or accepts the fallback.  This pass makes both
// illegal shapes explicit:
//
//   • Condition — must be `bool` (`s ? 1 : 2` with a `string` `s` is a bug).
//   • Branches  — must join: one branch's type assignable to the other, or a
//     shared numeric / optional / null supertype (`ternaryJoin`).  `f ? 1 :
//     "oops"` (int vs string) has no join and is rejected.
//
// Cascade suppression: skips the condition report when the condition already
// typed `unknown`, and the branch report when either branch did — an upstream
// checker (unknown name / member) has already reported those.
// ---------------------------------------------------------------------------
export function checkTernaryExprs(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isTernaryExpr(node)) continue;
    checkSingleTernary(node as TernaryExpr, accept);
  }
}

export function checkSingleTernary(node: TernaryExpr, accept: ValidationAcceptor): void {
  const env = envForNode(node);
  const condT = typeOf(node.cond, env);
  if (condT.kind !== "unknown" && !(condT.kind === "primitive" && condT.name === "bool")) {
    accept("error", diagMessage("loom.ternary-condition", { condT: typeToString(condT) }), {
      node,
      property: "cond",
      code: "loom.ternary-condition",
    });
  }
  const thenT = typeOf(node.thenExpr, env);
  const elseT = typeOf(node.elseExpr, env);
  // Cascade suppression — a branch that failed to resolve is already reported.
  if (thenT.kind === "unknown" || elseT.kind === "unknown") return;
  if (ternaryJoin(thenT, elseT) === undefined) {
    accept(
      "error",
      diagMessage("loom.ternary-branches", {
        thenT: typeToString(thenT),
        elseT: typeToString(elseT),
      }),
      { node, property: "elseExpr", code: "loom.ternary-branches" },
    );
  }
}

// ---------------------------------------------------------------------------
// Primitive conversion compatibility check.
//
// Walks every `PrimitiveConversion` AST node and rejects (source,
// target) pairs that aren't in the infallible vocabulary.  See
// `docs/language.md` (conversions section) for the full table.
//
// Infallible, admitted:
//   string ← int | long | decimal | money | bool
//   long   ← int
//   decimal ← int | long | money
//   money  ← int | long | decimal
// Anything else (string → numeric / datetime / bool; narrowing
// long→int / decimal→long; etc.) errors with "not supported yet"
// pointing at the source position.
//
// The same-type identity case (`string(stringValue)`, `money(
// moneyValue)`) is admitted as a no-op — useful as an explicit
// annotation when reading code.
// ---------------------------------------------------------------------------
export function checkPrimitiveConversions(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "PrimitiveConversion") continue;
    checkSinglePrimitiveConversion(node as PrimitiveConversion, accept);
  }
}

export function checkSinglePrimitiveConversion(
  node: PrimitiveConversion,
  accept: ValidationAcceptor,
): void {
  // `money("10.50")` is the money LITERAL, not a string→money conversion.
  // Both spellings reach this node — one grammar path for `money(`, separated
  // after the parse by the argument's shape (src/language/money-literal.ts) —
  // so the literal is checked as a literal here and never reaches the
  // conversion table below, which admits `money ← {int, long, decimal}` and
  // would reject its own source form.
  const moneyText = moneyLiteralText(node);
  if (moneyText !== undefined) {
    if (!isWellFormedMoneyLiteral(moneyText)) {
      accept("error", diagMessage("loom.money-literal-malformed", { text: moneyText }), {
        node,
        property: "value",
        code: "loom.money-literal-malformed",
      });
    }
    return;
  }
  // A `test e2e` body converts a WIRE value read through the generated client
  // (`decimal(full.dearest)` over a JSON number), not the domain type the
  // response row declares (`money?`) — the conversion table judges domain
  // values, so it has nothing to say there.
  if (AstUtils.getContainerOfType(node, isTestE2E)) return;
  const env = envForNode(node);
  const valueType = typeOf(node.value, env);
  // Cascade suppression: upstream resolution failure already
  // reported elsewhere.
  if (valueType.kind === "unknown") return;
  // Grammar guarantees `target` is one of the admitted strings;
  // null-guard for the langium AST's optional-prop typing.
  const target = node.target;
  if (!target) return;
  // `string(x)` admits enum + `X id` in addition to primitives —
  // every backend stringifies enum values to their case name and
  // `X id` to its underlying primitive form.  The conversion
  // vocabulary calls these "implicitly stringifiable" sources;
  // they're also the set the `string + X` implicit-concat rule
  // admits (see `isImplicitlyStringifiable`).
  if (target === "string" && (valueType.kind === "enum" || valueType.kind === "id")) {
    return;
  }
  // Aggregates with a `derived display: string` declared participate
  // in `string(x)` — lowers to a member access on the display derived.
  // Without one, the aggregate has no canonical string form and we
  // reject (forces an explicit `derived display` decision).
  if (target === "string" && valueType.kind === "record" && valueType.shape.of === "aggregate") {
    const agg = valueType.shape.ref;
    if (agg.members.some((m) => isDerivedProp(m) && m.name === "display")) {
      return;
    }
    accept(
      "error",
      diagMessage("loom.convert-aggregate-no-display", {
        name: agg.name,
        lower: agg.name.toLowerCase(),
      }),
      { node, property: "value", code: "loom.convert-aggregate-no-display" },
    );
    return;
  }
  // Other domain-shaped sources (VO / entity / array) need a separate
  // design — VO/entity stringification is deferred.
  if (valueType.kind !== "primitive") {
    accept(
      "error",
      diagMessage("loom.convert-non-primitive", {
        source: typeToString(valueType),
        target,
      }),
      { node, property: "value", code: "loom.convert-non-primitive" },
    );
    return;
  }
  const source = valueType.name;
  if (source === target) return; // identity no-op
  if (isInfallibleConversion(source, target)) return;
  accept("error", diagMessage("loom.convert-pair-invalid", { source, target }), {
    node,
    code: "loom.convert-pair-invalid",
  });
}

// ---------------------------------------------------------------------------
// Leaf checks on properties / invariants / derived fields / functions.
// ---------------------------------------------------------------------------

export function checkPropertyCheck(p: Property, env: Env, accept: ValidationAcceptor): void {
  if (!p.check) return;
  checkRuleNaming(p, accept);
  checkRuleExprPurity(p.check, env, `check on '${p.name}'`, accept);
  const bad = notBool(p.check, env);
  if (bad) {
    accept(
      "error",
      diagMessage("loom.property-check-not-bool", {
        name: p.name,
        actual: typeToString(bad.type),
        branch: bad.branch,
      }),
      { node: p, property: "check", code: "loom.property-check-not-bool" },
    );
  }
}

/** `mask unless <expr>` (authorization.md §5): the read-mask predicate must
 *  type to bool, exactly like a `requires` gate.  `currentUser` types against
 *  the system `user { … }` block, so a bare
 *  `mask unless currentUser.permissions.contains(permissions.x)` type-checks.
 *  The currentUser-only restriction is an IR-level check
 *  (`loom.field-mask-not-current-user`). */
export function checkPropertyMask(p: Property, env: Env, accept: ValidationAcceptor): void {
  if (!p.maskUnless) return;
  const bad = notBool(p.maskUnless, env);
  if (bad) {
    accept(
      "error",
      diagMessage("loom.mask-unless-not-bool", {
        name: p.name,
        actual: typeToString(bad.type),
        branch: bad.branch,
      }),
      { node: p, property: "maskUnless", code: "loom.mask-unless-not-bool" },
    );
  }
}

/** Type-check a field default (`field: T = <expr>`) against the field's
 * declared type.  Mirrors `checkDerived` — literal promotion (e.g. an int
 * literal defaulting a `money` / `decimal` field) is allowed. */
export function checkPropertyDefault(p: Property, env: Env, accept: ValidationAcceptor): void {
  if (!p.default) return;
  const declared = resolveTypeRef(p.type);
  const bad =
    declared.kind !== "unknown" &&
    misfit(p.default, env, (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared));
  if (bad) {
    accept(
      "error",
      diagMessage("loom.property-default-type-mismatch", {
        name: p.name,
        actual: typeToString(bad.type),
        declared: typeToString(declared),
        branch: bad.branch,
      }),
      { node: p, property: "default", code: "loom.property-default-type-mismatch" },
    );
  }
}

/** Type-check a parameter default (`operation cancel(reason: string = "x")`) —
 *  the param analogue of {@link checkPropertyDefault}, so a mistyped default is
 *  rejected at the source instead of silently seeding a wrong-typed form value.
 *  `env` binds `this` (the enclosing aggregate) so a this-relative default
 *  (`reschedule(to: datetime = this.eta)`) resolves. */
export function checkParameterDefault(p: Parameter, env: Env, accept: ValidationAcceptor): void {
  if (!p.default) return;
  const declared = resolveTypeRef(p.type);
  const bad =
    declared.kind !== "unknown" &&
    misfit(p.default, env, (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared));
  if (bad) {
    accept(
      "error",
      diagMessage("loom.parameter-default-type-mismatch", {
        name: p.name,
        actual: typeToString(bad.type),
        declared: typeToString(declared),
        branch: bad.branch,
      }),
      { node: p, property: "default", code: "loom.parameter-default-type-mismatch" },
    );
  }
}

// ---------------------------------------------------------------------------
// `loom.rule-expr-impure` — a RULE expression must be a pure predicate over
// the instance it is attached to.
//
// The four rule positions are `invariant <expr>`, its `when <guard>`, a field's
// `check <expr>`, and `derived <name> = <expr>`.  All four are spliced into the
// per-instance floor (`_assertInvariants()` / the derived getter / the wire
// refine), which runs with nothing in scope but `this` — no repository handle,
// no service locator, no await.  The language reference already states the rule
// for its sibling, a pure `function`: it "may not call a repository /
// operation / domain-service / extern".  Nothing applied it here.
//
// So this validated clean, and emitted code that cannot compile:
//
//     aggregate WorkOrder {
//       assetId: Asset id
//       technicianId: Technician id?
//       invariant Technicians.get(technicianId).skills
//                   .contains(Assets.get(assetId).requiredSkill)
//     }
//
//     // hono  domain/workOrder.ts(37,11): TS2304: Cannot find name 'Technicians'
//     // .NET / java: the same unresolvable symbol
//     // python: compiles, then NameError at runtime on an unbound global
//     // elixir: the invariant is emitted NOWHERE — the rule silently does not exist
//
// `Technicians` is a repository: declared, so `loom.unknown-name` (whose
// universe is deliberately every declaration name anywhere) does not report it,
// and unresolvable from an aggregate body, so lowering hands it
// `refKind: "unknown"` and every backend renders the bare identifier.  The same
// hole swallowed a WORKFLOW name used as a value (`invariant ship.k > 0` →
// `if (!(ship.k > 0))`) and a call to the aggregate's OWN mutating operation
// (`invariant this.bump(1) == 0` → a void-returning call compared to a number,
// and unbounded recursion if it ever typed).
//
// Two arms, deliberately narrow — a false positive here rejects a valid model:
//
//   1. UNBOUND HEAD.  A bare head name that `env.resolve` cannot bind AND that
//      names a declaration of a kind no rule expression can address (a
//      repository, aggregate, workflow, api, ui, deployable, storage, …).
//      Both halves are required: a name absent from the universe entirely is
//      already `loom.unknown-name`'s, and a name the env DOES bind is a
//      shadowing local, not the declaration.
//   2. OPERATION CALL.  `this.<op>(…)` / `<op>(…)` where `<op>` is an
//      `operation` / `create` / `destroy` on the owning aggregate — the
//      mutating layer, which a rule may not enter.
//
// Deliberately NOT rejected: a `domainService` call.  `Pricing.quote(qty)` in
// an invariant emits correctly today (the Hono emitter threads
// `import { Pricing } from "./services"` and renders `Pricing.quote(this._qty)`),
// so it is a supported pure calculator, not part of this defect.
// ---------------------------------------------------------------------------

/** Declaration kinds that exist in a rule expression's neighbourhood but are
 *  NOT addressable from one.  `$type` → the word the diagnostic uses.
 *
 *  Deliberately excludes the INFRASTRUCTURE handles — `resource`, `storage`,
 *  `channel`, `channelSource`.  A resource handle is AMBIENT over its context
 *  (`lowerContext` seeds `resources` into the same `Env` an aggregate body
 *  resolves against), so it genuinely resolves at the IR layer even though the
 *  AST-side `envForNode` does not model it — and its misuse in a rule already
 *  has a dedicated, better-worded gate (`loom.resource-op-outside-workflow`,
 *  `src/ir/validate/checks/…`) that names the resource verb.  Listing them here
 *  would double-report and pre-empt the specific diagnostic with a generic one. */
const UNADDRESSABLE_FROM_RULE: ReadonlyMap<string, string> = new Map([
  ["Repository", "repository"],
  ["Aggregate", "aggregate"],
  ["Workflow", "workflow"],
  ["Projection", "projection"],
  ["Seed", "seed"],
  ["Api", "api"],
  ["Ui", "ui"],
  ["Page", "page"],
  ["Component", "component"],
  ["Store", "store"],
  ["Deployable", "deployable"],
  ["Subdomain", "subdomain"],
  ["BoundedContext", "context"],
  ["System", "system"],
  ["Solution", "solution"],
  ["Requirement", "requirement"],
  ["Migration", "migration"],
]);

/** name → kind-word, for every unaddressable declaration in the document.
 *  Built once per Model root — `checkInvariant` runs per rule, and streaming
 *  the whole tree each time would be quadratic. */
const unaddressableIndexCache = new WeakMap<AstNode, ReadonlyMap<string, string>>();

function unaddressableIndex(root: AstNode): ReadonlyMap<string, string> {
  const hit = unaddressableIndexCache.get(root);
  if (hit) return hit;
  const index = new Map<string, string>();
  const add = (node: AstNode): void => {
    const kind = UNADDRESSABLE_FROM_RULE.get(node.$type);
    if (!kind) return;
    const name = "name" in node ? node.name : undefined;
    if (typeof name === "string" && !index.has(name)) index.set(name, kind);
  };
  add(root);
  for (const node of modelContents(root)) add(node);
  unaddressableIndexCache.set(root, index);
  return index;
}

/** The mutating action names declared on the aggregate / part / value object that owns
 *  this rule — `operation` (incl. `private` / `extern`), `create`, `destroy`. */
function ownerActionNames(from: AstNode): ReadonlySet<string> {
  const owner =
    AstUtils.getContainerOfType(from, isEntityPart) ??
    AstUtils.getContainerOfType(from, isAggregate) ??
    AstUtils.getContainerOfType(from, isValueObject);
  const out = new Set<string>();
  if (!owner) return out;
  for (const m of owner.members) {
    if (isAnyOperation(m) || isCreate(m) || isDestroy(m)) {
      const name = m.name;
      // The canonical (unnamed) `create` / `destroy` have no name to collide on.
      out.add(typeof name === "string" && name.length > 0 ? name : m.$type.toLowerCase());
    }
  }
  return out;
}

/** Gate the four rule positions.  `where` names the position in the message
 *  (`invariant` / `invariant guard ('when ...')` / `check on 'x'` / `derived 'x'`).
 *  Each diagnostic is hung on the offending NODE, not the rule, so the editor
 *  underlines the exact head / call that reaches out. */
export function checkRuleExprPurity(
  expr: Expression | undefined,
  env: Env,
  where: string,
  accept: ValidationAcceptor,
): void {
  if (!expr) return;
  const index = unaddressableIndex(AstUtils.findRootNode(expr));
  const actions = ownerActionNames(expr);
  // Names bound INSIDE the expression itself — lambda parameters, plus any
  // `let` a statement-bodied lambda introduces.  `env` is the rule's OUTER
  // scope (`envForAggregate`), so it cannot see them, and a lambda param that
  // happens to share a declaration's name (`items.all(Assets => Assets.k > 0)`)
  // would otherwise read as an unreachable reference.  Collected for the WHOLE
  // expression rather than per-path: over-approximating the bound set only ever
  // suppresses a report, never invents one.
  const locallyBound = new Set<string>();
  for (const n of AstUtils.streamAllContents(expr)) {
    if (isLambda(n)) locallyBound.add(n.param);
    else if (isLetStmt(n)) locallyBound.add(n.name);
  }

  for (const n of [expr, ...AstUtils.streamAllContents(expr)]) {
    // --- arm 1: an unbound head naming an unaddressable declaration ---------
    if (isNameRef(n)) {
      const name = n.name;
      const kind = index.get(name);
      if (kind && !env.resolve(name) && !locallyBound.has(name)) {
        accept("error", diagMessage("loom.rule-expr-impure#unaddressable", { where, name, kind }), {
          node: n,
          property: "name",
          code: "loom.rule-expr-impure",
        });
        continue;
      }
    }
    // --- arm 2: a call into the mutating layer -----------------------------
    if (!isPostfixChain(n)) continue;
    const first = n.suffixes[0];
    if (!first) continue;
    // `this.<op>(…)` — an explicit receiver, so the member is unambiguously the
    // owner's action.  A bare `<op>(…)` is the chain `NameRef` + `CallSuffix`.
    const called = isMemberSuffix(first)
      ? first.call && n.head.$type === "ThisRef"
        ? first.member
        : undefined
      : isNameRef(n.head)
        ? n.head.name
        : undefined;
    if (!called || !actions.has(called)) continue;
    // A local binding of the same name shadows the action — not the defect.
    if (!isMemberSuffix(first) && (env.resolve(called) || locallyBound.has(called))) continue;
    accept("error", diagMessage("loom.rule-expr-impure#operation", { where, name: called }), {
      node: n,
      code: "loom.rule-expr-impure",
    });
  }
}

export function checkInvariant(inv: Invariant, env: Env, accept: ValidationAcceptor): void {
  checkRuleNaming(inv, accept);
  checkRuleExprPurity(inv.expr, env, "invariant", accept);
  if (inv.guard) {
    checkRuleExprPurity(inv.guard, env, "invariant guard ('when ...')", accept);
  }
  const bad = notBool(inv.expr, env);
  if (bad) {
    accept(
      "error",
      diagMessage("loom.invariant-not-bool", {
        actual: typeToString(bad.type),
        branch: bad.branch,
      }),
      {
        node: inv,
        property: "expr",
        code: "loom.invariant-not-bool",
      },
    );
  }
  if (inv.guard) {
    const bad = notBool(inv.guard, env);
    if (bad) {
      accept(
        "error",
        diagMessage("loom.invariant-guard-not-bool", {
          actual: typeToString(bad.type),
          branch: bad.branch,
        }),
        {
          node: inv,
          property: "guard",
          code: "loom.invariant-guard-not-bool",
        },
      );
    }
  }
}

export function checkDerived(d: DerivedProp, env: Env, accept: ValidationAcceptor): void {
  // Parse recovery can hand us a `DerivedProp` whose initializer never parsed
  // (`derived page: int[] = …` — a soft-keyword name fails the `ID` token, and
  // the rule completes with `expr` undefined).  Typing it is meaningless, and
  // streaming it used to THROW — which aborted the whole enclosing `context`
  // check and dropped every sibling diagnostic with it.  Mirrors the
  // `if (!p.default) return;` guard on the property/parameter-default siblings.
  if (!d.expr) return;
  checkRuleExprPurity(d.expr, env, `derived '${d.name}'`, accept);
  const declared = resolveTypeRef(d.type);
  const bad =
    declared.kind !== "unknown" &&
    misfit(d.expr, env, (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared));
  if (bad) {
    accept(
      "error",
      diagMessage("loom.derived-type-mismatch", {
        name: d.name,
        actual: typeToString(bad.type),
        declared: typeToString(declared),
        branch: bad.branch,
      }),
      { node: d, property: "expr", code: "loom.derived-type-mismatch" },
    );
  }
}

export function checkFunction(
  fn: FunctionDecl,
  agg: Aggregate,
  part: EntityPart | undefined,
  accept: ValidationAcceptor,
): void {
  const env = part ? envForPart(agg, part, fn) : envForAggregate(agg, fn);
  const declared = resolveTypeRef(fn.returnType);

  // Expression form (`= Expression`) — the single, inlinable body.  Admit
  // literal promotion (`function fee(): money = 0`) as defaults / `:=` do (C1).
  if (fn.body) {
    const bad =
      declared.kind !== "unknown" &&
      misfit(fn.body, env, (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared));
    if (bad) {
      accept(
        "error",
        diagMessage("loom.function-return-type-mismatch", {
          name: fn.name,
          actual: typeToString(bad.type),
          declared: typeToString(declared),
          branch: bad.branch,
        }),
        { node: fn, property: "body", code: "loom.function-return-type-mismatch" },
      );
    }
    return;
  }

  // Block form (`{ Statement* }`, domain-services.md rev. 4) — a pure helper
  // with `let`-bindings + `return`/bug-regime statements.  Type-check the
  // pure statement subset (env threading for lets) and validate each
  // `return`'s value against the declared return type.  Side-effecting
  // statements (`assign`/`+=`/`emit`/op-calls) are caught by the IR-layer
  // purity gate (`loom.function-block-impure`); here we only need the
  // expression/return typing so an ill-typed pure body is rejected early.
  if (!checkFunctionBlock(fn.block, fn, declared, env, accept)) {
    accept(
      "error",
      diagMessage("loom.function-block-no-return", {
        name: fn.name,
        declared: typeToString(declared),
      }),
      { node: fn, property: "name", code: "loom.function-block-no-return" },
    );
  }
}

/** Type-check one pure `function` block and report whether it DEFINITELY
 *  yields a value on every path.
 *
 *  Descends into `if` / `else if` / `else` branches.  The flat one-level scan
 *  this replaced counted only top-level `return`s, so the perfectly ordinary
 *
 *  ```ddd
 *  function tierOf(points: int): string {
 *    if points > 10 { return "gold" } else { return "bronze" }
 *  }
 *  ```
 *
 *  was refused at phase ④ on **every** backend — and a nested `return`'s value
 *  was never type-checked against the declared return type either.  `if` is the
 *  only nesting channel a function block can carry: `checkStatementPlacement`
 *  refuses `match` (`loom.variant-match-placement`), `if let`
 *  (`loom.if-let-placement`) and `for` (`loom.for-placement`) in every `domain`
 *  zone, which is what a `function` body is.
 *
 *  "Definitely yields" is path-sensitive on purpose: a bare `if c { return x }`
 *  leaves the false path with no value at all, so it still fails the gate — an
 *  `if`/`else` (or an `else if` chain that ends in `else`) passes only when
 *  every branch does. */
function checkFunctionBlock(
  stmts: readonly Statement[],
  fn: FunctionDecl,
  declared: Ty,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  let blockEnv: Env = env;
  let sawReturn = false;
  for (const stmt of stmts) {
    if (isIfStmt(stmt)) {
      if (checkIfStmt(stmt, fn, declared, blockEnv, accept)) sawReturn = true;
      continue;
    }
    if (isLetStmt(stmt)) {
      const t = typeOf(stmt.expr, blockEnv);
      const next = new Map<string, { type: Ty; origin: AstNode }>();
      next.set(stmt.name, { type: t, origin: stmt });
      blockEnv = makeEnv(blockEnv, next);
      continue;
    }
    if (isPreconditionStmt(stmt) || isRequiresStmt(stmt)) {
      const bad = notBool(stmt.expr, blockEnv);
      if (bad) {
        // Two separate `accept` calls, not one with a computed `code:` — a
        // conditional code is invisible to the catalog ratchet, which is how
        // this whole class of site kept inline wording (invariant 4).
        if (isRequiresStmt(stmt)) {
          accept(
            "error",
            diagMessage("loom.requires-not-bool", {
              actual: typeToString(bad.type),
              branch: bad.branch,
            }),
            {
              node: stmt,
              property: "expr",
              code: "loom.requires-not-bool",
            },
          );
        } else {
          accept(
            "error",
            diagMessage("loom.precondition-not-bool", {
              actual: typeToString(bad.type),
              branch: bad.branch,
            }),
            {
              node: stmt,
              property: "expr",
              code: "loom.precondition-not-bool",
            },
          );
        }
      }
      continue;
    }
    if (isReturnStmt(stmt)) {
      sawReturn = true;
      const bad =
        // A `fail` is checked against the declared errors (`fail-statement.ts`).
        !stmt.fail &&
        declared.kind !== "unknown" &&
        misfit(
          stmt.value,
          blockEnv,
          (t, e) => isAssignable(t, declared) || canPromoteLiteralTo(e, declared),
        );
      if (bad) {
        accept(
          "error",
          diagMessage("loom.function-return-type-mismatch", {
            name: fn.name,
            actual: typeToString(bad.type),
            declared: typeToString(declared),
            branch: bad.branch,
          }),
          { node: stmt, property: "value", code: "loom.function-return-type-mismatch" },
        );
      }
    }
  }
  return sawReturn;
}

/** One `if` inside a pure `function` block.  True only when the conditional
 *  yields a value on BOTH paths — every branch returns and an `else` (or a
 *  terminal `else if … else`) covers the false path. */
function checkIfStmt(
  stmt: IfStmt,
  fn: FunctionDecl,
  declared: Ty,
  env: Env,
  accept: ValidationAcceptor,
): boolean {
  const thenReturns = checkFunctionBlock(stmt.thenBody, fn, declared, env, accept);
  if (stmt.elseIf) {
    // `else if` chains through a nested IfStmt, which carries its own else.
    return checkIfStmt(stmt.elseIf, fn, declared, env, accept) && thenReturns;
  }
  // Langium gives `elseBody` as an empty array both for `else { }` and for no
  // `else` at all, so an empty else is treated as absent — which is correct
  // either way: neither yields a value on the false path.
  const elseReturns =
    stmt.elseBody.length > 0 && checkFunctionBlock(stmt.elseBody, fn, declared, env, accept);
  return thenReturns && elseReturns;
}

// Re-export Ty so consumers don't have to chase the type-system
// import surface.
export type { AstNode, Env, Ty };

/** `date.format(pattern)` / `datetime.format(pattern)`: the pattern is a
 *  string LITERAL in the fixed subset (`src/util/format-pattern.ts`), so every
 *  target prints it the same way and a bad token fails here, not at runtime. */
function checkFormatPattern(
  ms: MemberSuffix,
  receiver: "date" | "datetime",
  accept: ValidationAcceptor,
): void {
  const arg = ms.args[0]?.value;
  if (!arg) return;
  const node = ms.args[0]!;
  if (!isStringLit(arg)) {
    accept("error", diagMessage("loom.intrinsic-format-pattern#not-literal"), {
      node,
      property: "value",
      code: "loom.intrinsic-format-pattern",
    });
    return;
  }
  const parsed = parseFormatPattern(arg.value);
  if (!parsed.ok) {
    accept(
      "error",
      diagMessage("loom.intrinsic-format-pattern#invalid", {
        pattern: arg.value,
        problem: parsed.problem,
      }),
      { node, property: "value", code: "loom.intrinsic-format-pattern" },
    );
    return;
  }
  if (receiver === "date") {
    const time = parsed.tokens.find((t) => t.kind === "field" && TIME_FIELDS.has(t.field));
    if (time) {
      accept(
        "error",
        diagMessage("loom.intrinsic-format-pattern#time-on-date", { pattern: arg.value }),
        { node, property: "value", code: "loom.intrinsic-format-pattern" },
      );
    }
  }
}
