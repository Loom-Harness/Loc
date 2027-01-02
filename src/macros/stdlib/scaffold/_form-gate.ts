// The gate of a page that is one form: who may send what it sends.
//
// A New page sends its aggregate's create and a workflow's page its start.  The
// page takes that member's `requires`, so a caller the server refuses does not
// meet the whole form, nor a menu link to it.  Only a gate the session decides can
// stand on a page (`loom.page-gate-not-client-evaluable`): one that reads the
// request or a record stays with the server, and the page then has none.

import type { Expression, Statement } from "../../../language/generated/ast.js";
import { PRINCIPAL_IS_SYSTEM } from "../../../util/principal.js";
import { binaryExpr, cloneExpr } from "../../api/index.js";
import { cloneGateInliningPolicies } from "./_policy-inline.js";

/** A create, a start or a handler: `requires` in its header, or first in the
 *  body a macro wrote. */
export interface GatedMember {
  readonly gates: readonly Expression[];
  readonly body: readonly Statement[];
  readonly params: readonly { readonly name: string }[];
}

export interface FormGate {
  /** Only the system principal passes, so the page would be useful to nobody. */
  readonly systemOnly: boolean;
  /** The page's own `requires`. */
  readonly requires?: Expression;
}

const CURRENT_USER = "currentUser";

/** What the page that sends `member` asks of its caller.  `owner` is the
 *  declaration the gate is written in. */
export function formGate(member: GatedMember | undefined, owner: unknown): FormGate {
  const gates = [
    ...(member?.gates ?? []),
    ...(member?.body ?? []).flatMap((s) => (s.$type === "RequiresStmt" ? [s.expr] : [])),
  ].map((g) => cloneGateInliningPolicies(g, owner));
  if (gates.some((g) => personTruth(g) === false)) return { systemOnly: true };
  // `requires true` opens the route to everyone; whether its form shows without
  // sign-in is for the page's author to say.
  const asked = gates.filter((g) => personTruth(g) !== true);
  const names = new Set((member?.params ?? []).map((p) => p.name));
  if (asked.length === 0 || !asked.every((g) => sessionDecides(g, names)))
    return { systemOnly: false };
  const [first, ...rest] =
    asked.length === 1
      ? asked
      : asked.map((inner) =>
          cloneExpr({ $type: "ParenExpr", exposed: false, inner } as unknown as Expression),
        );
  return {
    systemOnly: false,
    requires: rest.reduce((all, g) => binaryExpr(all, "and", g), first!),
  };
}

/** `currentUser.<member>`, and the member it names. */
function claimOf(e: Expression): string | undefined {
  if (e.$type !== "PostfixChain" || e.head.$type !== "NameRef" || e.head.name !== CURRENT_USER)
    return undefined;
  const [only, ...more] = e.suffixes;
  return only?.$type === "MemberSuffix" && !only.call && more.length === 0
    ? only.member
    : undefined;
}

/** What `e` is for every person, where `currentUser.isSystem` (false for one) and
 *  constants decide it. */
function personTruth(e: Expression): boolean | undefined {
  if (claimOf(e) === PRINCIPAL_IS_SYSTEM) return false;
  switch (e.$type) {
    case "BoolLit":
      return e.value === "true";
    case "ParenExpr":
      return personTruth(e.inner);
    case "UnaryExpr": {
      const of = e.op === "not" ? personTruth(e.operand) : undefined;
      return of === undefined ? undefined : !of;
    }
    case "BinaryChain": {
      const op = e.ops[0];
      if ((op !== "or" && op !== "and") || e.ops.some((o) => o !== op)) return undefined;
      const sides = [e.head, ...e.rest].map(personTruth);
      const decides = op === "or";
      if (sides.includes(decides)) return decides;
      return sides.every((s) => s === !decides) ? !decides : undefined;
    }
    default:
      return undefined;
  }
}

/** `e` reads the session and constants alone: claims, `permissions.<name>`, and a
 *  name compared with a claim (a role, a value of its enum). */
function sessionDecides(e: Expression, params: ReadonlySet<string>): boolean {
  const all = (...xs: readonly Expression[]) => xs.every((x) => sessionDecides(x, params));
  switch (e.$type) {
    case "BoolLit":
    case "StringLit":
    case "IntLit":
    case "NullLit":
      return true;
    case "ParenExpr":
      return !e.exposed && all(e.inner);
    case "UnaryExpr":
      return e.op === "not" && all(e.operand);
    case "BinaryChain": {
      const sides = [e.head, ...e.rest];
      if (e.ops.every((o) => o === "or" || o === "and")) return all(...sides);
      if (sides.length !== 2 || !/^(==|!=|<|<=|>|>=)$/.test(e.ops[0]!)) return false;
      return sides.every((side, i) =>
        side.$type === "NameRef"
          ? !params.has(side.name) && claimOf(sides[1 - i]!) !== undefined
          : all(side),
      );
    }
    case "PostfixChain": {
      if (e.bypassAll || e.bypass.length > 0) return false;
      const { head, suffixes } = e;
      if (head.$type !== "NameRef") return false;
      const last = suffixes.at(-1);
      const reads = (s: (typeof suffixes)[number] | undefined): boolean =>
        s?.$type === "MemberSuffix" && !s.call && !s.sorted;
      if (head.name === "permissions") return suffixes.length === 1 && reads(last);
      if (head.name !== CURRENT_USER || suffixes.length === 0) return false;
      if (!suffixes.slice(0, -1).every(reads)) return false;
      if (reads(last)) return true;
      return (
        last?.$type === "MemberSuffix" &&
        last.call &&
        last.member === "contains" &&
        suffixes.length > 1 &&
        last.args.every((a) => !a.name && all(a.value))
      );
    }
    default:
      return false;
  }
}
