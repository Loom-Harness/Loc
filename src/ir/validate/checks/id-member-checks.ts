// ---------------------------------------------------------------------------
// `loom.member-through-id` — reading a member of another row through its id.
//
// An `X id` names a row; it does not load it.  The language types `owner.name`
// by the aggregate the id names, and every backend renders the read verbatim,
// on a value that is the bare id: the generated project does not compile.  No
// body of a context has the row at hand:
//
//   - a domain body (a derived value, an invariant, a function, an operation
//     and its gates) sees its own row only;
//   - a handler, workflow or domain service reads a row by naming the
//     aggregate (`Owner.get(id)`), so the load is written where it happens;
//   - a query projection says it with `join`; a fold has its event only.
// ---------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { ExprIR, LoomModel, TypeIR } from "../../types/loom-ir.js";
import { type Body, type BodyKind, eachBody, entryName } from "../../util/bodies.js";
import { forEachBodyExpr } from "../../util/model-exprs.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** What a body can read beyond its own row. */
const SEES: Partial<Record<BodyKind, "repositories" | "event" | "query">> = {
  "domain-service": "repositories",
  "command-handler": "repositories",
  "query-handler": "repositories",
  "handler-answer": "repositories",
  "workflow-create": "repositories",
  "workflow-reactor": "repositories",
  "create-answer": "repositories",
  "projection-fold": "event",
  "projection-shape": "query",
  "projection-gate": "query",
};

function idTarget(t: TypeIR): string | undefined {
  if (t.kind === "optional") return idTarget(t.inner);
  return t.kind === "id" ? t.targetName : undefined;
}

/** The dotted path the author wrote, where the receiver is one. */
function pathOf(e: ExprIR): string | undefined {
  if (e.kind === "ref") return e.name;
  if (e.kind === "this") return "this";
  if (e.kind !== "member") return undefined;
  const head = pathOf(e.receiver);
  return head === undefined ? undefined : `${head}.${e.member}`;
}

/** Whether the receiver itself already reads through an id. */
function crossesId(e: ExprIR): boolean {
  if (e.kind !== "member" && e.kind !== "method-call") return false;
  return idTarget(e.receiverType) !== undefined || crossesId(e.receiver);
}

export function validateMemberThroughId(loom: LoomModel, diags: LoomDiagnostic[]): void {
  const seen = new Set<string>();
  const report = (b: Body, member: string, receiver: ExprIR, target: string): void => {
    const path = pathOf(receiver);
    const read = path === undefined ? member : `${path}.${member}`;
    const key = `${b.source}\u0000${read}\u0000${target}`;
    if (seen.has(key)) return;
    seen.add(key);
    diags.push({
      severity: "error",
      code: "loom.member-through-id",
      message: diagMessage("loom.member-through-id", {
        kind: b.kind.replaceAll("-", " "),
        name: entryName(b),
        read,
        target,
        sees: SEES[b.kind] ?? "own row",
      }),
      source: b.source,
    });
  };
  eachBody(
    loom,
    {
      "e2e-test": "a call's answer has its own check (`loom.e2e-unknown-response-field`)",
      "field-mask": "a mask reads the caller only (`loom.field-mask-not-current-user`)",
      "find-filter": "a condition run in the database refuses it (`…-not-queryable`)",
      "retrieval-filter": "a condition run in the database refuses it (`…-not-queryable`)",
      "projection-filter": "a condition run in the database refuses it (`…-not-queryable`)",
    },
    (b) => {
      // A page shows a referenced row through its own reads and controls.
      if (b.ui) return;
      forEachBodyExpr(b, (e) => {
        if (e.kind !== "member" && e.kind !== "method-call") return;
        // `expect(order.owner).toBe(…)`, `expect(…).not`: the test's own words.
        if (e.kind === "method-call" ? e.isIntrinsicMatcher : e.member === "not") return;
        const target = idTarget(e.receiverType);
        // `owner.region.code` is wrong at its first step.
        if (target !== undefined && !crossesId(e.receiver)) report(b, e.member, e.receiver, target);
      });
    },
  );
}
