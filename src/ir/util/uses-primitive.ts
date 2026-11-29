// Primitive presence in a page/component body — the scan a capability-table
// detector needs for a primitive with no argument-dependent shape.

import type { ExprIR } from "../types/loom-ir.js";
import { walkExprDeep } from "./walk.js";

/** True when a page/component body contains a call to primitive `name`
 *  anywhere. */
export function bodyUsesPrimitive(body: ExprIR | undefined, name: string): boolean {
  let found = false;
  walkExprDeep(body, (e) => {
    if (e.kind === "call" && e.name === name) found = true;
  });
  return found;
}
