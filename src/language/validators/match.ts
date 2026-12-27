// Match-expression structural checks + test-matcher arity + the
// `string.matches(regex)` literal-pattern gate.

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import type { Platform } from "../../ir/types/loom-ir.js";
import { descriptorFor, factsFor, parseBuiltinPlatformRef } from "../../platform/metadata.js";
import { intrinsicMatcherSig } from "../../util/intrinsic-matchers.js";
import {
  type CallSuffix,
  type ExpectStmt,
  type Expression,
  isBoolLit,
  isCallSuffix,
  isDecLit,
  isExpectStmt,
  isIntLit,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isStringLit,
  isTestE2E,
  type MatchExpr,
  type MemberSuffix,
  type Model,
  type StringLit,
  type TestE2E,
} from "../generated/ast.js";
import { isSettleMatch } from "../settle-line.js";
import { comparable, envForNode, isAssignable, typeOf, typeToString } from "../type-system.js";
import { typingFor } from "../typing/shared.js";
import { canPromoteLiteralTo } from "./_shared.js";
import { misfit } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

export function checkMatchExpressions(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (node.$type !== "MatchExpr") continue;
    const m = node as MatchExpr;
    const isVariant = !!m.subject;
    // Empty match (no arms, no else) is structurally meaningless —
    // grammar permits it, validator rejects.  The variant form counts
    // `varArms`; the boolean form counts `arms`.
    const armCount = isVariant ? m.varArms.length : m.arms.length;
    if (armCount === 0 && !m.elseExpr) {
      accept("error", diagMessage("loom.match-empty"), {
        node: m,
        code: "loom.match-empty",
      });
      continue;
    }
    if (isVariant) {
      // v1 constraint (variant-match.md): the scrutinee must be a simple
      // ref / let-bound name read — not a side-effecting call — so every
      // arm can read it once without double-evaluation.  A call subject is
      // a PostfixChain carrying a CallSuffix or a calling MemberSuffix.
      if (subjectIsCall(m.subject!)) {
        accept("error", diagMessage("loom.match-subject-not-simple"), {
          node: m,
          property: "subject",
          code: "loom.match-subject-not-simple",
        });
      }
      // Variant exhaustiveness / unknown-variant / duplicate-variant are
      // checked in the IR validator, where the scrutinee's resolved union
      // variant set is available (src/ir/validate/checks/structural-checks.ts).
      continue;
    }
    // A value needs an `else`: the arms are conditions, so nothing proves that
    // one of them holds.  Arms that build page elements need none, since the
    // page then shows nothing.
    if (!m.elseExpr && !buildsPageElements(m)) {
      accept("error", diagMessage("loom.match-no-else"), { node: m, code: "loom.match-no-else" });
    }
  }
}

/** Whether an arm of a predicate `match` builds a page element. */
function buildsPageElements(m: MatchExpr): boolean {
  const env = envForNode(m);
  return m.arms.some((a) => typeOf(a.value, env).kind === "slot");
}

/** True when a variant-match subject expression contains a call — a
 *  `CallSuffix` (`f(...)`) or a calling `MemberSuffix` (`x.verb(...)`) in its
 *  postfix chain.  A bare `NameRef` or a pure member read is "simple". */
function subjectIsCall(subject: Expression): boolean {
  if (!isPostfixChain(subject)) return false;
  return subject.suffixes.some(
    (s: CallSuffix | MemberSuffix) => isCallSuffix(s) || (isMemberSuffix(s) && s.call),
  );
}

/** The compiler knows the intrinsic test-matcher surface, so it can
 *  enforce it: each matcher takes a fixed number of positional args.
 *  Walks every MemberSuffix in the model (post-grammar-flatten, calls
 *  on a receiver are MemberSuffix nodes with `call: true`). */
export function checkMatcherArity(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isMemberSuffix(node)) continue;
    const ms = node as MemberSuffix;
    if (!ms.call) continue;
    const sig = intrinsicMatcherSig(ms.member);
    if (!sig) continue;
    // `toThrow` has variable arity (0 = any throw, 1 = pinned HTTP status or
    // failure rung); `checkExpectMatcher` enforces its argument rules.
    if (ms.member === "toThrow") continue;
    // A throw-KIND word occupies the grammar's `ThrowKind` slot, which is a
    // SIBLING of `args` — so `toBe(invariant)` reads here as zero arguments and
    // would draw a second, misleading "takes 1 argument(s), got 0".  The real
    // complaint is `checkThrowKindPlacement`'s (the word belongs to `toThrow`
    // and nothing else); let that one speak alone.
    if (ms.throwKind) continue;
    if (ms.args.length !== sig.arity) {
      accept(
        "error",
        diagMessage("loom.matcher-arity", {
          matcher: ms.member,
          arity: sig.arity,
          got: ms.args.length,
        }),
        { node: ms, property: "args", code: "loom.matcher-arity" },
      );
    }
  }
}

