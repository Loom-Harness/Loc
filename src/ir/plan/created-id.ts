// Which record a create's answer names.  Its own file, apart from `form-write.ts`: the
// contract-built frontends read it, and they reach no build pass through any module.

import { variantTag } from "../stdlib/unions.js";
import type { PageApiSent, TypeIR } from "../types/loom-ir.js";
import { isErrorVariant } from "./form-result.js";

/** How a create's answer names the record it created. */
export interface CreatedId {
  /** The variant that carries the id, when the write answers `T or E`. */
  readonly tag?: string;
}

/** The id of the new `aggregate` in what its create answers: `X id`, alone or as
 *  the one success of `X id or E`; undefined when the answer names no record. */
export function createdIdOf(
  sent: Pick<PageApiSent, "answer" | "idObject">,
  aggregate: string,
): CreatedId | undefined {
  const names = (t: TypeIR | undefined): boolean => t?.kind === "id" && t.targetName === aggregate;
  if (sent.answer?.kind !== "union") return sent.idObject && names(sent.answer) ? {} : undefined;
  const successes = sent.answer.variants.filter((v) => !isErrorVariant(v));
  const [id] = successes;
  return id && successes.length === 1 && names(id) ? { tag: variantTag(id) } : undefined;
}
