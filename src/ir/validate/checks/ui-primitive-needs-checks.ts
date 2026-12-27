// What a page primitive cannot render without.  The walker leaves an
// `unrendered:` comment where one of these is missing; on a ui that takes new
// rendering the author hears it here, at the page, instead of from
// `ddd generate system` about an emitted file.

import { diagMessage } from "../../../diagnostics/messages.js";
import { isBuiltinIconName } from "../../../util/builtin-icons.js";
import type { ComponentIR, ExprIR, PageIR } from "../../types/loom-ir.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { namedArg, walkerRenderedExprs } from "./ui-checks-shared.js";

type PrimitiveCall = Extract<ExprIR, { kind: "call" }>;

const positionals = (e: PrimitiveCall): ExprIR[] => e.args.filter((_, i) => !e.argNames?.[i]);
const has = (e: PrimitiveCall, name: string): boolean => namedArg(e, name) !== undefined;
const isLambda = (e: ExprIR): boolean => e.kind === "lambda";

/** primitive → what it needs, in the order the message lists it: the words for
 *  it, and whether the call has it. */
const NEEDS: Readonly<Record<string, readonly [string, (e: PrimitiveCall) => boolean][]>> = {
  Icon: [["`name:` or `svg:`", (e) => has(e, "name") || has(e, "svg")]],
  IdLink: [["`of:`, the aggregate the id belongs to", (e) => has(e, "of")]],
  KeyValueRow: [["a value after its label", (e) => positionals(e).length > 1]],
  Column: [["a cell, `row => …`", (e) => positionals(e).some(isLambda)]],
  Tab: [["content after its label", (e) => positionals(e).length > 1]],
  Timeline: [["`of:`, the entries it lists", (e) => has(e, "of") || positionals(e).length > 0]],
  ProvenanceInfo: [
    ["`of:`, the record", (e) => has(e, "of") || positionals(e).length > 0],
    ["`field:`", (e) => has(e, "field")],
  ],
  For: [
    ["`each:`, the list", (e) => has(e, "each") || positionals(e).some((a) => !isLambda(a))],
    [
      "an item, `row => …`",
      (e) => positionals(e).some(isLambda) || namedArg(e, "render")?.kind === "lambda",
    ],
  ],
  CreateForm: [["the create it sends", (e) => has(e, "of") || positionals(e).length > 0]],
  WorkflowForm: [["the workflow it starts", (e) => has(e, "runs") || positionals(e).length > 0]],
  Action: [["the operation it runs, `row.confirm`", (e) => positionals(e).length > 0]],
};

/** `loom.page-primitive-arg-missing` and `loom.page-primitive-arg-invalid`: a
 *  primitive written without a part it cannot render without, an icon name that
 *  is not in the set, and a `single:` view over a list read. */
export function checkPrimitiveNeeds(
  host: PageIR | ComponentIR,
  where: string,
  diags: LoomDiagnostic[],
): void {
  const at = { severity: "error" as const, source: where, origin: host.origin };
  for (const root of walkerRenderedExprs(host)) {
    walkExprDeep(root, (e) => {
      if (e.kind !== "call" || e.callKind !== "free") return;
      for (const [arg, met] of NEEDS[e.name] ?? []) {
        if (met(e)) continue;
        diags.push({
          ...at,
          code: "loom.page-primitive-arg-missing",
          message: diagMessage("loom.page-primitive-arg-missing#needs", { name: e.name, arg }),
        });
      }
      const icon = e.name === "Icon" && !has(e, "svg") ? namedArg(e, "name") : undefined;
      if (icon?.kind === "literal" && icon.lit === "string" && !isBuiltinIconName(icon.value)) {
        diags.push({
          ...at,
          code: "loom.page-primitive-arg-invalid",
          message: diagMessage("loom.page-primitive-arg-invalid#icon-name", { icon: icon.value }),
        });
      }
      const single = e.name === "QueryView" ? namedArg(e, "single") : undefined;
      const read = namedArg(e, "of");
      if (
        single?.kind === "literal" &&
        single.value === "true" &&
        read?.kind === "call" &&
        read.callKind === "page-api-op" &&
        read.pageApiOp.kind === "find" &&
        read.pageApiOp.verb === "all"
      ) {
        diags.push({
          ...at,
          code: "loom.page-primitive-arg-invalid",
          message: diagMessage("loom.page-primitive-arg-invalid#single-list"),
        });
      }
    });
  }
}
