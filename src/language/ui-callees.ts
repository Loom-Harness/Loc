// What a page calls by a name of its ui: a store's action, a component.

import { type AstNode, AstUtils } from "langium";
import {
  type ActionDecl,
  type Component,
  isActionDecl,
  isComponent,
  isStore,
  isUi,
  type Model,
  type Store,
} from "./generated/ast.js";
import { modelContents } from "./validators/model-contents.js";

/** Every `store` in the model by name, in document order.  Built once per root
 *  (a re-parse yields a new root, so edits invalidate it) so each call site is a
 *  lookup instead of a whole-model scan. */
const storeIndexByModel = new WeakMap<Model, Map<string, Store[]>>();
function storesByName(model: Model): Map<string, Store[]> {
  let idx = storeIndexByModel.get(model);
  if (!idx) {
    idx = new Map();
    for (const n of modelContents(model)) {
      if (!isStore(n)) continue;
      const list = idx.get(n.name);
      if (list) list.push(n);
      else idx.set(n.name, [n]);
    }
    storeIndexByModel.set(model, idx);
  }
  return idx;
}

/** Resolve a store-action call `<store>.<action>(args)` to its `ActionDecl`, or
 *  `undefined` when `head` names no store / `action` no action on it.  A store is
 *  a `ui` member referenced by bare name; the enclosing `ui` wins, else any store
 *  of that name in the model (matching the lowering's store index). */
export function resolveStoreAction(
  head: string,
  action: string,
  node: AstNode,
  model: Model,
): ActionDecl | undefined {
  const findIn = (store: Store): ActionDecl | undefined =>
    store.decls.find((d): d is ActionDecl => isActionDecl(d) && d.name === action);
  const ui = AstUtils.getContainerOfType(node, isUi);
  if (ui) {
    for (const m of ui.members) {
      if (isStore(m) && m.name === head) {
        const a = findIn(m);
        if (a) return a;
      }
    }
  }
  for (const store of storesByName(model).get(head) ?? []) {
    const a = findIn(store);
    if (a) return a;
  }
  return undefined;
}

/** Resolve a page-body component invocation NAME to its `Component` declaration,
 *  or `undefined` when the name isn't a reachable component.  Mirrors
 *  `checkBuilderCallType`'s component resolution but returns the node (for its
 *  typed params): the enclosing `ui`'s components win, else a top-level component
 *  in the same document.  Cross-document components (workspace index) are skipped
 *  — their params aren't in hand here, so the prop check fails open on them. */
export function resolveComponent(name: string, node: AstNode, model: Model): Component | undefined {
  const ui = AstUtils.getContainerOfType(node, isUi);
  if (ui) {
    for (const m of ui.members) if (isComponent(m) && m.name === name) return m;
  }
  for (const m of model.members) if (isComponent(m) && m.name === name) return m;
  return undefined;
}
