// `loom.sensitive-subject-missing`: every `sensitive(…)` says whose data the
// field is, `of <reference>` or `of this`.  A row that names a patient and a
// doctor could be about either, and a wrong guess would put the wrong person in
// the audit trail, so nothing is derived, audited model or not.

import { AstUtils, type ValidationAcceptor } from "langium";
import { diagMessage } from "../../diagnostics/messages.js";
import {
  isIdType,
  isProperty,
  isSensitivityClause,
  type Model,
  type Property,
} from "../generated/ast.js";
import { modelContents } from "./model-contents.js";

export function checkSensitivitySubjects(model: Model, accept: ValidationAcceptor): void {
  for (const node of modelContents(model)) {
    if (!isSensitivityClause(node) || node.subject) continue;
    const field = AstUtils.getContainerOfType(node, isProperty);
    if (!field) continue;
    accept(
      "error",
      diagMessage("loom.sensitive-subject-missing", {
        field: field.name,
        choices: choices(references(field)),
      }),
      { node, code: "loom.sensitive-subject-missing" },
    );
  }
}

/** The `X id` fields of the declaration `field` stands in, which its clause can
 *  name: the field itself, where it is one. */
function references(field: Property): string[] {
  const holder = field.$container as unknown as Record<string, unknown>;
  return Object.values(holder)
    .flat()
    .filter((m): m is Property => isProperty(m as Property))
    .filter((m) => isIdType(m.type?.base))
    .map((m) => m.name);
}

/** What to write.  A reference comes first: on a row that names somebody, `of
 *  this` is the answer that is easy to give and names the wrong person. */
function choices(refs: readonly string[]): string {
  if (refs.length === 0) return "`of this`, for the row itself,";
  const named = refs.map((r) => `\`of ${r}\``).join(" or ");
  return `${named} where the value is about the row that reference names, or \`of this\` where it is about this row itself,`;
}
