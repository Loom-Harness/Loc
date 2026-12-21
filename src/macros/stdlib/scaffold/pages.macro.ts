import { AstUtils } from "langium";
import { apiCoveredSubdomain } from "../../../language/api-subdomain.js";
import type { Api } from "../../../language/generated/ast.js";
import { isBoundedContext } from "../../../language/generated/ast.js";
import type { Aggregate, BoundedContext, Ui } from "../../api/index.js";
import { aggregatesIn, defineMacro } from "../../api/index.js";
import { areaForAggregate, homePage } from "./_pages.js";
import { declaresRootPage } from "./scaffold.macro.js";

/** `ui Web has pages(of: [SalesApi])`: the pages a ui builds from the apis it
 *  calls.  Each aggregate an api routes gets its `area` (List, New, Detail),
 *  and the ui gets one Home.  The pages read through the api's operations
 *  (`SalesApi.allOrder(…)`, `SalesApi.getOrderById(id: id)`), so the reach
 *  check sees every call and `unfold` prints them as written source.
 *
 *  An api covers the contexts of the subdomain its `has routes(of: S)` names,
 *  plus the context of every explicit route it declares. */
export default defineMacro({
  name: "pages",
  target: "ui",
  apiVersion: 1,
  description:
    "Builds List/New/Detail pages for every aggregate the named apis route, " +
    "and a Home page, reading through the apis' operations.",
  params: {
    of: { kind: "refList", of: "Api" },
  },
  expand({ target, args }) {
    const ui = target as Ui;
    const out: unknown[] = [];
    const all: Aggregate[] = [];
    const apiOf = new Map<Aggregate, string>();
    for (const api of args.of as readonly Api[]) {
      for (const ctx of apiContexts(api)) {
        for (const agg of aggregatesIn(ctx)) {
          // An abstract base serves no routes of its own; its subtypes get pages.
          if (agg.isAbstract || all.includes(agg)) continue;
          all.push(agg);
          apiOf.set(agg, api.name);
          out.push(areaForAggregate(agg, ui, api.name));
        }
      }
    }
    if (all.length > 0 && !declaresRootPage(ui.members)) {
      out.push(homePage({ aggregates: all.length, workflows: 0 }, all, ui, (a) => apiOf.get(a)));
    }
    return out as never[];
  },
});

function apiContexts(api: Api): BoundedContext[] {
  const out: BoundedContext[] = [...(apiCoveredSubdomain(api)?.contexts ?? [])];
  const named = new Set(
    (api.routes ?? []).map((r) => (r.target ?? r.sends)?.context?.$refText).filter(Boolean),
  );
  if (named.size === 0) return out;
  for (const node of AstUtils.streamAllContents(AstUtils.findRootNode(api))) {
    if (isBoundedContext(node) && named.has(node.name) && !out.includes(node)) out.push(node);
  }
  return out;
}
