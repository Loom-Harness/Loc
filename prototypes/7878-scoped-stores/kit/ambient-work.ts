// Temporary: the work of code that is not converted yet.  Its caller is whoever
// the ambient frame names when a store asks, and its events go to the old
// dispatcher.  Each converted entry removes its uses; the last one deletes this
// file, and then `tsc` finds any place that was missed.
import type { DomainEventDispatcher } from "../../host/events";
import type { DomainEvent } from "../../host/events";
import { requestContext } from "../obs/als";
import { type Db, principalScope, reactionScope } from "../store";
import { type Delivery, openAmbientWork, type Work } from "../work";
import { reactionTo, type SignedIn } from "./callers";
import { requireCurrentUser, runInRowTenant } from "./middleware";

/** No frame at all (a seed, a timer) is the system in no tenant.  A request frame
 *  without a user is an anonymous request: it throws, as it does today. */
function ambientCaller(): SignedIn {
  if (requestContext() === undefined) return reactionTo(null, "no ambient caller");
  const user = requireCurrentUser();
  const tenant = user.operatingTenant === "" ? null : user.operatingTenant;
  return user.isSystem ? reactionScope(user, tenant, "ambient") : principalScope(user, tenant);
}

export function ambientWork(db: Db, events: DomainEventDispatcher): Work<SignedIn> {
  const delivery: Delivery = {
    async record(raised, tx) {
      const rest = [];
      for (const one of raised) {
        const kept = await runInRowTenant(one.rowTenant, async () => events.recordDurable?.([one.event as DomainEvent], tx));
        if (kept === undefined || kept.length > 0) rest.push(one);
      }
      return rest;
    },
    deliver: (one) => runInRowTenant(one.rowTenant, () => events.dispatch(one.event as DomainEvent)),
    // The old dispatcher decides itself which listener's failure to log.
    failed(_raised, error) {
      throw error;
    },
  };
  return openAmbientWork(db, ambientCaller, delivery);
}
