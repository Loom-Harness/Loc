import { AstUtils } from "langium";
import { apiContexts } from "../../../language/api-subdomain.js";
import {
  type Api,
  type Area,
  isArea,
  isNameRef,
  isPage,
  type Page,
  type UiMember,
} from "../../../language/generated/ast.js";
import { plural, upperFirst } from "../../../util/naming.js";
import type { Aggregate, MacroFacts, Ui, Workflow } from "../../api/index.js";
import { aggregatesIn, workflowsIn } from "../../api/index.js";
import { declaresRootPage, homePage, workflowsIndexPage } from "./_pages.js";

/** The pages `has home` writes for a ui whose other members are `members`: Home,
 *  unless one of them routes at `/`, and the workflows index when one of them
 *  starts a workflow.  The `home` macro splices them; the scaffolded frame links
 *  them, since it is written before the macro runs. */
export function homePages(
  ui: Ui,
  members: readonly UiMember[],
  facts: MacroFacts | undefined,
): Page[] {
  const apis = facts?.apis ?? [];
  const listed = new Map<Aggregate, string>();
  for (const { aggregate, api } of listedAggregates(members, apis))
    if (!listed.has(aggregate)) listed.set(aggregate, api);
  const pages = new Set(members.filter(isPage).map((p) => p.name));
  const runnable: Workflow[] = [...new Set(apis.flatMap(apiContexts))]
    .flatMap((ctx) => workflowsIn(ctx))
    .filter((wf) => pages.has(`${upperFirst(wf.name)}Workflow`));

  const out: Page[] = [];
  if (!declaresRootPage(members)) {
    out.push(
      homePage(
        { aggregates: listed.size, workflows: runnable.length },
        [...listed.keys()],
        ui,
        (agg) => listed.get(agg),
      ),
    );
  }
  if (runnable.length > 0) out.push(workflowsIndexPage(runnable, ui));
  return out;
}

/** The aggregates the ui has a `List` page for, each with the api that page
 *  reads, in the order of the ui's areas.  An area is an aggregate's by its
 *  name, the aggregate's plural, as every scaffold macro names it. */
function listedAggregates(
  members: readonly UiMember[],
  apis: readonly Api[],
): { aggregate: Aggregate; api: string }[] {
  return members.filter(isArea).flatMap((area) => {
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
