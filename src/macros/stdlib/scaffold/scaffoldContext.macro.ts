import type { Api } from "../../../language/generated/ast.js";
import type { BoundedContext } from "../../api/index.js";
import { aggregatesIn, defineMacro, workflowsIn } from "../../api/index.js";

/** Composer: invokes `scaffoldAggregate` / `scaffoldWorkflow`
 * for each member of one bounded context.
 *
 * Unfolding `has scaffoldContext(of: Sales)` produces one
 * `has scaffoldAggregate(of: <Agg>)` per aggregate, plus the
 * workflow leaves.  The user can then drill into a single
 * aggregate's scaffold without touching the others. */
export default defineMacro({
  name: "scaffoldContext",
  target: "ui",
  apiVersion: 1,
  description:
    "Fans `scaffoldAggregate` / `scaffoldWorkflow` across " +
    "every member of the named bounded context.  Mid-level composer in the " +
    "scaffold-macro family.",
  params: {
    of: { kind: "ref", of: "BoundedContext" },
    api: { kind: "refList", of: "Api", default: [] },
  },
  expand({ target, args, invokeMacro }) {
    const ctx = args.of as BoundedContext;
    const out: unknown[] = [];
    for (const a of aggregatesIn(ctx)) {
      out.push(
        ...invokeMacro("scaffoldAggregate", {
          target,
          args: {
            of: a,
            ...(((args.api as readonly Api[] | undefined) ?? []).length > 0
              ? { api: args.api }
              : {}),
          },
        }),
      );
    }
    for (const w of workflowsIn(ctx)) {
      out.push(
        ...invokeMacro("scaffoldWorkflow", {
          target,
          args: {
            of: w,
            ...(((args.api as readonly Api[] | undefined) ?? []).length > 0
              ? { api: args.api }
              : {}),
          },
        }),
      );
    }
    return out as never[];
  },
});