/** If `expr` is a method-matcher call (`expect(<actual>).toBe(<x>)`, possibly
 *  with a `.not.` before it), return its trailing matcher suffix.  This is how
 *  the validator distinguishes a method-based assertion from a bare-boolean
 *  `expect <x>` / `expect(<x>)`. */
function trailingMatcher(expr: Expression): MemberSuffix | undefined {
  if (!isPostfixChain(expr)) return undefined;
  const last = expr.suffixes.at(-1);
  if (last && isMemberSuffix(last) && last.call && intrinsicMatcherSig(last.member)) return last;
  return undefined;
}

/** True when the matcher call is preceded by a `.not` member suffix. */
function isNegated(expr: Expression): boolean {
  if (!isPostfixChain(expr)) return false;
  const prev = expr.suffixes.at(-2);
  return !!prev && isMemberSuffix(prev) && !prev.call && prev.member === "not";
}

/** Assertions are method-based: every `expect(...)` must end in an intrinsic
 *  matcher.  Reject the bare-boolean form, and enforce the `toThrow` argument
 *  rules — at most one argument, which (when present) pins an HTTP status and
 *  is therefore valid only in a `test e2e` block and must be an integer
 *  literal so the e2e renderer can translate it into a `/→ N\b/` matcher. */
export function checkExpectMatcher(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isExpectStmt(node)) continue;
    const stmt = node as ExpectStmt;
    const matcher = trailingMatcher(stmt.expr);
    if (!matcher) {
      accept("error", diagMessage("loom.expect-requires-matcher"), {
        node: stmt,
        property: "expr",
        code: "loom.expect-requires-matcher",
      });
      continue;
    }
    // A LOCATOR matcher (`toHaveText` / `toHaveCount` / `toBeVisible`) needs a
    // page-field receiver — `loom.locator-matcher-receiver`, checked on the
    // resolved IR (`checkLocatorMatcherReceivers`, ir/validate/checks/
    // test-checks.ts, M-T5.42 V15).  None of the value-matcher rules below
    // applies to it.
    if (intrinsicMatcherSig(matcher.member)?.on === "locator") continue;
    // `toBeSameInstant` forgives wire timestamp FORMAT — a concept that only
    // exists once a value has crossed the HTTP boundary.  In a domain unit test
    // (in-memory values) there is nothing to forgive, so restrict it to e2e.
    if (matcher.member === "toBeSameInstant") {
      if (!isTestE2E(stmt.$container)) {
        accept("error", diagMessage("loom.matcher-e2e-only#same-instant"), {
          node: matcher,
          property: "member",
          code: "loom.matcher-e2e-only",
        });
      }
      continue;
    }
    // `toPark()` asks what a `settle` found, so its subject is `settle` itself
    // and it exists only in an e2e api test.
    if (matcher.member === "toPark") {
      if (!isTestE2E(stmt.$container) || !isSettleMatch(stmt.expr, "toPark")) {
        accept("error", diagMessage("loom.settle-park-subject"), {
          node: matcher,
          property: "member",
          code: "loom.settle-park-subject",
        });
      }
      continue;
    }
    // `toBeCached()` reads a route's cache status — an HTTP response header —
    // so it exists only in an e2e api test.
    if (matcher.member === "toBeCached") {
      if (!isTestE2E(stmt.$container)) {
        accept("error", diagMessage("loom.matcher-e2e-only#cached"), {
          node: matcher,
          property: "member",
          code: "loom.matcher-e2e-only",
        });
      }
      continue;
    }
    // `toBeAbsent()` — E2E ONLY, the same tier split `toBeSameInstant` above
    // takes and for the same underlying reason: it is a claim about a
    // SERIALIZED PAYLOAD.  "The key is not in the body" needs a body; a unit
    // `test` asserts against an in-memory aggregate whose declared fields
    // always exist, and on three of the five backends (C# `int?`, Java
    // `Integer`, an Elixir struct's `nil` default) in-process absence is not
    // observable even in principle.  Lowering it there could only degrade it
    // to a null check — making it a silent synonym for `toBeNull()`, one name
    // carrying two strengths of claim, which is the #2959 defect — or emit an
    // assertion that can never pass.  Refuse at the author's own span.
    //
    // `toBeNull()` and `toContain()` are legal in BOTH tiers; only the
    // wire-spelling half of the absence pair is split.
    if (matcher.member === "toBeAbsent" || matcher.member === "toBeNull") {
      const absenceContainer = stmt.$container;
      if (matcher.member === "toBeAbsent" && !isTestE2E(absenceContainer)) {
        accept("error", diagMessage("loom.unit-absent-invalid", {}), {
          node: matcher,
          property: "member",
          code: "loom.unit-absent-invalid",
        });
        continue;
      }
      // A `test e2e` block that lowers to the UI renderer asserts against
      // RENDERED TEXT, not a payload — `ui-e2e-render.ts` puts a value matcher
      // on `(await <handle>.field("x").innerText())`, which is always a string.
      // `toBeNull()` there can never hold and `toBeAbsent()` is not a runtime
      // matcher at all, so the emitted spec would fail to run.  Refuse both at
      // the source span rather than shipping an assertion that cannot pass —
      // the same ruling `loom.e2e-ui-throw-invalid` makes for `toThrow`
      // (audit 2026-09-13 F7).  `toContain` is NOT refused here: a substring of
      // the rendered text is a real, useful claim.
      if (isTestE2E(absenceContainer) && lowersToUiSpec(absenceContainer)) {
        accept("error", diagMessage("loom.e2e-ui-absence-invalid", { matcher: matcher.member }), {
          node: matcher,
          property: "member",
          code: "loom.e2e-ui-absence-invalid",
        });
      }
      continue;
    }
    if (matcher.member !== "toThrow") continue;
    // `toThrow` has no negated lowering: the `expect-throws` rewrite drops the
    // `.not` receiver, so the assertion would invert (or not compile).
    if (isNegated(stmt.expr)) {
      accept("error", diagMessage("loom.not-throw-invalid"), {
        node: matcher,
        property: "member",
        code: "loom.not-throw-invalid",
      });
      continue;
    }
    // `toThrow(<kind>)` — the failure RUNG (`precondition` / `invariant`).
    // UNIT TIER ONLY.  In-process the rung is observable: elixir carries a
    // structural `:kind` on `GuardError`, the other four a stable message
    // prefix.  Over HTTP both rungs are a 422 whose only discriminator is the
    // RFC 7807 `detail` sentence — which the rule's own text
    // overwrites.  Allowing both tiers would make ONE matcher mean two
    // strengths of claim, which is exactly the defect #2959 fixed on the ui
    // side (`toThrow(422)` silently meaning something weaker there).  The e2e
    // body keeps the wire-level form, `toThrow(<status>)`.
    if (matcher.throwKind) {
      if (isTestE2E(stmt.$container)) {
        accept("error", diagMessage("loom.e2e-throw-kind-invalid", { kind: matcher.throwKind }), {
          node: matcher,
          property: "member",
          code: "loom.e2e-throw-kind-invalid",
        });
      }
      continue;
    }
    if (matcher.args.length > 1) {
      accept("error", diagMessage("loom.tothrow-arity", { got: matcher.args.length }), {
        node: matcher,
        property: "args",
        code: "loom.tothrow-arity",
      });
      continue;
    }
    // A `test e2e` block that lowers to the UI renderer has no HTTP response
    // to assert against, so NEITHER form of `toThrow` is runnable there.  Refuse
    // both at the source span rather than emitting a weaker assertion: the
    // status argument used to be dropped silently by `ui-e2e-render.ts`, and
    // the bare form only ever settles on a Playwright timeout.  (Audit
    // 2026-09-13 F7 / fleet decision D-3.)
    const container = stmt.$container;
    if (isTestE2E(container) && lowersToUiSpec(container)) {
      const arg = matcher.args[0]?.value;
      accept(
        "error",
        arg
          ? diagMessage("loom.e2e-ui-throw-invalid#status", {
              status: arg.$cstNode?.text ?? "<status>",
            })
          : diagMessage("loom.e2e-ui-throw-invalid#bare"),
        { node: matcher, property: "member", code: "loom.e2e-ui-throw-invalid" },
      );
      continue;
    }
    if (matcher.args.length === 1) {
      if (!isTestE2E(container)) {
        accept("error", diagMessage("loom.matcher-e2e-only#throw-status"), {
          node: matcher,
          property: "args",
          code: "loom.matcher-e2e-only",
        });
      } else if (!isIntLit(matcher.args[0]!.value)) {
        accept("error", diagMessage("loom.tothrow-status-not-int"), {
          node: matcher,
          property: "args",
          code: "loom.tothrow-status-not-int",
        });
      }
    }
  }
}

