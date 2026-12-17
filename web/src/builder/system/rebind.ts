import { AstUtils, type AstNode } from "langium";
import { headerCalls } from "../../../../src/language/decl-header.js";
import type { Api, Model, Repository } from "../../../../src/language/generated/ast.js";
import { applyEdits } from "../edit-engine";
import { parseDdd } from "../parse";

// ---------------------------------------------------------------------------
// Rebind a construct's single outgoing reference from the inspector:
//   repository … for <Aggregate>               (repository → aggregate)
//   api … has scaffoldApi(of: <Subdomain>)    (api → subdomain)
//
// The target is a name token: a reference's `$refNode`, or the `of:` argument
// of the api's `scaffoldApi` call — both CST spans the parser sets, no linking
// needed — so a rebind is a single targeted text edit over that span, and the
// graph edge re-derives from the new name on the next parse.  Other reference kinds (deployable bindings/serves/ui) are
// multi-valued and out of scope here.
// ---------------------------------------------------------------------------

export type RebindKind = "repository" | "api";

const REBINDABLE: RebindKind[] = ["repository", "api"];
/** Widened to `string` so both graph vocabularies can ask — the flat graph's
 *  `NodeKind` and the drill-down's `ViewKind` both spell these two the same. */
export const isRebindKind = (kind: string): kind is RebindKind =>
  (REBINDABLE as string[]).includes(kind);

const KIND_TO_TYPE: Record<RebindKind, string> = {
  repository: "Repository",
  api: "Api",
};

/** What the reference points at — drives both the option list and the label. */
export function targetKindOf(kind: RebindKind): "aggregate" | "subdomain" {
  return kind === "api" ? "subdomain" : "aggregate";
}

/** The name the construct points at, and the span of its token. */
function refOf(
  node: AstNode,
  kind: RebindKind,
): { text: string; span?: { offset: number; end: number } } | undefined {
  switch (kind) {
    case "repository": {
      const ref = (node as Repository).aggregate;
      return ref && { text: ref.$refText, span: ref.$refNode };
    }
    case "api": {
      const call = headerCalls((node as Api).header).find((c) => c.name === "scaffoldApi");
      const value = call?.args?.find((a) => a.name === "of")?.value;
      return value?.$type === "MacroArgRef" ? { text: value.ref, span: value.$cstNode } : undefined;
    }
  }
}

function findConstruct(ast: Model, kind: RebindKind, name: string): AstNode | null {
  const wantType = KIND_TO_TYPE[kind];
  for (const n of AstUtils.streamAst(ast)) {
    if (n.$type === wantType && (n as { name?: unknown }).name === name) return n;
  }
  return null;
}

/** Current reference target's name (for the Select's value), or null. */
export function currentTarget(node: AstNode, kind: RebindKind): string | null {
  return refOf(node, kind)?.text ?? null;
}

/** Candidate target names for the rebind Select. */
export function rebindTargets(ast: Model, kind: RebindKind): string[] {
  const wantType = targetKindOf(kind) === "subdomain" ? "Subdomain" : "Aggregate";
  const out = new Set<string>();
  for (const n of AstUtils.streamAst(ast)) {
    const name = (n as { name?: unknown }).name;
    if (n.$type === wantType && typeof name === "string") out.add(name);
  }
  return [...out].sort();
}

export function rebindReference(
  source: string,
  kind: RebindKind,
  name: string,
  newTarget: string,
): string | null {
  const fresh = parseDdd(source);
  if (fresh.parserErrors.length > 0) return null;
  const node = findConstruct(fresh.ast, kind, name);
  if (!node) return null;
  const span = refOf(node, kind)?.span;
  if (!span) return null;
  return applyEdits(source, [{ offset: span.offset, end: span.end, newText: newTarget }]);
}
