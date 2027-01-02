// The match arms whose name links to no declaration and is no mistake.  The link
// phase leaves an error on each, so whoever reads a document's link errors (the
// reporter, the unknown-name rule) asks here which of them are real.

import type { LinkingError } from "langium";
import { matchedEnum } from "./enum-match.js";
import { isVariantArm, isVariantStmtArm } from "./generated/ast.js";

/** An unresolved name written as a match arm that names no declaration: `Ok`,
 *  or a value of the enum the match is over.  A name that enum does not have is
 *  reported by `checkEnumMatches`. */
export function isNamedCase(error: LinkingError): boolean {
  const { container, reference } = error.info;
  const atom = container.$container;
  const arm = atom?.$container;
  if (!arm || !(isVariantArm(arm) || isVariantStmtArm(arm)) || arm.varType !== atom) return false;
  return reference.$refText === "Ok" || matchedEnum(arm.$container) !== undefined;
}
