// Which declaration a ui means by a bare name.
//
// A ui body names an aggregate or workflow without a context (`of: Note`), and
// two contexts of a system may declare the same name.  The ui means the one its
// host can reach: a frontend is generated from the contexts of its `targets:`
// backend (a self-hosted ui from its own).  A by-name index built over
// `uiContextsByPrecedence` therefore answers with that declaration, since the
// last entry wins.

import type {
  BoundedContextIR,
  DeclaredSystemIR,
  EnrichedBoundedContextIR,
  EnrichedDeclaredSystemIR,
} from "../types/loom-ir.js";

/** The names of the contexts the deployables hosting `uiName` read. */
function contextsReadByUi(sys: DeclaredSystemIR, uiName: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const d of sys.deployables) {
    if (d.uiName !== uiName && !d.hostedUiNames?.includes(uiName)) continue;
    const backend = sys.deployables.find((t) => t.name === d.targetName) ?? d;
    for (const c of backend.contextNames) out.add(c);
  }
  return out;
}

/** Every context of `sys`, then those `uiName` reads again.  Repeating them
 *  lets a `Map` take their declarations without moving any key. */
export function uiContextsByPrecedence(
  sys: EnrichedDeclaredSystemIR,
  uiName: string,
): EnrichedBoundedContextIR[];
export function uiContextsByPrecedence(sys: DeclaredSystemIR, uiName: string): BoundedContextIR[];
export function uiContextsByPrecedence(sys: DeclaredSystemIR, uiName: string): BoundedContextIR[] {
  const read = contextsReadByUi(sys, uiName);
  const all = sys.subdomains.flatMap((sd) => sd.contexts);
  return [...all, ...all.filter((c) => read.has(c.name))];
}
