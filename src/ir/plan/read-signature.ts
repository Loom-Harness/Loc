// What a generated repository read takes, in order.
//
// The method that declares a read and every caller of it take their list from
// here, so the two cannot disagree on a parameter: the declared parameters,
// then the page controls of a paged read, then the principal when the read's
// own filter names `currentUser`.
//
// A synthesized read (a projection's, a paged handler's `findAllBy<Criterion>`)
// is a `FindIR` like any other: its callers pass that find, never the
// declaration it came from, whose `select` or gate may read the principal
// without the read taking it.

import { pagedReturn } from "../stdlib/generics.js";
import type { ExprIR, FindIR, ParamIR } from "../types/loom-ir.js";
import { exprUsesCurrentUser, findUsesCurrentUser } from "../types/loom-ir.js";

/** The controls a paged read takes after its declared parameters. */
export const PAGE_CONTROLS = ["page", "pageSize", "sort", "dir"] as const;
export type PageControl = (typeof PAGE_CONTROLS)[number];

export type ReadParam =
  | { readonly kind: "declared"; readonly param: ParamIR }
  | { readonly kind: "page"; readonly control: PageControl }
  | { readonly kind: "principal" };

/** The parameters of the repository method that serves `find`. */
export function readSignature(
  find: Pick<FindIR, "params" | "returnType" | "filter">,
): readonly ReadParam[] {
  return [
    ...find.params.map((param): ReadParam => ({ kind: "declared", param })),
    ...(pagedReturn(find.returnType)
      ? PAGE_CONTROLS.map((control): ReadParam => ({ kind: "page", control }))
      : []),
    ...(findUsesCurrentUser(find as FindIR) ? [{ kind: "principal" } as const] : []),
  ];
}

/** How one side spells each kind of parameter.  Every kind is required: a
 *  caller that has not decided how it passes the principal does not compile. */
export interface ReadParamSpelling<T> {
  readonly declared: (param: ParamIR, index: number) => T;
  /** `null` states that this side never meets a paged read. */
  readonly page: ((control: PageControl) => T) | null;
  readonly principal: () => T;
}

/** `signature` spelled out: a method's parameter list, or a call's arguments. */
export function spellReadParams<T>(
  signature: readonly ReadParam[],
  spelling: ReadParamSpelling<T>,
): T[] {
  return signature.map((p, i) => {
    switch (p.kind) {
      case "declared":
        return spelling.declared(p.param, i);
      case "page":
        if (spelling.page === null) {
          throw new Error(`internal: a paged read's '${p.control}' reached an unpaged caller`);
        }
        return spelling.page(p.control);
      case "principal":
        return spelling.principal();
      default: {
        const unreachable: never = p;
        return unreachable;
      }
    }
  });
}

/** True when a caller must bind the principal before the call: the read takes
 *  it, or an expression the caller evaluates (an argument, a gate) names it. */
export function readCallNeedsPrincipal(
  signature: readonly ReadParam[],
  evaluated: readonly (ExprIR | undefined)[],
): boolean {
  return signature.some((p) => p.kind === "principal") || evaluated.some(exprUsesCurrentUser);
}
