// Where a link or a form reaches the pages of an aggregate it names.

import { recordPageRoute } from "../../_frontend/workflow-landing.js";
import { isReferencePair } from "../reference-pair.js";
import type { WalkContext } from "../walker-core.js";

/** The route of the page at the generated route `/<segment>`, or of the List page that
 *  stands elsewhere; none where the ui has neither.  A frozen target goes there without
 *  asking. */
export function listRoute(ctx: WalkContext, segment: string): string | undefined {
  const generated = `/${segment}`;
  return isReferencePair(ctx) && ctx.pageRoutes ? ctx.pageRoutes.get(generated) : generated;
}

/** The route of the aggregate's record page (`recordPageRoute`), asked as above. */
export const recordRoute = (ctx: WalkContext, segment: string): string | undefined =>
  isReferencePair(ctx) && ctx.pageRoutes
    ? recordPageRoute(ctx.pageRoutes, segment)
    : `/${segment}/:id`;