/** Matchers comparing the subject with their one argument. */
const COMPARING_MATCHERS: ReadonlySet<string> = new Set([
  "toBe",
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeLessThan",
  "toBeLessThanOrEqual",
  "toContain",
]);

/** In a unit `test`, a matcher's argument must be a value the subject can
 *  meet, as an `==` operand must (for `toContain`, one the collection can
 *  hold).  The assertion renders into compiled code, where a misfit either does
 *  not compile or fails for a reason the test does not name.  A literal
 *  argument is judged on the resolved IR (`checkMatcherLiteralType`), and a
 *  string literal stands for an id or a point in time.  A `test e2e` reads wire
 *  values, whose types are not the model's, and is not judged. */
export function checkMatcherArgTypes(model: Model, accept: ValidationAcceptor): void {
  for (const stmt of modelContents(model)) {
    if (!isExpectStmt(stmt) || isTestE2E(stmt.$container)) continue;
    const matcher = trailingMatcher(stmt.expr);
    const arg = matcher?.args[0]?.value;
    if (!matcher || !arg || !COMPARING_MATCHERS.has(matcher.member)) continue;
    if (!isPostfixChain(stmt.expr)) continue;
    const subject = stmt.expr.head;
    // Only `expect(<subject>)[.not].<matcher>(…)`: a longer chain reads on.
    if (stmt.expr.suffixes.length !== (isNegated(stmt.expr) ? 2 : 1)) continue;
    const env = envForNode(stmt);
    let expected = typeOf(subject, env);
    if (matcher.member === "toContain") {
      const held = expected.kind === "optional" ? expected.inner : expected;
      if (held.kind === "array") expected = held.element;
    }
    if (expected.kind === "unknown") continue;
    const bad = misfit(
      arg,
      env,
      (t, e) =>
        isLiteralValue(e) ||
        comparable(expected, t) ||
        isAssignable(t, expected) ||
        isAssignable(expected, t) ||
        canPromoteLiteralTo(e, expected),
    );
    if (!bad) continue;
    accept(
      "error",
      diagMessage("loom.matcher-type-mismatch#argument", {
        actual: subject.$cstNode?.text ?? "",
        type: typeToString(expected),
        matcher: matcher.member,
        argType: typeToString(bad.type),
      }),
      { node: bad.node, code: "loom.matcher-type-mismatch" },
    );
  }
}

