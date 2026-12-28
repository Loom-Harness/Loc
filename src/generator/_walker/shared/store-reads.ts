// The `<Store>.<field>` reads inside one expression — shared by the frontend
// shells that hoist a `derived` binding.
//
// WHY IT IS SHARED.  A derived's initialiser renders a store read as the
// shell's hoisted selector local (`const count = useCart((s) => s.count)` on
// React, `const count = $derived(cart.count)` on Svelte), and `storeLocalFor`
// QUALIFIES that local (`cartCount`) when the bare member name collides with
// one of the page's own bindings.  The shell's store wiring reserves the FULL
// derived-name set when it picks those names, but a derived's own walk context
// only knows the derived seen SO FAR — so for a member whose name matches a
// LATER (or the CURRENT) derived the two sides disagree and the use site names
// a local nothing declared.  Folding the colliding names in needs exactly this
// list, on every shell that hoists derived bindings; React had it privately,
// Svelte re-derived nothing and emitted `const count = $derived(count);` (F50).

import type { ActionIR, ExprIR, StmtIR } from "../../../ir/types/loom-ir.js";
import {
  walkExprDeep,
  walkExprStmtsDeep,
  walkStmtDeep,
  walkStmtExprsDeep,
} from "../../../ir/util/walk.js";
import { upperFirstName } from "../js-target-helpers.js";

/** The `<Store>.<field>` reads inside an expression, in encounter order. */
export function collectStoreReads(expr: ExprIR): Array<{ store: string; member: string }> {
  const out: Array<{ store: string; member: string }> = [];
  walkExprDeep(expr, (e) => {
    if (e.kind === "ref" && e.refKind === "store-field" && e.storeName) {
      out.push({ store: e.storeName, member: e.name });
    }
  });
  return out;
}

/** The subset of `derivedNames` a store read in `expr` collides with and that
 *  the walk has NOT yet seen — the names a derived's own context has to fold
 *  in so `storeLocalFor` picks the same local the shell's store wiring will. */
export function collidingDerivedNames(
  expr: ExprIR,
  derivedNames: ReadonlySet<string>,
  seenDerived: ReadonlySet<string>,
): string[] {
  return collectStoreReads(expr)
    .map((r) => r.member)
    .filter((m) => derivedNames.has(m) && !seenDerived.has(m));
}

/** Names a React page or component file binds beside its own declarations: the
 *  navigator and the session hooks' results, and the module imports a body
 *  calls. */
const SHELL_NAMES = ["api", "currentUser", "navigate", "signIn", "signOut", "t", "toast"];

/** Every name a page or component binds inside its body and its actions: the
 *  parameters of lambdas and actions, `let`s and the variables of `match` arms. */
export function innerNames(exprs: readonly ExprIR[], actions: readonly ActionIR[]): Set<string> {
  const out = new Set<string>();
  const arms = (bound: readonly { readonly binding?: string }[]): void => {
    for (const a of bound) if (a.binding !== undefined) out.add(a.binding);
  };
  const expr = (e: ExprIR): void => {
    if (e.kind === "lambda") out.add(e.param);
    if (e.kind === "match") arms(e.variantArms);
  };
  const stmt = (s: StmtIR): void => {
    if (s.kind === "let") out.add(s.name);
    if (s.kind === "variant-match") arms(s.arms);
  };
  for (const e of exprs) {
    walkExprDeep(e, expr);
    walkExprStmtsDeep(e, stmt);
  }
  for (const a of actions) {
    for (const p of a.params) out.add(p.name);
    for (const s of a.body) {
      walkStmtExprsDeep(s, expr);
      walkStmtDeep(s, stmt);
    }
  }
  return out;
}

/** Every name a store member's local must stay clear of in one page or
 *  component file, decided once for the use sites and the binding
 *  (`WalkEnv.storeReserved`): a member named here binds under its store's name
 *  (`deskHold`).  The page's own state cells with their setters, parameters,
 *  derived values and actions; what a lambda, an action or a `let` binds; and a
 *  member the page uses from two stores. */
export function storeReservedNames(page: {
  readonly stateNames: ReadonlySet<string>;
  readonly paramNames: ReadonlySet<string>;
  readonly derived: readonly { readonly name: string; readonly expr: ExprIR }[];
  readonly actions: readonly ActionIR[];
  readonly body: ExprIR;
}): ReadonlySet<string> {
  const exprs = [page.body, ...page.derived.map((d) => d.expr)];
  const out = new Set<string>([
    ...SHELL_NAMES,
    ...page.stateNames,
    ...page.paramNames,
    ...innerNames(exprs, page.actions),
  ]);
  for (const s of page.stateNames) out.add(`set${upperFirstName(s)}`);
  const storeOf = new Map<string, string>();
  const use = (store: string | undefined, member: string): void => {
    if (store === undefined) return;
    if ((storeOf.get(member) ?? store) !== store) out.add(member);
    storeOf.set(member, store);
  };
  const expr = (e: ExprIR): void => {
    if (e.kind === "ref" && e.refKind === "store-field") use(e.storeName, e.name);
    if (e.kind === "action-ref") use(e.storeName, e.actionName);
    if (e.kind === "call" && e.callKind === "store-action") {
      use(e.storeAction.store, e.storeAction.action);
    }
  };
  const stmt = (s: StmtIR): void => {
    if (s.kind === "call" && s.target === "store-action") use(s.store, s.name);
  };
  for (const e of exprs) {
    walkExprDeep(e, expr);
    walkExprStmtsDeep(e, stmt);
  }
  for (const d of page.derived) out.add(d.name);
  for (const a of page.actions) {
    out.add(a.name);
    for (const s of a.body) {
      walkStmtExprsDeep(s, expr);
      walkStmtDeep(s, stmt);
    }
  }
  return out;
}
