// Whether a context's declaration is in its published part: what another
// context may use from it.
//
// The published part holds every aggregate's id and the events, enums, value
// objects and records the author marked `published`; everything else a
// context declares is internal to it.  The layout a backend generates (which
// code another context's folder may import), the import census over
// generated code and any check of what crosses a context boundary read this
// one answer, so a target that decided it again could disagree with the model
// the author wrote.  An aggregate's id needs no question: it is always
// published.
//
// Outside `src/ir/` the `declaredPublished` flag is not on the types, and
// `test/system/published-part-census.test.ts` keeps the rest of `src/ir/` from
// reading it.

import type { EnumIR, EventIR, PayloadIR, ValueObjectIR } from "../types/loom-ir.js";
import { loweredPublishable } from "../types/lowered.js";

/** A declaration `published` can open: an event, or a type an event carries. */
export type PublishableDeclIR = EventIR | EnumIR | ValueObjectIR | PayloadIR;

/** Whether a context's own `decl` is in that context's published part.  A
 *  root-level declaration is the shared kernel, visible everywhere; callers
 *  place it in the kernel before asking. */
export function isPublishedDecl(decl: PublishableDeclIR): boolean {
  return loweredPublishable(decl).declaredPublished === true;
}
