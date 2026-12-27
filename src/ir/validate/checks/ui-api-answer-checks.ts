// -------------------------------------------------------------------------
// `loom.api-answer-out-of-place` — an api read used where nothing waits for it.
//
// A page holds a read as a query, which has no answer until the server has
// replied.  An element of a body waits for the answer
// (`src/generator/_walker/shared/api-answer.ts`), and a page whose `action` uses
// a handle's answer is shown once it is there.  A `derived`, a page title and a
// `state` default are computed before the page has any query, and a bare call in
// an `action` is sent when the action runs: none of them has an answer to compute
// with.
//
// In a body, a record or a list standing where text goes has nothing to show.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import { listCallName } from "../../../util/openapi-ids.js";
import { isWalkerPrimitive, WALKER_PRIMITIVE_SLOTS } from "../../../util/walker-primitive-names.js";
import {
  type ApiRead,
  answerUsesOf,
  evaluatedBy,
  isApiRead,
  readPart,
} from "../../plan/api-answers.js";
import type { ComponentIR, ExprIR, PageIR, StoreIR } from "../../types/loom-ir.js";
import { allHostBodies, type BodyKind } from "../../util/bodies.js";
import { walkExprDeep, walkStmtsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The bodies computed before the page has a query, as a message names them. */
const EARLY_PLACES: Partial<Record<BodyKind, (name: string) => string>> = {
  "state-init": (name) => `the default of state '${name}'`,
  derived: (name) => `derived '${name}'`,
  "page-title": () => "the page title",
};

const SHOWN: ReadonlySet<BodyKind> = new Set(["page-body", "component-body"]);

/** Does the read answer one value a page can write as text? */
function answersText(read: ApiRead): boolean {
  const t = read.pageApiOp.responseType;
  const inner = t?.kind === "optional" ? t.inner : t;
  return inner !== undefined && (inner.kind === "primitive" || inner.kind === "enum");
}

/** The expressions of `body` that stand as a child of their own: the body
 *  itself, and each child of a container. */
function childrenOf(body: ExprIR): ExprIR[] {
  const out: ExprIR[] = [body];
  walkExprDeep(body, (e) => {
    if (e.kind !== "call" || e.callKind !== "free") return;
    if (!isWalkerPrimitive(e.name) || WALKER_PRIMITIVE_SLOTS.has(e.name)) return;
    out.push(...e.args.filter((_, i) => e.argNames?.[i] === undefined));
  });
  return out;
}

export function checkApiAnswers(
  host: PageIR | ComponentIR | StoreIR,
  where: string,
  diags: LoomDiagnostic[],
): void {
  const flagged = new Set<string>();
  // As the author writes it: the list read is called by its handler's name.
  const nameOf = (r: ApiRead) => {
    const op = r.pageApiOp;
    return `${op.apiName}.${op.verb === "all" ? listCallName(op.aggregate) : op.operationId}`;
  };
  const report = (place: string, read: string): void => {
    if (flagged.has(`${place}|${read}`)) return;
    flagged.add(`${place}|${read}`);
    diags.push({
      severity: "error",
      code: "loom.api-answer-out-of-place",
      message: diagMessage("loom.api-answer-out-of-place", { place, read }),
      source: where,
      origin: "origin" in host ? host.origin : undefined,
    });
  };
  // Computed before the page has a query, so not even `isLoading` can be read.
  const early = (place: string, e: ExprIR): void => {
    const found: ApiRead[] = [];
    walkExprDeep(e, (x) => {
      if (isApiRead(x)) found.push(x);
    });
    for (const r of found) report(place, nameOf(r));
  };
  const shown: ExprIR[] = [];
  allHostBodies(host, (b) => {
    if (b.form === "stmts" && b.kind === "action") {
      for (const top of b.stmts)
        walkStmtsDeep(top, (s) => {
          // A handle's answer is there when the action runs: the page waits.
          for (const u of answerUsesOf(evaluatedBy(s)).uses.filter((x) => isApiRead(x.node)))
            report(`action '${b.decl.name}'`, nameOf(u.read));
        });
    }
    if (b.form !== "expr") return;
    const place = EARLY_PLACES[b.kind];
    if (place) early(place(b.member ?? ""), b.expr);
    if (SHOWN.has(b.kind)) shown.push(b.expr);
  });
  for (const child of shown.flatMap(childrenOf)) {
    const read = isApiRead(child) ? child : readPart(child)?.read;
    const answer = isApiRead(child) || readPart(child)?.part === "data";
    if (!read || !answer || answersText(read)) continue;
    diags.push({
      severity: "error",
      code: "loom.api-answer-out-of-place",
      message: diagMessage("loom.api-answer-out-of-place#no-text", { read: nameOf(read) }),
      source: where,
      origin: "origin" in host ? host.origin : undefined,
    });
  }
}
