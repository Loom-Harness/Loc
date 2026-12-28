// ---------------------------------------------------------------------------
// The four type-grounded variant-`match` gates, in ONE place (audit finding
// F56).
//
// `match` has two IR shapes: an `ExprIR` (`kind: "match"`, arms in
// `variantArms`, else in `otherwise`) and a `StmtIR` (`kind: "variant-match"`,
// arms in `arms`, else in `elseBody`).  The gates lived only on the expression
// side, inside `validateVariantMatch`'s visitor, and reached the model through
// `forEachModelExpr` — which hands over EXPRESSIONS.  A `match` written as a
// STATEMENT in a page / component / store action therefore had none of the four
// run.
//
// M-T9.40 already fixed the *expression* half of this exact reach problem
// ("a `match` written anywhere the copy did not reach … was parsed, lowered and
// emitted with none of its four semantic gates run") by widening that visitor
// to `forEachModelExpr`.  The statement form was simply never in scope.
// `validateVariantMatch` (structural-checks.ts) now walks it in both of its
// homes: the three `ActionIR` carriers (`PageIR`, `ComponentIR`, `StoreIR`) and
// the backend bodies (operations, domain services, workflows, handlers).
//
// What that gap shipped: `match await <plain state field>` over a `string`
// validates with ZERO diagnostics, and all four SPA walkers then emit
//
//     await Promise.reject(new Error("no remote op for variant-match"))
//
// as their "no detected remote op" fallback — a guaranteed unhandled rejection
// on every invocation, plus arms binding a discriminant that cannot exist.  The
// fallback is commented in each target as a "typed placeholder … so the
// statement is never dropped": the intent was to avoid a SILENT DROP, and the
// result was a runtime bomb instead.  The right layer to refuse it is here, in
// phase ⑦ — the generator cannot raise a `loom.*` diagnostic without inverting
// the pipeline.
//
// Closed by M-T5.43 V14: the statement's `subjectType` is now the awaited
// operation's declared return, and `validateVariantMatch` (structural-checks.ts)
// runs these gates over every page / component / store action statement.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { matchCoverage } from "../../../util/match-coverage.js";
import { typeKey, variantTag } from "../../stdlib/unions.js";
import type { TypeIR } from "../../types/loom-ir.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The shape both `match` forms reduce to, so one gate serves both. */
export interface VariantMatchShape {
  subjectType?: TypeIR;
  arms: readonly { varType: TypeIR; ok?: true; binding?: string }[];
  /** The subject is a write that answers nothing (`awaitedAnswer`): its success
   *  arm is `Ok => …`, which binds nothing. */
  answersNothing?: boolean;
  /** The subject is a write that answers one plain value: its type, as a model
   *  spells it.  Its success arm is that type's. */
  answers?: string;
  /** True when an `else` / `otherwise` branch is present — it makes any
   *  uncovered variant intentional, so the exhaustiveness gate stands down. */
  hasElse: boolean;
  /** The `match` is used for its value, so a variant it misses leaves none: an
   *  error.  One used for its effects does nothing for that variant: a warning. */
  isValue: boolean;
}

/**
 * Run the four type-grounded gates over one variant `match`:
 * non-union subject, unknown variant, duplicate variant, non-exhaustive.
 * The AST validator owns the syntactic constraints (empty match,
 * subject-not-simple); these need the resolved union variant set.
 */
export function checkVariantMatchShape(
  m: VariantMatchShape,
  source: string,
  diags: LoomDiagnostic[],
): void {
  if (m.answersNothing) {
    for (const [i, arm] of m.arms.entries()) {
      if (!arm.ok) {
        diags.push({
          severity: "error",
          code: "loom.match-unknown-variant",
          message: diagMessage("loom.match-unknown-variant#no-result", {
            varType: variantTag(arm.varType),
          }),
          source,
        });
      } else if (arm.binding !== undefined) {
        diags.push({
          severity: "error",
          code: "loom.match-unknown-variant",
          message: diagMessage("loom.match-unknown-variant#ok-binding", { binding: arm.binding }),
          source,
        });
      } else if (m.arms.findIndex((a) => a.ok) !== i) {
        diags.push({
          severity: "error",
          code: "loom.match-duplicate-variant",
          message: diagMessage("loom.match-duplicate-variant", { varType: "Ok" }),
          source,
        });
      }
    }
    return;
  }
  const { answers } = m;
  if (answers !== undefined) {
    const known = m.subjectType?.kind === "union" ? m.subjectType.variants.map(typeKey) : [];
    const strangers = m.arms.filter((a) => a.ok || !known.includes(typeKey(a.varType)));
    for (const arm of strangers) {
      diags.push({
        severity: "error",
        code: "loom.match-unknown-variant",
        message: diagMessage("loom.match-unknown-variant#answer", {
          varType: arm.ok ? "Ok" : variantTag(arm.varType),
          answers,
        }),
        source,
      });
    }
    if (strangers.length > 0) return;
  }
  if (m.arms.some((a) => a.ok)) {
    diags.push({
      severity: "error",
      code: "loom.match-unknown-variant",
      message: diagMessage("loom.match-unknown-variant#ok-on-value", {}),
      source,
    });
    return;
  }
  // A `T?` subject matches as `T or none` (D-ABSENCE-MODEL).
  const subjectType: TypeIR | undefined =
    m.subjectType?.kind === "optional"
      ? { kind: "union", variants: [m.subjectType.inner, { kind: "none" }] }
      : m.subjectType;
  // Non-union subject — the scrutinee must resolve to an `or`-union.
  if (subjectType?.kind !== "union") {
    diags.push({
      severity: "error",
      code: "loom.match-non-union-subject",
      message: diagMessage("loom.match-non-union-subject", {
        subjectType: subjectType ? typeKey(subjectType) : "unresolved",
      }),
      source,
    });
    return;
  }
  const { arms, missing } = matchCoverage(
    subjectType.variants.map(typeKey),
    m.arms.map((a) => typeKey(a.varType)),
  );
  for (const [i, { varType }] of m.arms.entries()) {
    if (arms[i] === "unknown") {
      diags.push({
        severity: "error",
        code: "loom.match-unknown-variant",
        message: diagMessage("loom.match-unknown-variant", {
          varType: variantTag(varType),
          variants: [...subjectType.variants.map(variantTag)].join(" | "),
        }),
        source,
      });
    } else if (arms[i] === "duplicate") {
      diags.push({
        severity: "error",
        code: "loom.match-duplicate-variant",
        message: diagMessage("loom.match-duplicate-variant", { varType: variantTag(varType) }),
        source,
      });
    }
  }
  if (m.hasElse || missing.length === 0) return;
  const missingTags = subjectType.variants
    .filter((v) => missing.includes(typeKey(v)))
    .map(variantTag);
  const names = missingTags.map((t) => `'${t}'`).join(", ");
  diags.push({
    severity: m.isValue ? "error" : "warning",
    code: "loom.match-non-exhaustive",
    message: m.isValue
      ? diagMessage("loom.match-non-exhaustive", { missingTags: names })
      : diagMessage("loom.match-non-exhaustive#statement", { missingTags: names }),
    source,
  });
}
