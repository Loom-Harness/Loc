// Where a frontend goes once a workflow's start form is answered.  The form
// (`_walker/primitives/forms.ts`) navigates there and the workflow's Playwright
// page object waits for it, so both ask here.

import type { UiIR } from "../../ir/types/loom-ir.js";
import { classifyPage, conventionalRoute, type PageNameCtx } from "../../ir/util/page-kind.js";
import { upperFirst } from "../../util/naming.js";

/** The page a submit lands on: the started instance's own page, else the record
 *  whose id the run answers, else the workflow index.  On the reference frontend
 *  each only where the ui has that page, and nowhere when it has none. */
export type WorkflowLanding =
  /** `route` has an `:id` slot, filled with the instance's key. */
  | { readonly kind: "instance"; readonly route: string }
  /** `route` has one slot, filled with the record's id. */
  | { readonly kind: "record"; readonly route: string }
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
  const record = segment && (pageRoutes ? recordPageRoute(pageRoutes, segment) : `/${segment}/:id`);
  if (record) return { kind: "record", route: record };
  return !pageRoutes || [...pageRoutes.values()].includes("/workflows")
    ? { kind: "index" }
    : { kind: "stay" };
}

/** The route of the page that shows one record of the aggregate routed under
 *  `segment`: its Detail page, which `pageRoutes` holds under the generated route
 *  (`pageRoutesOf`), else a page of the author's at such a route.  A page that asks
 *  for more than the record is opened by no generated link. */
export function recordPageRoute(
  pageRoutes: ReadonlyMap<string, string>,
  segment: string,
): string | undefined {
  const detail = pageRoutes.get(`/${segment}/:id`);
  if (detail !== undefined) return detail.split(":").length === 2 ? detail : undefined;
  return [...pageRoutes.values()].find((r) => new RegExp(`^/${segment}/:\\w+$`).test(r));
}

/** A one-record `route` with `id` in its parameter's place. */
export const atRecord = (route: string, id: string): string => route.replace(/:\w+/, () => id);

/** Page name → declared route, for a `navigate(<Page>)`.  Also under the route itself:
 *  generated pages of several areas share a name (`Detail`), and a form asks whether a
 *  route exists.  And a page named as a generated one under the generated route, which
 *  is how what links to it by its aggregate finds it. */
export function pageRoutesOf(ui: UiIR, names: PageNameCtx): Map<string, string> {
  const routes = new Map<string, string>();
  for (const page of ui.pages) {
    if (!page.route) continue;
    routes.set(page.name, page.route);
    routes.set(page.route, page.route);
  }
  for (const page of ui.pages) {
    const generated = conventionalRoute(classifyPage(page, names));
    if (generated && page.route) routes.set(generated, page.route);
  }
  return routes;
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
