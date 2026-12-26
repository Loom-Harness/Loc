// Where the reference frontend goes once a workflow's start form is answered:
// the started instance's page.  The form (`_walker/primitives/forms.ts`) and
// the workflow's Playwright page object both ask here.

import { upperFirst } from "../../util/naming.js";

/** The route of the page that shows a started instance of `wf`, with its `:id`
 *  slot: the ui's `<Workflow>InstanceDetail` page, on a workflow whose start
 *  request names its instance.  Undefined where there is no such page to open. */
export function instancePageRoute(
  wf: { readonly name: string; readonly instanceKey?: string },
  pageRoutes: ReadonlyMap<string, string> | undefined,
): string | undefined {
  if (!wf.instanceKey) return undefined;
  const route = pageRoutes?.get(`${upperFirst(wf.name)}InstanceDetail`);
  return route?.includes("/:id") ? route : undefined;
}
