import type { Aggregate, Route } from "../../../language/generated/ast.js";
import { defineMacro, sendRoute } from "../../api/index.js";
import { disclosuresHandlerName, disclosuresRoutePath } from "./_disclosures-shared.js";
import { queryRecordName } from "./_handlers-shared.js";

/** The `route` half of `scaffoldDisclosures`:
 *
 *   api ShopApi with scaffoldApi(of: Sales), scaffoldDisclosuresApi(of: Order) { }
 *
 *   ↓ ShopApi gains
 *
 *   route GET "/orders/disclosures" -> Shop.ListOrderDisclosuresQuery
 *
 *  The aggregate's container context hosts the handler `scaffoldDisclosures`
 *  splices, so it is the route's handler-ref context. */
export default defineMacro({
  name: "scaffoldDisclosuresApi",
  target: "api",
  apiVersion: 1,
  description:
    "Emits the GET route (the aggregate collection route + /disclosures) that sends the query " +
    "record of the paged queryHandler scaffoldDisclosures emits for the aggregate.",
  params: {
    of: { kind: "ref", of: "Aggregate" },
  },
  expand({ args }) {
    const agg = args.of as Aggregate;
    const ctx = agg.$container;
    if (ctx?.$type !== "BoundedContext") return [];
    const out: Route[] = [
      sendRoute(
        "GET",
        disclosuresRoutePath(agg.name),
        ctx.name,
        queryRecordName(disclosuresHandlerName(agg.name)),
      ),
    ];
    return out;
  },
});
