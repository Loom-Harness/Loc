// The other documents of a root's import closure, keyed by the root.
//
// A deployment member (a `user { }` block, a `resource` binding, …) may be
// written in any file of the project's import graph, so a reader of one asks
// the root's workspace for the rest.  Kept in a module of its own so both the
// typing session and the AST-level binding reader depend on it without
// depending on each other.

import type { Model } from "./generated/ast.js";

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
export function composedFor(root: Model): Model[] {
  return composedRootsOf.get(root)?.(root) ?? [];
}
