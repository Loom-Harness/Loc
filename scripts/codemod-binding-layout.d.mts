/** Hand-written types for the exports of `codemod-binding-layout.mjs`, which runs
 *  as a plain-node script and has no build step. */

/** The layout clauses of one context, by aggregate name. */
export interface LayoutPlan {
  shapes: Map<string, string>;
  layouts: Map<string, string>;
}

/** The contexts `src` binds with a `kind: state` resource. */
export declare function stateBoundContexts(src: string): string[];

/** `src` with `plan` added to the state binding of `ctx`. */
export declare function addToBinding(src: string, ctx: string, plan: LayoutPlan): string;

/** One model source transformed.  `notes` lists what could not be placed;
 *  `deferred` the plans whose binding lives in another file (`opts.external`,
 *  context name to file). */
export declare function transformSource(
  src: string,
  opts?: { external?: ReadonlyMap<string, string> },
): {
  out: string;
  notes: string[];
  deferred: { ctx: string; file: string; plan: LayoutPlan }[];
};
