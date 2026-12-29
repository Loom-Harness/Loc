// One transaction for each request.  A list and its total come from one snapshot, and
// what a request stored before it failed is not kept.
//
//   app.use("*", oneTransaction(requestWork, holdWork));
//
// It opens with the first store call of the route (`work.request`) and is committed
// before the answer goes out, so an answer that says it is done stands for work that is.
// What runs ahead of the route, such as the sign-in and the tenant gate, has ended by
// then: the route decides the isolation level, and a level is fixed at the first
// statement.
//
// A route that calls another service (`callsOutside`) has none around it: its bodies open
// their own, and no database connection waits for the service.
import type {
  Context,
  MiddlewareHandler,
} from "hono";
import { matchedRoutes } from "hono/route";
import { findTargetHandler } from "hono/utils/handler";
import {
  declaredIsolation,
  declaresCount,
  declaresOutsideCall,
} from "~/platform/route-isolation";
import {
  countsBefore,
  UndoneWork,
  type Work,
} from "~/platform/work";

const READS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

/** `workOf` answers the `work` a request holds, and `hold` hands it another one. */
export function oneTransaction<Caller>(
  workOf: (c: Context) => Work<Caller>,
  hold: (c: Context, work: Work<Caller>) => void,
): MiddlewareHandler {
  return async (c, next) => {
    const outer = workOf(c);
    const handlers = matchedRoutes(c).map((r) => findTargetHandler(r.handler));
    if (declaresOutsideCall(handlers)) return next();
    const how = { at: declaredIsolation(handlers), reads: READS.has(c.req.method) };
    // Thrown to roll back: the error of a route is its answer by now, not a throw.  A 5xx
    // the route returned is one too.
    const undo = new Error("request rolled back");
    let answered = false;
    const route = async (work: Work<Caller>): Promise<void> => {
      hold(c, work);
      await next();
      if (c.error !== undefined || c.res.status >= 500) throw undo;
      answered = true;
    };
    const transact = (route: (work: Work<Caller>) => Promise<void>): Promise<void> =>
      outer.request(route, how);
    try {
      await (declaresCount(handlers) ? countsBefore(outer, transact, route) : transact(route));
    } catch (err) {
      // A refusal stands when nothing is stored; an answer that says it is done does not.
      const refused = err instanceof UndoneWork && answered && c.res.status >= 400;
      if (err !== undo && !refused) throw err;
    } finally {
      hold(c, outer);
    }
  };
}
