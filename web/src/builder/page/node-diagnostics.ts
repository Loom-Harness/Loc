import type { BuilderNode } from "./model.js";

// Which canvas node each LSP diagnostic belongs to.  Diagnostics arrive on
// their own schedule, often after the user has started editing, so they never
// enter craft's state: the canvas components look their message up here, by the
// source range every seeded node carries (`__range`).  Putting them in the
// canvas seed instead would mean remounting the editor whenever they change,
// and a remount drops the unapplied edits and the selection.

interface Pos {
  line: number;
  character: number;
}
export interface NodeDiagnostic {
  range: { start: Pos; end: Pos };
  message: string;
}

export type NodeDiagnostics = ReadonlyMap<string, string>;

/** The lookup key of a node, or `undefined` for one the user added on the
 *  canvas (it has no source yet, so nothing can be reported on it). */
export function nodeDiagnosticKey(name: string, range: unknown): string | undefined {
  return typeof range === "string" ? `${name}@${range}` : undefined;
}

const atOrAfter = (al: number, ac: number, bl: number, bc: number): boolean => al > bl || (al === bl && ac >= bc);

// The innermost node whose range holds the diagnostic.  A node with no range
// (a match arm) is looked through.
function ownerOf(node: BuilderNode, d: NodeDiagnostic): BuilderNode | null {
  const raw = node.props.__range;
  const ranged = typeof raw === "string";
  if (ranged) {
    const [sl, sc, el, ec] = raw.split(",").map(Number);
    const { start, end } = d.range;
    if (!(atOrAfter(start.line, start.character, sl, sc) && atOrAfter(el, ec, end.line, end.character))) return null;
  }
  for (const c of node.children) {
    const owner = ownerOf(c, d);
    if (owner) return owner;
  }
  return ranged ? node : null;
}

/** Diagnostic text per node; several on one node are joined. */
export function nodeDiagnostics(tree: BuilderNode, diagnostics: readonly NodeDiagnostic[]): NodeDiagnostics {
  const out = new Map<string, string>();
  for (const d of diagnostics) {
    const owner = ownerOf(tree, d);
    const key = owner ? nodeDiagnosticKey(owner.name, owner.props.__range) : undefined;
    if (key === undefined) continue;
    const seen = out.get(key);
    out.set(key, seen === undefined ? d.message : `${seen}; ${d.message}`);
  }
  return out;
}
