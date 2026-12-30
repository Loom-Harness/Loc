// The null test that ended before a value is read, for the messages of the checks that
// refuse the read.

import type { AstNode } from "langium";
import {
  type EndedNullTest,
  endedNullTest as ended,
  partOfTy,
  simplePathKey,
} from "./typing/elaborate.js";
import { typingFor } from "./typing/shared.js";

export type { EndedNullTest };

/** The null test that ended before `node` reads `key`, a path of its own when absent. */
export function endedNullTest(
  node: AstNode | undefined,
  key = simplePathKey(node),
): EndedNullTest | undefined {
  if (!node || key === undefined) return undefined;
  return ended(node, key, (name) => partOfTy(typingFor(node).bindingAt(node, name)?.ty));
}
