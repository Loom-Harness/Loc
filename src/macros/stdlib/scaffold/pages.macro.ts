import { apiCoveredSubdomain } from "../../../language/api-subdomain.js";
import type { Api, UiMember } from "../../../language/generated/ast.js";
import { apiContexts } from "../../../language/scaffold-api.js";
import type { Aggregate, BoundedContext, MacroFacts, Page, Ui, Workflow } from "../../api/index.js";
import { aggregatesIn, defineMacro, workflowsIn } from "../../api/index.js";
import { defaultFrame } from "./_frame.js";
import {
  instanceGetHandlerName,
  instanceListHandlerName,
  queryRecordName,
  workflowStartTargets,
} from "./_handlers-shared.js";
import {
  areaForAggregate,
  pageForWorkflow,
  pagesForWorkflowInstances,
  workflowIsObservable,
} from "./_pages.js";

/** `ui Web has pages(of: [SalesApi])`: the pages a ui builds from the apis it
 *  calls.  Each aggregate an api routes gets its `area` (List, New, Detail), and
 *  each workflow the form that starts it and the list and detail of its
 *  instances, where the api routes them; the landing page is `has home`'s.  The pages read through the api's operations
 *  (`SalesApi.listOrders(…)`, `SalesApi.getOrderById(id: id)`), so the reach
 *  check sees every call and `unfold` prints them as written source.
 *
 *  The ui's `frame:` is written too, unless the author wrote one (`_frame.ts`).
 *
 *  An api covers the contexts of the subdomain its `has routes(of: S)` names,
 *  plus the context of every explicit route it declares. */
export default defineMacro({
  name: "pages",
  target: "ui",
  apiVersion: 1,
  description:
    "Builds List/New/Detail pages for every aggregate the named apis route, and " +
    "the start form and instance pages of every workflow, reading through the " +
    "apis' operations.",
  params: {
    of: { kind: "refList", of: "Api" },
  },
  expand({ target, args, facts }) {
    const ui = target as Ui;
    const out: unknown[] = [];
    const all = new Set<Aggregate | Workflow>();
    for (const api of args.of as readonly Api[]) {
      for (const ctx of apiContexts(api)) {
        for (const agg of aggregatesIn(ctx)) {
          // An abstract base serves no routes of its own; its subtypes get pages.
          if (agg.isAbstract || all.has(agg)) continue;
          all.add(agg);
          out.push(areaForAggregate(agg, ui, api.name, facts));
        }
        for (const wf of workflowsIn(ctx)) {
          if (all.has(wf)) continue;
          const pages = routedWorkflowPages(wf, ui, ctx, api, facts);
          if (pages.length > 0) all.add(wf);
          out.push(...pages);
        }
      }
    }
    if (all.size > 0) {
      out.push(...defaultFrame(ui, out as UiMember[], { apis: args.of as readonly Api[], facts }));
    }
    return out as never[];
  },
});

/** The pages of `wf` that `api` serves.  An api that covers the context's
 *  subdomain routes every start and instance read; one that reaches the context
 *  by explicit routes serves the ones it lists. */
function routedWorkflowPages(
  wf: Workflow,
  ui: Ui,
  ctx: BoundedContext,
  api: Api,
  facts: MacroFacts | undefined,
): Page[] {
  const whole = apiCoveredSubdomain(api)?.contexts.includes(ctx) ?? false;
  const listed = new Set(
    (api.routes ?? [])
      .map((r) => r.sends)
      .filter((ref) => ref?.context.$refText === ctx.name)
      .map((ref) => ref?.record),
  );
  const routes = (...names: string[]): boolean => whole || names.every((n) => listed.has(n));
  const start = workflowStartTargets(ctx).find((t) => t.workflow === wf && t.primary)?.record;
  return [
    ...(start !== undefined && routes(start) ? [pageForWorkflow(wf, ui, api.name, start)] : []),
    ...(workflowIsObservable(wf) &&
    routes(
      queryRecordName(instanceListHandlerName(wf.name)),
      queryRecordName(instanceGetHandlerName(wf.name)),
    )
      ? pagesForWorkflowInstances(wf, ui, api.name, facts)
      : []),
  ];
}
