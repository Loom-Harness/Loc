import type { Api, UiMember } from "../../../language/generated/ast.js";
import { apiContexts } from "../../../language/scaffold-api.js";
import type { Aggregate, Ui } from "../../api/index.js";
import { aggregatesIn, defineMacro } from "../../api/index.js";
import { defaultFrame } from "./_frame.js";
import { areaForAggregate } from "./_pages.js";

/** `ui Web has pages(of: [SalesApi])`: the pages a ui builds from the apis it
 *  calls.  Each aggregate an api routes gets its `area` (List, New, Detail);
 *  the landing page is `has home`'s.  The pages read through the api's operations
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
    "Builds List/New/Detail pages for every aggregate the named apis route, " +
    "reading through the apis' operations.",
  params: {
    of: { kind: "refList", of: "Api" },
  },
  expand({ target, args, facts }) {
    const ui = target as Ui;
    const out: unknown[] = [];
    const all = new Set<Aggregate>();
    for (const api of args.of as readonly Api[]) {
      for (const ctx of apiContexts(api)) {
        for (const agg of aggregatesIn(ctx)) {
          // An abstract base serves no routes of its own; its subtypes get pages.
          if (agg.isAbstract || all.has(agg)) continue;
          all.add(agg);
          out.push(areaForAggregate(agg, ui, api.name, facts));
        }
      }
    }
    if (all.size > 0) {
      out.push(...defaultFrame(ui, out as UiMember[], { apis: args.of as readonly Api[], facts }));
    }
    return out as never[];
  },
});
