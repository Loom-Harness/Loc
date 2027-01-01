// The single typing pass (M-T5.47) — public surface.
//
// `typingSession(models)` elaborates a whole compilation unit once and
// answers `typeAt(node)` for every expression in it. Overview:
// docs/technical.md § "The single typing pass".

import type { AstNode } from "langium";
import type { Aggregate, Api, BinaryChain, Expression, Model, TypeRef } from "../generated/ast.js";
import { DeclIndex } from "./decl-index.js";
import { Elaborator, type Fold, type Scope } from "./elaborate.js";
import type { Ty } from "./ty.js";

export { DeclIndex } from "./decl-index.js";
export type { Fold } from "./elaborate.js";
export type { RecordShape, Ty, UnknownCause } from "./ty.js";
export { toTypeIR, tyKey } from "./ty.js";

export interface TypingSession {
  readonly index: DeclIndex;
  /** The synthesized type of an expression (or, for a postfix suffix, the
   *  receiver type after it); undefined for a node the pass never reached. */
  typeAt(node: AstNode): Ty | undefined;
  /** The node's OWN type, before any context coerced it (`typeAt` is the
   *  elaborated one: a promoted literal, a retargeted enum value). */
  synthAt(node: AstNode): Ty | undefined;
  /** A type reference, resolved (unlinked macro-built refs by name). */
  resolveType(t: TypeRef): Ty;
  /** A binary chain's elaborated fold steps. */
  foldsAt(chain: BinaryChain): readonly Fold[] | undefined;
  /** The scope in force at a statement / expression root. */
  scopeAt(node: AstNode): Scope | undefined;
  /** The binding `name` denotes at `node` (the nearest scoped ancestor's
   *  scope): a lexical binding, else a member of the enclosing record. */
  bindingAt(node: AstNode, name: string): { ty: Ty; origin: AstNode } | undefined;
  /** The type of `e` as if it stood at `node`: for an expression the tree no longer
   *  holds (what a page macro read). */
  synthIn(e: Expression, node: AstNode): Ty | undefined;
  /** An assignment / call target's receiver chain: `this`'s type, then the
   *  type after each data segment. */
  lvalueStepsAt(lv: AstNode): readonly Ty[] | undefined;
  /** What a call target (`a.withdraw(amt)` as a statement) returns. */
  lvalueCallResultAt(lv: AstNode): Ty | undefined;
  /** Does an api's operation act on one row, named by its first argument? */
  apiRowOperation(api: Api, opId: string): boolean;
  /** `synthAt` for a node inside a CONTEXT-level `filter` / `stamp`, typed
   *  against the aggregate `host` it lands on; undefined elsewhere. */
  synthAtFor(node: AstNode, host: Aggregate): Ty | undefined;
}

export function typingSession(
  models: readonly Model[],
  composed: readonly Model[] = [],
): TypingSession {
  const index = new DeclIndex(models, composed);
  const elab = new Elaborator(index);
  elab.run();
  return {
    index,
    typeAt: (node) => elab.elaborated.get(node) ?? elab.types.get(node),
    synthAt: (node) => elab.types.get(node),
    foldsAt: (chain) => elab.folds.get(chain),
    resolveType: (t) => elab.resolveType(t, undefined),
    scopeAt: (node) => elab.scopes.get(node),
    lvalueStepsAt: (lv) => elab.lvalueChains.get(lv),
    lvalueCallResultAt: (lv) => elab.lvalueCallResults.get(lv),
    apiRowOperation: (api, opId) => elab.apiRowOperation(api, opId),
    synthAtFor: (node, host) => {
      for (let n: AstNode | undefined = node; n; n = n.$container) {
        const hosts = elab.perHost.get(n);
        if (hosts) return hosts.get(host)?.types.get(node);
      }
      return undefined;
    },
    synthIn: (e, node) => {
      for (let n: AstNode | undefined = node; n; n = n.$container) {
        const scope = elab.scopes.get(n);
        if (scope) return elab.synth(e, scope);
      }
      return undefined;
    },
    bindingAt: (node, name) => {
      for (let n: AstNode | undefined = node; n; n = n.$container) {
        const scope = elab.scopes.get(n);
        if (scope) return elab.envBinding(name, scope);
      }
      return undefined;
    },
  };
}
