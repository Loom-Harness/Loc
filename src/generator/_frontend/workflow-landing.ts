// Where a frontend goes once a workflow's start form is answered.  The form
// (`_walker/primitives/forms.ts`) navigates there and the workflow's Playwright
// page object waits for it, so both ask here.

import { upperFirst } from "../../util/naming.js";

/** The page a submit lands on: the started instance's own page, else the record
 *  whose id the run answers, else the workflow index. */
export type WorkflowLanding =
  /** `route` has an `:id` slot, filled with the instance's key. */
  | { readonly kind: "instance"; readonly route: string }
  /** `/<segment>/<id>`. */
  | { readonly kind: "record"; readonly segment: string }
  | { readonly kind: "index" };

export function workflowLanding(
  wf: { readonly name: string; readonly instanceKey?: string; readonly resultSegment?: string },
  /** The ui's page routes by page name, on the reference frontend: the other
   *  frontends open no instance page. */
  pageRoutes: ReadonlyMap<string, string> | undefined,
): WorkflowLanding {
  const route = instancePageRoute(wf, pageRoutes);
  if (route) return { kind: "instance", route };
  if (wf.resultSegment) return { kind: "record", segment: wf.resultSegment };
  return { kind: "index" };
}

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
