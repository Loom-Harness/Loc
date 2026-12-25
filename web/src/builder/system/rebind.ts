import { AstUtils, type AstNode } from "langium";
import { headerCalls } from "../../../../src/language/decl-header.js";
import type { Api, Model } from "../../../../src/language/generated/ast.js";
import { applyEdits } from "../edit-engine";
import { parseDdd } from "../parse";

// ---------------------------------------------------------------------------
// Rebind a construct's single outgoing reference from the inspector:
//   api … has routes(of: <Subdomain>)    (api → subdomain)
//
// The target is a name token: the `of:` argument of the api's `routes` call, a
// CST span the parser sets, no linking needed — so a rebind is a single
// targeted text edit over that span, and the graph edge re-derives from the new
// name on the next parse.  Other reference kinds (deployable
// bindings/serves/ui) are multi-valued and out of scope here.
// ---------------------------------------------------------------------------

export type RebindKind = "api";

/** Widened to `string` so both graph vocabularies can ask — the flat graph's
 *  `NodeKind` and the drill-down's `ViewKind` both spell it the same. */
export const isRebindKind = (kind: string): kind is RebindKind => kind === "api";

/** The name the construct points at, and the span of its token. */
function refOf(
  node: Api,
): { text: string; span?: { offset: number; end: number } } | undefined {
  const call = headerCalls(node.header).find((c) => c.name === "routes");
  const value = call?.args?.find((a) => a.name === "of")?.value;
  return value?.$type === "MacroArgRef" ? { text: value.ref, span: value.$cstNode } : undefined;
}

function findApi(ast: Model, name: string): Api | undefined {
  for (const n of AstUtils.streamAst(ast)) {
    if (n.$type === "Api" && (n as Api).name === name) return n as Api;
  }
  return undefined;
}

/** Current reference target's name (for the Select's value), or null. */
export function currentTarget(node: AstNode, _kind: RebindKind): string | null {
  return refOf(node as Api)?.text ?? null;
}

/** Candidate target names for the rebind Select. */
export function rebindTargets(ast: Model): string[] {
  const out = new Set<string>();
  for (const n of AstUtils.streamAst(ast)) {
    const name = (n as { name?: unknown }).name;
    if (n.$type === "Subdomain" && typeof name === "string") out.add(name);
  }
  return [...out].sort();
}

export function rebindReference(
  source: string,
  _kind: RebindKind,
  name: string,
  newTarget: string,
): string | null {
  const fresh = parseDdd(source);
  if (fresh.parserErrors.length > 0) return null;
  const span = refOf(findApi(fresh.ast, name) ?? ({} as Api))?.span;
  if (!span) return null;
  return applyEdits(source, [{ offset: span.offset, end: span.end, newText: newTarget }]);
}
