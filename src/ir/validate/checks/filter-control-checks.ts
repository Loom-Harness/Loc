// `loom.ui-control-binding` — what a control outside a form can be bound to
// (`src/ir/plan/filter-controls.ts`).  A name that is no state field is
// `loom.page-primitive-arg-form`'s to report.

import { diagMessage } from "../../../diagnostics/messages.js";
import {
  boundState,
  controlArg,
  FORM_ONLY_INPUTS,
  heldValue,
  offersOwnOptions,
  picksSeveral,
} from "../../plan/filter-controls.js";
import type { DeclaredSystemIR, ExprIR, TypeIR } from "../../types/loom-ir.js";
import { forEachUiExpr } from "../../util/model-exprs.js";
import { walkExprDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type Call = ExprIR & { kind: "call" };
type Report = (call: ExprIR, message: string) => void;

const isA = (t: TypeIR | undefined, name: string): boolean =>
  t?.kind === "primitive" && t.name === name;

/** The type of the value a state field that may hold none holds otherwise. */
const optionalOne = (t: TypeIR | undefined): TypeIR | undefined =>
  t?.kind === "optional" ? t.inner : undefined;

function checkSelect(call: Call, site: string, report: Report): void {
  const state = boundState(call, "bind");
  if (!state?.type) return;
  const held = heldValue(state.type);
  const { name } = state;
  if (held.list && !picksSeveral(call))
    report(call, diagMessage("loom.ui-control-binding#select-several", { site, state: name }));
  else if (!held.list && picksSeveral(call))
    report(call, diagMessage("loom.ui-control-binding#select-one", { site, state: name }));
  else if (!controlArg(call, "options") && !offersOwnOptions(held.one))
    report(call, diagMessage("loom.ui-control-binding#select-options", { site, state: name }));
}

function checkRange(call: Call, site: string, report: Report): void {
  const end = (name: string) => optionalOne(boundState(call, name)?.type);
  const ends = ["from", "to", "before"].filter((n) => controlArg(call, n)).join();
  const days = ends === "from,to" && isA(end("from"), "date") && isA(end("to"), "date");
  const instants =
    ends === "from,before" && isA(end("from"), "datetime") && isA(end("before"), "datetime");
  if (!days && !instants) report(call, diagMessage("loom.ui-control-binding#range", { site }));
}

function checkBar(call: Call, site: string, report: Report): void {
  if (controlArg(call, "page") && !isA(boundState(call, "page")?.type, "int"))
    report(call, diagMessage("loom.ui-control-binding#page", { site }));
  for (const arg of call.args)
    walkExprDeep(arg, (e) => {
      if (e.kind === "call" && FORM_ONLY_INPUTS.has(e.name))
        report(e, diagMessage("loom.ui-control-binding#form-input", { site, input: e.name }));
    });
}

export function validateFilterControls(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  for (const ui of sys.uis)
    forEachUiExpr(ui, ({ expr, source }) => {
      if (expr.kind !== "call") return;
      const report: Report = (at, message) => {
        diags.push({
          severity: "error",
          code: "loom.ui-control-binding",
          message,
          source,
          ...(at.origin ? { origin: at.origin } : {}),
        });
      };
      if (expr.name === "SelectField") checkSelect(expr, source, report);
      else if (expr.name === "DateRangeField") checkRange(expr, source, report);
      else if (expr.name === "FilterBar") checkBar(expr, source, report);
      else if (expr.name === "DateField") {
        const type = boundState(expr, "bind")?.type;
        if (!isA(type && heldValue(type).one, "date") || heldValue(type!).list)
          report(expr, diagMessage("loom.ui-control-binding#date", { site: source }));
      }
    });
}