const isLiteralValue = (e: Expression | undefined): boolean =>
  isStringLit(e) || isIntLit(e) || isDecLit(e) || isBoolLit(e);

/** The grammar's `ThrowKind` slot is reachable on ANY member call — it had to
 *  be, because `precondition` / `invariant` are hard keywords that no ordinary
 *  argument rule can carry (see `PostfixSuffix` in `ddd.langium`).  The
 *  matcher catalogue is closed and compiler-known, so the reach that the
 *  grammar cannot narrow, the validator does: the two words mean the failure
 *  rung of a `toThrow`, and nothing else.
 *
 *  Without this, `wo.complete(precondition)` — or `expect(x).toBe(invariant)` —
 *  would parse clean and then lower to a call whose argument list silently
 *  DROPPED the word, since `throwKind` is a sibling of `args`, not a member of
 *  it.  That is the "validates clean, then means something else" shape this
 *  repo refuses; name it at the author's own source span instead. */
export function checkThrowKindPlacement(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isMemberSuffix(node)) continue;
    const ms = node as MemberSuffix;
    if (!ms.throwKind || ms.member === "toThrow") continue;
    accept(
      "error",
      diagMessage("loom.throw-kind-outside-tothrow", { kind: ms.throwKind, member: ms.member }),
      { node: ms, property: "member", code: "loom.throw-kind-outside-tothrow" },
    );
  }
}

