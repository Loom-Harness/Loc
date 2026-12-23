// ---------------------------------------------------------------------------
// A `return match` in a union-returning operation answers every case.
//
// The value `match` is tagged per arm (`armVariants`), which needs every case
// to land in an arm: an `else`, or a variant form naming every variant of its
// subject.  A case with no arm has no variant to answer, and each backend
// would emit a different wrong value for it (a mistyped literal on node, a
// null variant record on .NET / Java).  Refused here, where the resolved
// match is on the IR.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { typeKey, variantTag } from "../../stdlib/unions.js";
import type { EnrichedLoomModel, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type MatchExpr = Extract<ExprIR, { kind: "match" }>;

function isExhaustive(m: MatchExpr): boolean {
  if (m.otherwise) return true;
  if (!m.subject) return false;
  const variants = m.subjectType?.kind === "union" ? m.subjectType.variants : [];
  const named = new Set(m.variantArms.map((a) => typeKey(a.varType)));
  return variants.length > 0 && variants.every((v) => named.has(typeKey(v)));
}

export function validateUnionReturnMatch(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const ctx of allContexts(loom)) {
    eachContextBody(
      ctx,
      {
        expr: "an expression holds no `return` statement",
        workflow: "a workflow or handler answers through its `returnValue`, not a `return`",
        test: "a test returns nothing",
      },
      (b) => {
        if (b.form !== "stmts") return;
        const { name, returnType } = b.decl as { name?: string; returnType?: TypeIR };
        if (returnType?.kind !== "union") return;
        const owner = b.source.split("/")[1];
        const union = returnType.variants.map(variantTag).join(" | ");
        for (const top of b.stmts) {
          walkStmtsDeep(top, (s) => {
            if (s.kind !== "return" || s.value.kind !== "match" || isExhaustive(s.value)) return;
            diags.push({
              severity: "error",
              code: "loom.union-return-match-nonexhaustive",
              message: diagMessage("loom.union-return-match-nonexhaustive", {
                operation: `${owner}.${name}`,
                union,
              }),
              source: `${ctx.name}/${owner}/${name}`,
            });
          });
        }
      },
    );
  }
}
