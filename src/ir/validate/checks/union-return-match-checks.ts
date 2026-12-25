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

import type { EnrichedLoomModel, ExprIR, ReturnTag, TypeIR } from "../../types/loom-ir.js";
import { allContexts } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { entryResult } from "../../util/entry-result.js";

import { walkStmtsDeep } from "../../util/walk.js";
import { commandCreateResult, commandStarts } from "../../util/workflow-command-route.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type MatchExpr = Extract<ExprIR, { kind: "match" }>;

/** The `match` an answered value is, through parentheses. */
function matchOf(e: ExprIR): MatchExpr | undefined {
  if (e.kind === "paren") return matchOf(e.inner);
  return e.kind === "match" ? e : undefined;
}

/** Every case of the match, and of every match nested in an arm, lands in an
 *  arm. */
function isExhaustive(m: MatchExpr): boolean {
  const nested = [...m.arms, ...m.variantArms].map((a) => a.value);
  if (m.otherwise) nested.push(m.otherwise);
  if (!nested.every((v) => answers(matchOf(v)))) return false;
  if (m.otherwise) return true;
  if (!m.subject) return false;
  const variants = m.subjectType?.kind === "union" ? m.subjectType.variants : [];
  const named = new Set(m.variantArms.map((a) => typeKey(a.varType)));
  return variants.length > 0 && variants.every((v) => named.has(typeKey(v)));
}

const answers = (m: MatchExpr | undefined): boolean => !m || isExhaustive(m);

/** Lowering gave every leaf of the answered match a declared variant. */
const isTagged = (t: ReturnTag): boolean => (Array.isArray(t) ? t.every(isTagged) : t !== "");

/** What a routed entry point answers, with the variant each of its leaves was
 *  tagged by the lowering. */
interface Entry {
  readonly name: string;
  readonly type?: TypeIR;
  readonly value?: ExprIR;
  readonly returnTags?: readonly ReturnTag[];
}

export function validateUnionReturnMatch(loom: EnrichedLoomModel, diags: LoomDiagnostic[]): void {
  for (const ctx of allContexts(loom)) {
    const report = (owner: string, type: TypeIR, m: MatchExpr, tagged: boolean): void => {
      if (type.kind !== "union") return;
      const source = `${ctx.name}/${owner.replace(".", "/")}`;
      const union = type.variants.map(variantTag).join(" | ");
      if (!isExhaustive(m)) {
        diags.push({
          severity: "error",
          code: "loom.union-return-match-nonexhaustive",
          message: diagMessage("loom.union-return-match-nonexhaustive", {
            operation: owner,
            union,
          }),
          source,
        });
      } else if (!tagged) {
        diags.push({
          severity: "error",
          code: "loom.union-return-match-nonexhaustive",
          message: diagMessage("loom.union-return-match-nonexhaustive#untagged", {
            operation: owner,
            union,
          }),
          source,
        });
      }
    };
    const handlerAnswers: Entry[] = [];
    eachContextBody(ctx, {}, (b) => {
      if (b.kind === "handler-answer" && b.form === "expr" && !b.decl.extern) {
        const { name, returnType, returnTags } = b.decl;
        handlerAnswers.push({ name, type: returnType, value: b.expr, returnTags });
      }
      if (b.form !== "stmts" || !("returnType" in b.decl)) return;
      const type = b.decl.returnType;
      if (type?.kind !== "union") return;
      const owner = b.source.slice(ctx.name.length + 1).replace("/", ".");
      for (const top of b.stmts) {
        walkStmtsDeep(top, (s) => {
          if (s.kind !== "return") return;
          const m = matchOf(s.value);
          if (m) report(owner, type, m, s.armVariants !== undefined);
        });
      }
    });
    // A routed entry point answering a `T or E` result (`returnTags`).
    const entries: Entry[] = [
      ...handlerAnswers,
      ...ctx.workflows.flatMap(commandStarts).map(({ wf, beside }) => ({
        name: beside ? `${wf.name}.${beside}` : wf.name,
        ...commandCreateResult(wf),
      })),
    ];
    for (const e of entries) {
      const { type, value, returnTags } = e;
      const m = value && matchOf(value);
      if (!type || !m || !entryResult({ returnType: type })) continue;
      const tags = returnTags ?? [];
      report(e.name, type, m, tags.length > 0 && tags.every(isTagged));
    }
  }
}