/** Does this `test e2e` block lower to the Playwright (`.ui.spec.ts`) renderer
 *  rather than the vitest+fetch one?
 *
 *  Mirrors `lowerE2E`'s kind dispatch in `src/ir/lower/lower.ts` — kept in step
 *  by `test/language/validation/e2e-ui-throw-invalid.test.ts`, which drives
 *  both branches:
 *
 *    - a FRONTEND-only platform (react / static / svelte / vue / angular /
 *      feliz / flutter) can only carry a ui body;
 *    - `elixir` (phoenixLiveView) is fullstack and carries EITHER kind, so the
 *      body's own call ROOT decides — a body reaching `ui.…` produces a ui
 *      spec, one reaching only `api.…` does not;
 *    - every other platform lowers to the api renderer, `mountsUi` or not
 *      (`renderUIE2EFile` filters on `kind === "ui"`, which such a block
 *      never has).
 *
 *  Deliberately reads the AST rather than the IR: the whole point is to report
 *  at the author's own source span, before lowering runs. */
function lowersToUiSpec(block: TestE2E): boolean {
  const declared = block.deployable?.ref?.platform;
  if (declared == null) return false;
  // A backend may be written `family@version` (`node@v5`); the family alone
  // decides.
  const platform = parseBuiltinPlatformRef(declared)?.family ?? declared;
  let isFrontend: boolean;
  try {
    isFrontend = descriptorFor(platform as Platform).isFrontend;
  } catch {
    // Unknown / typo'd platform — `checkDeployablePlatform` reports that
    // separately; say nothing extra here.
    return false;
  }
  if (isFrontend) return true;
  if (!factsFor(platform)?.fullstack) return false;
  // Fullstack: `fullstackE2EKinds` emits a ui spec whenever the body reaches
  // the `ui` root at all (a mixed-root body lowers to BOTH kinds), so follow
  // the root, not the platform.
  return AstUtils.streamAllContents(block).some((n) => isNameRef(n) && n.name === "ui");
}

/** Receiver types that are definitely not a string.  An untyped (`unknown`,
 *  `any`) receiver is not among them: the intrinsic rule keeps applying there,
 *  so a typo'd receiver still learns what `matches` takes. */
const NON_STRING_RECEIVERS: ReadonlySet<string> = new Set([
  "record",
  "valueobject",
  "id",
  "enum",
  "array",
  "generic",
  "union",
  "none",
  "action",
  "slot",
]);

/** False when the typing pass gave `ms`'s receiver a type that is definitely
 *  not a string (optional or not). */
function mayBeStringReceiver(ms: MemberSuffix): boolean {
  const chain = ms.$container;
  if (!isPostfixChain(chain)) return true;
  const typing = typingFor(chain);
  const i = chain.suffixes.indexOf(ms);
  const recv = i <= 0 ? typing.synthAt(chain.head) : typing.synthAt(chain.suffixes[i - 1]!);
  if (!recv) return true;
  const bare = recv.kind === "optional" ? recv.inner : recv;
  if (bare.kind === "primitive") return bare.name === "string";
  return !NON_STRING_RECEIVERS.has(bare.kind);
}

export function checkMatchesCalls(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isMemberSuffix(node)) continue;
    const ms = node as MemberSuffix;
    if (ms.member !== "matches" || !ms.call) continue;
    // `matches` is the STRING intrinsic only on a string receiver; a user
    // function or operation of that name on a record is an ordinary call,
    // checked like any other.  An untyped receiver keeps the intrinsic rule.
    if (!mayBeStringReceiver(ms)) continue;
    // `matches` always takes exactly one string-literal argument.
    if (ms.args.length !== 1) {
      accept("error", diagMessage("loom.matches-arity"), {
        node: ms,
        property: "args",
        code: "loom.matches-arity",
      });
      continue;
    }
    const argWrap = ms.args[0]!;
    const arg = argWrap.value;
    if (argWrap.name) {
      accept("error", diagMessage("loom.matches-named-arg"), {
        node: argWrap,
        property: "name",
        code: "loom.matches-named-arg",
      });
      continue;
    }
    if (arg.$type !== "StringLit") {
      accept("error", diagMessage("loom.matches-not-literal"), {
        node: ms,
        property: "args",
        code: "loom.matches-not-literal",
      });
      continue;
    }
    // Langium's STRING terminal strips the surrounding quotes, so `raw` IS
    // the pattern text as written (a leading `"` is a literal regex char, not
    // a delimiter — no JSON.parse: it would throw on `matches("[A-Z])` and
    // silently unescape `\"a\"` into the WRONG pattern).
    const pattern = (arg as StringLit).value as string;
    try {
      new RegExp(pattern);
    } catch (err) {
      accept(
        "error",
        diagMessage("loom.matches-invalid-regex", {
          reason: err instanceof Error ? err.message : String(err),
        }),
        { node: ms, property: "args", code: "loom.matches-invalid-regex" },
      );
    }
  }
}
