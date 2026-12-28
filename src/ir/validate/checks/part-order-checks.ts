// -------------------------------------------------------------------------
// `loom.containment-order-lost` — a part list keeps no order of its own.
//
// A part list reads in the order its parts were added, however the aggregate is
// stored: a part table is read by the ids, which are made in that order.  So a
// body that writes a sorted list back (`lines := lines.sortBy(l => l.sku)`) asks
// for an order that is gone at the next read, and is refused.  Sorting is for
// where the list is read.
//
// What counts is a sort of parts that already exist.  Parts built from a sorted
// source (`rows.sortBy(r => r.at).map(r => Line { … })`) are made in the sorted
// order, and read back in it.
//
// A list written out (`lines := [b, a]`) is the same request when it names a part
// that already exists behind another element: the part keeps its older place.
// -------------------------------------------------------------------------

import { diagMessage } from "../../../diagnostics/messages.js";
import type { BoundedContextIR, ExprIR, StmtIR, TypeIR } from "../../types/loom-ir.js";
import { eachContextBody } from "../../util/bodies.js";
import { walkExprDeep, walkStmtDeep, walkStmtExprsDeep } from "../../util/walk.js";
import type { LoomDiagnostic } from "./diagnostic.js";

type Lets = ReadonlyMap<string, ExprIR>;

const isPartList = (t: TypeIR | undefined): boolean =>
  t?.kind === "optional" ? isPartList(t.inner) : t?.kind === "array" && t.element.kind === "entity";

const isPart = (t: TypeIR | undefined): boolean =>
  t?.kind === "optional" ? isPart(t.inner) : t?.kind === "entity";

/** True when `e` names a part that is there already: a value object is no part,
 *  and a part made here, or bound by a `let` that makes it, is new. */
function isStoredPart(e: ExprIR, lets: Lets): boolean {
  switch (e.kind) {
    case "paren":
      return isStoredPart(e.inner, lets);
    case "member":
      return isPart(e.memberType);
    case "method-call":
      return e.isCollectionOp === true && isPartList(e.receiverType);
    case "ref": {
      const bound = lets.get(e.name);
      return bound ? bound !== e && isStoredPart(bound, lets) : isPart(e.type);
    }
    case "literal":
    case "this":
    case "id":
    case "action-ref":
    case "modelText":
    case "call":
    case "lambda":
    case "new":
    case "object":
    case "list":
    case "authz-filter":
    case "exists":
    case "unary":
    case "binary":
    case "ternary":
    case "coalesce":
    case "convert":
    case "duration":
    case "i18nFormat":
    case "match":
      return false;
    default: {
      const unhandled: never = e;
      return unhandled;
    }
  }
}

/** True when `e` is a list of parts in an order that is not the one they were
 *  added in: a sort's, or one written out. */
function isReordered(e: ExprIR, lets: Lets, seen: ReadonlySet<string> = new Set()): boolean {
  const sorted = (x: ExprIR | undefined): boolean => x !== undefined && isReordered(x, lets, seen);
  switch (e.kind) {
    case "paren":
      return sorted(e.inner);
    case "ternary":
      return sorted(e.then) || sorted(e.otherwise);
    case "coalesce":
      return sorted(e.left) || sorted(e.fallback);
    case "match":
      return [...e.arms, ...e.variantArms].some((a) => sorted(a.value)) || sorted(e.otherwise);
    case "ref": {
      const bound = seen.has(e.name) ? undefined : lets.get(e.name);
      return bound !== undefined && isReordered(bound, lets, new Set([...seen, e.name]));
    }
    case "member":
      return isPartList(e.receiverType) && sorted(e.receiver);
    case "method-call": {
      if (!e.isCollectionOp || !isPartList(e.receiverType)) return false;
      if (e.member === "sortBy") return true;
      // A `map` that builds each part makes the ids in the order it runs.
      const [body] = e.args;
      const builds = e.member === "map" && body?.kind === "lambda" && body.body?.kind === "new";
      return !builds && sorted(e.receiver);
    }
    case "list":
      return e.elements.some((x, i) => i > 0 && isStoredPart(x, lets));
    // No list of parts, or one in the order they are made.
    case "literal":
    case "this":
    case "id":
    case "action-ref":
    case "modelText":
    case "call":
    case "lambda":
    case "new":
    case "object":
    case "authz-filter":
    case "exists":
    case "unary":
    case "binary":
    case "convert":
    case "duration":
    case "i18nFormat":
      return false;
    default: {
      const unhandled: never = e;
      return unhandled;
    }
  }
}

export function validatePartListOrder(ctx: BoundedContextIR, diags: LoomDiagnostic[]): void {
  eachContextBody(
    ctx,
    { test: "a test asserts on a list and stores none", expr: "an expression stores nothing" },
    (b) => {
      if (b.form !== "stmts") return;
      const lets = new Map<string, ExprIR>();
      const refuse = (list: string, origin: StmtIR["origin"]): void => {
        diags.push({
          severity: "error",
          code: "loom.containment-order-lost",
          message: diagMessage("loom.containment-order-lost", { list }),
          source: b.source,
          origin,
        });
      };
      const visit = (s: StmtIR): void => {
        if (s.kind === "let") lets.set(s.name, s.expr);
        if (s.kind === "assign" && isPartList(s.targetType) && isReordered(s.value, lets))
          refuse(s.target.segments.join("."), s.origin);
        walkStmtExprsDeep(s, (x) =>
          walkExprDeep(x, (e) => {
            if (e.kind !== "new") return;
            for (const f of e.fields) if (isReordered(f.value, lets)) refuse(f.name, s.origin);
          }),
        );
      };
      for (const s of b.stmts) walkStmtDeep(s, visit);
    },
  );
}
