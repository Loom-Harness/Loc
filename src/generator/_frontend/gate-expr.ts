// Frontend authorization-gate expression renderer (D-AUTH-OIDC, UI gate).
//
// A `page { requires <expr> }` (and, later, an operation UI gate) carries a
// currentUser-only boolean `ExprIR` — the same gate the backend evaluates to a
// 403.  The generated frontend evaluates it client-side against the verified
// session claims (`useSession().user`) so a forbidden page renders a `<Forbidden/>`
// fallback instead of its body, the read-side mirror of the backend gate.
//
// This is a deliberately small, closed renderer — NOT the full backend
// `render-expr`.  The gate validator (the page/operation `requires` rules)
// restricts gates to `currentUser` + constants +
// boolean/comparison operators, so only that subset is rendered here; anything
// outside it throws (a gate the UI can't evaluate is a generation-time error, not
// silent degradation).  The output is plain JS boolean syntax, identical across
// the JS-family frontends (React / Vue / Svelte / Angular), so each framework
// host reuses this one renderer.
//
// The throws below are INTERNAL INVARIANTS, not the user-facing diagnostic.
// `loom.page-gate-not-client-evaluable` (`src/ir/validate/checks/ui-gate-checks.ts`,
// over the subset described once in `src/ir/util/ui-gate.ts`) refuses such a gate
// at phase ⑦, before any emitter runs — so reaching one of these throws means the
// IR check and this renderer have drifted apart, which is a compiler bug and not
// something an author can cause from `.ddd`.  (Audit D2: they used to be the
// FIRST thing the author heard — a bare JS `Error` with no `loom.*` code, no page
// name and no source position, after `0 error(s), 0 warning(s)`.)
// `tryRenderGate` below is a different contract: it is the best-effort
// CLASSIFIER for ACTION gates, which are legitimately allowed to fall outside
// the subset (the backend 403 still enforces them).

import type { BinOp, ExprIR } from "../../ir/types/loom-ir.js";
import { isPrincipalIsSystem } from "../../ir/util/system-principal.js";
import { nullishOperand } from "../_expr/coalesce.js";
import { groupedOperand, groupedOperands } from "../_expr/grouping.js";
import { jsLongLiteral, jsLongOperands } from "../_expr/js-long.js";

/** A client-side gate reads `currentUser.isSystem` as `false`: a browser user
 *  is never the system principal (D-REACTOR-SYSTEM-PRINCIPAL), and the session
 *  user carries no such claim.  Every frontend's gate spelling asks this
 *  before rendering a claim access. */
export function gateReadsSystemPrincipal(e: ExprIR): boolean {
  return isPrincipalIsSystem(e);
}

/** Binary operators that differ between Loom source and JS output; the rest
 *  pass through verbatim. */
const JS_BIN_OP: Partial<Record<BinOp, string>> = {
  "==": "===",
  "!=": "!==",
};

/**
 * Render a currentUser-only gate `ExprIR` to a JS boolean expression, with
 * `userVar` as the rendered name of the session-user local (e.g. `currentUser`).
 * Throws on any node outside the gate subset.
 */
export function renderGateExpr(e: ExprIR, userVar: string): string {
  switch (e.kind) {
    case "ref":
      if (e.refKind === "current-user") return userVar;
      // An enum-typed claim compares against the enum member's wire value —
      // the bare member name string (`role == Admin` → `role === "Admin"`).
      if (e.refKind === "enum-value") return JSON.stringify(e.name);
      throw new Error(
        `UI gate: reference '${e.name}' (${e.refKind}) is not evaluable client-side — a gate may only touch currentUser and constants.`,
      );
    case "literal":
      return renderLiteral(e.lit, e.value);
    case "member":
      if (gateReadsSystemPrincipal(e)) return "false";
      // Claim access — `currentUser.role`, `currentUser.tenant.tier`.  The
      // session-user local is bound loosely (dynamic JWT claims), so chained
      // access stays type-clean.
      return `${renderGateExpr(e.receiver, userVar)}.${e.member}`;
    case "method-call":
      // The only method the gate grammar admits is collection membership
      // (`currentUser.permissions.contains(x)` → `.includes(x)`).
      if (e.isCollectionOp && e.member === "contains") {
        return `${renderGateExpr(e.receiver, userVar)}.includes(${e.args
          .map((a) => renderGateExpr(a, userVar))
          .join(", ")})`;
      }
      throw new Error(`UI gate: method '.${e.member}' is not supported in a UI gate.`);
    case "binary": {
      const [l, r] = jsLongOperands(...groupedOperands(e, (x) => renderGateExpr(x, userVar)), e);
      return `${l} ${JS_BIN_OP[e.op] ?? e.op} ${r}`;
    }
    case "unary":
      return `${e.op}${groupedOperand(e, (x) => renderGateExpr(x, userVar))}`;
    case "paren":
      return `(${renderGateExpr(e.inner, userVar)})`;
    case "ternary":
      return `${renderGateExpr(e.cond, userVar)} ? ${renderGateExpr(
        e.then,
        userVar,
      )} : ${renderGateExpr(e.otherwise, userVar)}`;
    case "coalesce":
      return `${nullishOperand(renderGateExpr(e.left, userVar))} ?? ${nullishOperand(renderGateExpr(e.fallback, userVar))}`;
    default:
      throw new Error(`UI gate: expression kind '${e.kind}' is not supported in a UI gate.`);
  }
}

/**
 * Best-effort variant of `renderGateExpr`: returns the rendered gate
 * string, or `null` when the expression touches anything outside the
 * currentUser-only subset (i.e. `renderGateExpr` throws).  Action-button
 * gating uses this to decide whether an operation's `requires` predicate is
 * client-evaluable — a gate referencing `this.<field>` / params is left
 * ungated (the backend 403 still enforces it).
 */
export function tryRenderGate(e: ExprIR, userVar: string): string | null {
  try {
    return renderGateExpr(e, userVar);
  } catch {
    return null;
  }
}

function renderLiteral(lit: string, value: string): string {
  switch (lit) {
    case "string":
      return JSON.stringify(value);
    case "bool":
    case "int":
    case "decimal":
      return value;
    case "long":
      return jsLongLiteral(value);
    case "null":
      return "null";
    default:
      // money / now / anything else has no meaningful client-side gate form.
      throw new Error(`UI gate: ${lit} literal is not supported in a UI gate.`);
  }
}
