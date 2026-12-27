// Where a frontend goes once a workflow's start form is answered.  The form
// (`_walker/primitives/forms.ts`) navigates there and the workflow's Playwright
// page object waits for it, so both ask here.

import { upperFirst } from "../../util/naming.js";

/** The page a submit lands on: the started instance's own page, else the record
 *  whose id the run answers, else the workflow index.  On the reference frontend
 *  each only where the ui has that page, and nowhere when it has none. */
export type WorkflowLanding =
  /** `route` has an `:id` slot, filled with the instance's key. */
  | { readonly kind: "instance"; readonly route: string }
  /** `/<segment>/<id>`. */
  | { readonly kind: "record"; readonly segment: string }
  | { readonly kind: "index" }
  /** The form stays, emptied for the next run. */
  | { readonly kind: "stay" };

export function workflowLanding(
  wf: { readonly name: string; readonly instanceKey?: string; readonly resultSegment?: string },
  /** The ui's page routes by page name, on the reference frontend: the other
   *  frontends open no instance page. */
  pageRoutes: ReadonlyMap<string, string> | undefined,
): WorkflowLanding {
  const route = instancePageRoute(wf, pageRoutes);
  if (route) return { kind: "instance", route };
  const segment = wf.resultSegment;
  if (segment && (!pageRoutes || hasRecordPage(pageRoutes, segment)))
    return { kind: "record", segment };
  return !pageRoutes || [...pageRoutes.values()].includes("/workflows")
    ? { kind: "index" }
    : { kind: "stay" };
}

/** Whether a page shows one record of the aggregate routed under `segment`. */
export const hasRecordPage = (pageRoutes: ReadonlyMap<string, string>, segment: string): boolean =>
  [...pageRoutes.values()].some((r) => new RegExp(`^/${segment}/:\\w+$`).test(r));

/** The route of the page that shows a started instance of `wf`, with its `:id`
 *  slot: the ui's `<Workflow>InstanceDetail` page, on a workflow whose start
 *  request names its instance.  Undefined where there is no such page to open. */
function instancePageRoute(
  wf: { readonly name: string; readonly instanceKey?: string },
  pageRoutes: ReadonlyMap<string, string> | undefined,
): string | undefined {
  if (!wf.instanceKey) return undefined;
  const route = pageRoutes?.get(`${upperFirst(wf.name)}InstanceDetail`);
  return route?.includes("/:id") ? route : undefined;
}
