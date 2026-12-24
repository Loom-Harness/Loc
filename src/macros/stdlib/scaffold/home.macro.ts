import { AstUtils } from "langium";
import {
  type Api,
  type Area,
  isArea,
  isNameRef,
  isPage,
  type Page,
} from "../../../language/generated/ast.js";
import { apiContexts } from "../../../language/scaffold-api.js";
import { plural, upperFirst } from "../../../util/naming.js";
import type { Aggregate, Ui, Workflow } from "../../api/index.js";
import { aggregatesIn, defineMacro, workflowsIn } from "../../api/index.js";
import { homePage, workflowsIndexPage } from "./_pages.js";
import { declaresRootPage } from "./scaffold.macro.js";

/** `ui Web has pages(of: [SalesApi]), home`: the landing page at `/`, with a
 *  launcher card per list page of the ui and a row of totals per aggregate
 *  whose context has a dashboard.  A ui with a run page for a workflow also
 *  gets the workflows index.
 *
 *  Home is read off the pages the ui HAS, not off the `pages(of:)` call beside
 *  it, so unfolding `pages` or writing a list page by hand leaves Home as it
 *  was.  That is why it is a `late` macro: the other items have written their
 *  pages by then.  A ui that routes its own page at `/` keeps that page. */
export default defineMacro({
  name: "home",
  target: "ui",
  apiVersion: 1,
  late: true,
  description:
    "Builds the Home page at `/`, linking the ui's list pages, and the workflows " +
    "index when the ui has a page that starts a workflow.",
  params: {},
  expand({ target, facts }) {
    const ui = target as Ui;
    const listed = new Map<Aggregate, string>();
    const runnable: Workflow[] = [];
    for (const { aggregate, api } of listedAggregates(ui, facts?.apis ?? []))
      if (!listed.has(aggregate)) listed.set(aggregate, api);
    const contexts = new Set((facts?.apis ?? []).flatMap(apiContexts));
    const pages = new Set(ui.members.filter(isPage).map((p) => p.name));
    for (const ctx of contexts)
      for (const wf of workflowsIn(ctx))
        if (pages.has(`${upperFirst(wf.name)}Workflow`)) runnable.push(wf);

    const out: Page[] = [];
    if (!declaresRootPage(ui.members)) {
      out.push(
        homePage(
          { aggregates: listed.size, workflows: runnable.length },
          [...listed.keys()],
          ui,
          (agg) => listed.get(agg),
        ),
      );
    }
    if (runnable.length > 0) out.push(workflowsIndexPage(runnable));
    return out;
  },
});

/** The aggregates the ui has a `List` page for, each with the api that page
 *  reads, in the order of the ui's areas.  An area is an aggregate's by its
 *  name, the aggregate's plural, as every scaffold macro names it. */
function listedAggregates(ui: Ui, apis: readonly Api[]): { aggregate: Aggregate; api: string }[] {
  return ui.members.filter(isArea).flatMap((area) => {
    const list = listPage(area);
    if (!list) return [];
    const read = new Set(
      AstUtils.streamAst(list)
        .filter(isNameRef)
        .map((r) => r.name),
    );
    const candidates = apis.flatMap((api) =>
      apiContexts(api)
        .flatMap((ctx) => aggregatesIn(ctx))
        .filter((agg) => !agg.isAbstract && plural(agg.name) === area.name)
        .map((aggregate) => ({ aggregate, api: api.name })),
    );
    const found = candidates.find((c) => read.has(c.api)) ?? candidates[0];
    return found ? [found] : [];
  });
}

function listPage(area: Area): Page | undefined {
  return area.members.find((m): m is Page => isPage(m) && m.name === "List");
}
