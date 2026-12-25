// Read-path gate checks: the `policy { read X requires … }` rule and the
// query-time projection gate, the read-side twins of the operation gate.
//
// A repository declares no reads of its own (D-FINDDECL-REMOVED): a leftover
// `find` in a repository body is a parse error (`parse-errors.ts`).

import type { ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  type Expression,
  isPolicyReadRule,
  isProjection,
  type Model,
  type PolicyReadRule,
  type Projection,
} from "../generated/ast.js";
import { envForNode, typeToString } from "../type-system.js";
import { notBool } from "./branch-values.js";
import { modelContents } from "./model-contents.js";

/** A read-path `requires <expr>` authorization gate must type to bool, exactly
 *  like the operation / workflow `requires` clause (`statements.ts` /
 *  `structural.ts`).  Without this a non-bool gate (`requires 42`) lowered to
 *  an always-truthy no-op that silently never fired.  Now that `currentUser`
 *  types precisely (`type-system.ts`), a bare
 *  `requires currentUser.permissions.contains(permissions.x)` gate passes. */
function checkGateIsBool(
  gate: Expression | undefined,
  node: PolicyReadRule | Projection,
  accept: ValidationAcceptor,
): void {
  if (!gate) return;
  const bad = notBool(gate, envForNode(gate));
  if (bad) {
    accept(
      "error",
      diagMessage("loom.requires-not-bool", { actual: typeToString(bad.type), branch: bad.branch }),
      {
        node,
        property: "gate",
        code: "loom.requires-not-bool",
      },
    );
  }
}

/** The words a `policy { }` rule may start with. */
const POLICY_RULE_HEADS: ReadonlySet<string> = new Set(["allow", "deny", "read", "write"]);

export function checkReadGates(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    // Read-path `requires` gate bool check — the policy read gate
    // (`policy { read X requires … }`) and the query-time projection gate,
    // the read-side twins of the operation gate.
    if (isPolicyReadRule(node) && !POLICY_RULE_HEADS.has(node.effect)) {
      // `read` heads the gate rule as an identifier, not a keyword, so any
      // other word parses there too — refuse it by name.
      accept("error", diagMessage("loom.policy-unknown-rule", { word: node.effect }), {
        node,
        property: "effect",
        code: "loom.policy-unknown-rule",
      });
      continue;
    }
    // A row rule's verb is an identifier too (`allow read on X as x where …`).
    // `allow share on X [when …]` is the share gate: no row, no level.
    const isShareGate = isPolicyReadRule(node) && node.verb === "share" && !node.binding;
    if (
      isPolicyReadRule(node) &&
      node.verb &&
      !isShareGate &&
      node.verb !== "read" &&
      node.verb !== "write" &&
      // refused as a dropped word (`removed-forms.ts`)
      node.verb !== "crossTenant"
    ) {
      accept("error", diagMessage("loom.policy-unknown-rule#verb", { word: node.verb }), {
        node,
        property: "verb",
        code: "loom.policy-unknown-rule",
      });
      continue;
    }
    if (isProjection(node) || isPolicyReadRule(node)) checkGateIsBool(node.gate, node, accept);
  }
}
