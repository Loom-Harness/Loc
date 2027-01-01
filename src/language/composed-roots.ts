// The other documents of a root's import closure, keyed by the root.
//
// A deployment member (a `user { }` block, a `resource` binding, …) may be
// written in any file of the project's import graph, so a reader of one asks
// the root's workspace for the rest.  Kept in a module of its own so both the
// typing session and the AST-level binding reader depend on it without
// depending on each other.

import {
  type AstNode,
  AstUtils,
  isAstNode,
  type LangiumDocument,
  type Stream,
  stream,
} from "langium";
import {
  type BoundedContext,
  isBoundedContext,
  isSubdomain,
  isSystem,
  type Model,
} from "./generated/ast.js";
import { oncePerRun } from "./read-run.js";

/** How to find the other documents of a root's import closure, keyed by the
 *  root itself (`registerTypingRoot`, called by `createDddServices` as each
 *  document is parsed).  Keyed weakly by the root, so a dropped document or
 *  services instance (one per unit test, one per toolkit `validate()` call) is
 *  collectable.  A list of `WeakRef`s to each workspace would not be: every
 *  `deref()` pins its target until the microtask queue drains, and a run of
 *  awaited `validate()` calls never drains it — each call kept every earlier
 *  call's services alive, ~6 MB apiece. */
const composedRootsOf = new WeakMap<Model, (root: Model) => Model[] | undefined>();

/** Bind a freshly parsed root to its workspace: `composed(root)` returns the
 *  other roots of `root`'s import closure, or `undefined` when `root` is no
 *  longer one of the workspace's documents. */
export function registerTypingRoot(
  root: Model,
  composed: (root: Model) => Model[] | undefined,
): void {
  composedRootsOf.set(root, composed);
}

/** The other roots of `root`'s import closure (empty when `root` is not bound
 *  to a workspace). */
export const composedFor = oncePerRun(
  (root: Model): readonly Model[] => composedRootsOf.get(root)?.(root) ?? [],
);

/** Let `to`, another parse of the document `from` was parsed from, find its project the
 *  same way. */
export function rebindRoot(from: Model, to: Model): void {
  const composed = composedRootsOf.get(from);
  if (composed) composedRootsOf.set(to, composed);
}

/** The root each document had when it last parsed without an error, for a document
 *  that has one now. */
const lastGood = new WeakMap<LangiumDocument, Model>();
let lastGoodIsRead = false;

export function lastGoodRoot(doc: LangiumDocument): Model | undefined {
  return lastGood.get(doc);
}

export function keepLastGood(doc: LangiumDocument, root: Model | undefined): void {
  if (root) lastGood.set(doc, root);
  else lastGood.delete(doc);
}

/** Runs `body` with every file that has a syntax error read as it was before it: a
 *  half-typed declaration has lost what a macro would write from. */
export function readingLastGood<T>(body: () => T): T {
  const outer = lastGoodIsRead;
  lastGoodIsRead = true;
  try {
    return body();
  } finally {
    lastGoodIsRead = outer;
  }
}

/** The root another document reads `doc` through. */
export function rootToRead(doc: LangiumDocument): Model | undefined {
  const good = lastGoodIsRead ? lastGood.get(doc) : undefined;
  return good ?? (doc.parseResult?.value as Model | undefined);
}

/** Every node of the project `node` belongs to: its own document first, then
 *  the other documents of the import closure — never an unrelated file of the
 *  workspace.  A declaration may sit in any of them, inside the `system` or in
 *  a root-level `subdomain` / `context` that folds into it. */
export function projectNodes(node: AstNode): Stream<AstNode> {
  const root = AstUtils.findRootNode(node) as Model;
  return stream([root, ...composedFor(root)]).flatMap((r) => AstUtils.streamAllContents(r));
}

/** The declarations of the project `node` belongs to, its own document's first and each
 *  document's in document order: what stands in the members of a system, a subdomain, a
 *  context, a ui or an area, and in the members of a declaration there.  Nothing below a
 *  body, a type or an expression is looked at, so this costs a small part of
 *  `projectNodes`, and is what a lookup of a declaration by kind or by name asks. */
export function projectDeclarations(node: AstNode): readonly AstNode[] {
  return declarationsOfProject(AstUtils.findRootNode(node) as Model);
}

const declarationsOfProject = oncePerRun((root: Model): readonly AstNode[] =>
  [root, ...composedFor(root)].flatMap(declarationsIn),
);

/** The declarations of one document (`projectDeclarations`). */
export function declarationsIn(root: Model): AstNode[] {
  const out: AstNode[] = [];
  const visit = (owner: AstNode): void => {
    const { members, contexts } = owner as { members?: unknown; contexts?: unknown };
    for (const list of [members, contexts]) {
      if (!Array.isArray(list)) continue;
      for (const member of list) {
        if (!isAstNode(member)) continue;
        out.push(member);
        visit(member);
      }
    }
  };
  visit(root);
  return out;
}

/** The contexts among `decls`, and in the systems and subdomains there, in document
 *  order.  A context stands nowhere else, so nothing below one is looked at: this is
 *  asked per call expression and per page. */
export function contextsAmong(decls: readonly AstNode[]): BoundedContext[] {
  return decls.flatMap((d) =>
    isBoundedContext(d)
      ? [d]
      : isSystem(d)
        ? contextsAmong(d.members)
        : isSubdomain(d)
          ? [...d.contexts]
          : [],
  );
}

/** The contexts of the project `node` belongs to, its own document's first. */
export function projectContexts(node: AstNode): BoundedContext[] {
  const root = AstUtils.findRootNode(node) as Model;
  return [root, ...composedFor(root)].flatMap((r) => contextsAmong(r.members));
}

/** The members of the project's single system, as seen from `node`: what every
 *  `system { }` block of its import closure holds, and every root-level
 *  declaration, which folds into that system.  Its own document's come first. */
export function projectSystemMembers(node: AstNode): AstNode[] {
  const root = AstUtils.findRootNode(node) as Model;
  return [root, ...composedFor(root)].flatMap((r) =>
    r.members.flatMap((m): AstNode[] => (isSystem(m) ? [...m.members] : [m])),
  );
}
