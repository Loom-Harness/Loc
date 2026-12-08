import { lines } from "../../../util/code-builder.js";
import { snake } from "../../../util/naming.js";

// ---------------------------------------------------------------------------
// Branded ids — NewType-branded str ids, one per aggregate and per part, plus
// a `new_<name>_id()` uuid7 factory each.  The Python analogue of the TS
// branded-string ids.  A context's ids are part of its `contracts.py`; the
// brands of contexts hosted elsewhere live in the kernel (`app/kernel/ids.py`).
// ---------------------------------------------------------------------------

/** The module text declaring the id brands of `names` (aggregates, their parts
 *  and — for the kernel — id targets this deployable does not host), or null
 *  when there is none. */
export function renderPyIds(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  return lines(
    `"""Branded id types — one NewType per aggregate / part.  Auto-generated."""`,
    "",
    "from typing import NewType",
    "from uuid6 import uuid7",
    "",
    names.map((name) => `${name}Id = NewType("${name}Id", str)`),
    "",
    names.flatMap((name) => [
      "",
      `def new_${snake(name)}_id() -> ${name}Id:`,
      `    return ${name}Id(str(uuid7()))`,
      "",
    ]),
  );
}
