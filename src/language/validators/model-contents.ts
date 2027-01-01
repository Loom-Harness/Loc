// One flattened walk per document, shared by every check in a validation run.
//
// `DddValidator.check` runs ~70 model-level checks in sequence, and ~80 of
// their loops walk the whole document AST (`streamAllContents(model)`).  A full
// walk costs 1–2 ms on a 1,000-line model, so re-walking the same tree was the
// bulk of AST validation.  Inside one run the AST is immutable — macro
// expansion has already happened and checks only read — so the node list is
// computed once per document root and replayed as a `Stream`: the same nodes in
// the same document order, so every check sees exactly what a fresh walk would
// and emits the same diagnostics in the same order.
//
// The cache is the run's memory (`read-run.ts`).  A call outside a run (a unit test
// invoking a check directly, any other tool) gets a fresh walk, and so does a non-root
// node, so a list never describes a subtree it was not built for.

import { type AstNode, AstUtils, type Stream, stream } from "langium";
import { asReadRun, oncePerRun } from "../read-run.js";

const contents = oncePerRun(
  (root: AstNode): Stream<AstNode> => stream(AstUtils.streamAllContents(root).toArray()),
);

/** Every node below `root` in document order — `AstUtils.streamAllContents`,
 *  served from the current validation run's cache when `root` is a document
 *  root. */
export function modelContents(root: AstNode): Stream<AstNode> {
  return root.$container === undefined ? contents(root) : AstUtils.streamAllContents(root);
}

/** Run `fn` with the per-run contents cache enabled (`read-run.ts`). */
export const withModelContentsCache = asReadRun;
