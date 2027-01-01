// `loom.ui-target-unknown` — a page primitive names a declaration that does not
// exist: `CreateForm { of: Ordr }`, `WorkflowForm { runs: shipp }`,
// `IdLink { of: Ordr, … }`.
//
// The frontends find the declaration by its name and draw nothing when there is
// none, so the form or the link is missing from the page and nothing says so.
// `DestroyForm { of: … }` has its own code, which also asks for a `destroy`.

import type { ValidationAcceptor } from "langium";
import { AstUtils } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import { nearestName } from "../../util/edit-distance.js";
import { projectDeclarations } from "../composed-roots.js";
import {
  type Expression,
  isAggregate,
  isBuilderCall,
  isComponent,
  isMemberSuffix,
  isNameRef,
  isPostfixChain,
  isUi,
  isWorkflow,
  type Model,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

/** The slot of each primitive that names a declaration, and what it names. */
const TARGETS: Readonly<Record<string, { slot: string; kind: "aggregate" | "workflow" }>> = {
  CreateForm: { slot: "of", kind: "aggregate" },
  IdLink: { slot: "of", kind: "aggregate" },
  OperationForm: { slot: "of", kind: "aggregate" },
  WorkflowForm: { slot: "runs", kind: "workflow" },
};

/** The last name of `Name` or `Context.Name`; undefined for anything else. */
function namedBy(e: Expression): string | undefined {
  if (isNameRef(e)) return e.name;
  if (!isPostfixChain(e) || !isNameRef(e.head)) return undefined;
  const members = e.suffixes.map((s) => (isMemberSuffix(s) && !s.call ? s.member : undefined));
  return members.includes(undefined) ? undefined : members.at(-1);
}

/** `Order` of `Order.ship`; empty for a value that is no name chain. */
function headOf(e: Expression): string {
  return isPostfixChain(e) && isNameRef(e.head) ? e.head.name : "";
}

export function checkPrimitiveTargets(model: Model, accept: ValidationAcceptor): void {
  let known: Record<"aggregate" | "workflow", string[]> | undefined;
  for (const node of modelContents(model)) {
    if (!isBuilderCall(node)) continue;
    const target = TARGETS[node.type];
    if (!target) continue;
    const entry = node.entries.find((e) => e.name === target.slot);
    const name = entry && namedBy(entry.value);
    if (!name || !AstUtils.getContainerOfType(node, (n) => isUi(n) || isComponent(n))) continue;
    if (!known) {
      const nodes = projectDeclarations(model);
      known = {
        aggregate: nodes.filter(isAggregate).map((a) => a.name),
        workflow: nodes.filter(isWorkflow).map((w) => w.name),
      };
    }
    if (known[target.kind].includes(name)) continue;
    // `of: Order.ship` names an operation where an aggregate goes: the shape
    // rule (`loom.page-primitive-arg-invalid`) says how to write it.
    if (node.type === "OperationForm" && known.aggregate.includes(headOf(entry.value))) continue;
    accept(
      "error",
      diagMessage("loom.ui-target-unknown", {
        primitive: node.type,
        slot: target.slot,
        kind: target.kind,
        name,
        suggestion: nearestName(name, known[target.kind]),
      }),
      { node: entry, property: "value", code: "loom.ui-target-unknown" },
    );
  }
}
