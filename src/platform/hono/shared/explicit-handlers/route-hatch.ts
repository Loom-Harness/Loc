// The hand-written half of a route: the call of an `extern` handler's code.

import { refType, tsNamed } from "../../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../../generator/_symbols/plan.js";
import { authModule, contextModules } from "../../../../generator/typescript/layout.js";
import { type HatchHost, handlerHatch } from "../../../../ir/plan/handler-hatch.js";
import type { EnrichedBoundedContextIR } from "../../../../ir/types/loom-ir.js";
import { answerEmptyLine } from "../handler-answer.js";
import {
  failureArms,
  hatchCtxName,
  hatchDeclaredErrors,
  hatchRequestName,
  renderHatchWrapper,
} from "../hatch-wrapper.js";
import { entryErrorAnswer, takeLine } from "../workflow-builder.js";
import { dispatchFunction, dispatchName, entryArg } from "./dispatch.js";
import type { Materialised } from "./request.js";
import { entrySuccessAnswer, externProjection } from "./responses.js";
import { type AnsweredBody, type RouteAnswers, rawExitLine } from "./route-answers.js";
import type { RequestLocals } from "./route-registration.js";
import { CURRENT_USER_BIND, externImplRef, type Handler, handlerKebab } from "./shared.js";

/** An extern handler's route body: no DSL body — no workflow statements.  The
 *  generated wrapper (`handlerHatch`: gates, unit of work, call, commit, events)
 *  runs the scaffold-once user impl as `(request, ctx)`.  An aggregate in the
 *  result goes out through its repository's wire projection
 *  (`externProjection`); anything else serialises as the impl returned it.
 *  The one catcher of a declared record is that record's `dispatch<Record>`
 *  entry, and the route calls it. */
export function hatchBody(at: {
  readonly h: Handler;
  readonly ctx: EnrichedBoundedContextIR;
  readonly usingMikro: boolean;
  readonly hatchHost: HatchHost | undefined;
  readonly materialised: readonly Materialised[];
  readonly locals: RequestLocals;
  readonly answers: RouteAnswers;
}): AnsweredBody {
  const { h, ctx, usingMikro, hatchHost, materialised, answers } = at;
  const { paramExprs, principalAtDoor } = at.locals;
  const { hasReturn, success, scalar, looseCast } = answers;
  const out: string[] = [];
  const hatch = handlerHatch(h, ctx, hatchHost)!;
  const only = materialised.length === 1 ? materialised[0] : undefined;
  const record = only?.kind === "record" ? h.params[0]!.type : undefined;
  const dispatched =
    hatch.record !== undefined && only?.kind === "record" && record?.kind === "entity";
  const declaredErrors = hatchDeclaredErrors(hatch);
  const contractType = (name: string): string =>
    refType(tsNamed(contextModules(ctx.name).handlerContract(handlerKebab(h.name)), name));
  const wrapper = renderHatchWrapper(hatch, ctx, {
    implFn: externImplRef(ctx.name, h.name),
    ctxType: contractType(hatchCtxName(h)),
    requestType: contractType(hatchRequestName(h)),
    paramExprs,
    hasReturn,
    usingMikro,
    success: { status: success.status, idObject: success.body === "id-object" },
    errorAnswer: dispatched ? "dispatch" : "route",
    successAnswer: (v) => entrySuccessAnswer(h, ctx, success.status, v),
    project: externProjection(h, ctx),
    ...(h.rateLimit ? { count: takeLine(h.rateLimit, ctx, paramExprs, "    ", dispatched) } : {}),
  });
  if (dispatched && only?.kind === "record" && record?.kind === "entity") {
    const dispatch = dispatchFunction(ctx.name, record.name, only, wrapper, usingMikro);
    const usesUser = wrapper.some((l) => /\bcurrentUser\b/.test(l));
    const userArg = usesUser
      ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
      : "";
    const call = `${dispatchName(record.name)}(db, events, ${DOMAIN_NAMES.ts.binding(only.name)}${userArg}${entryArg(h, ctx)})`;
    if (declaredErrors.length > 0) {
      // The entry rolled a declared error back and returned it; the route
      // answers it, as it answers a success.
      out.push(
        `    const __result = (await ${call}) as { type: string } & Record<string, unknown>;`,
      );
      out.push(...entryErrorAnswer(failureArms(declaredErrors), ctx, "    ", "__result"));
      out.push(...entrySuccessAnswer(h, ctx, success.status, "__result"));
    } else if (hasReturn) {
      out.push(`    const __result = await ${call};`);
      out.push(
        success.body === "id-object"
          ? `    return __c.json({ id: __result as string }, ${success.status});`
          : rawExitLine(answers, "__result", scalar?.ts ?? looseCast),
      );
    } else {
      out.push(`    await ${call};`);
      out.push(answerEmptyLine(success.status));
    }
    return { lines: out, dispatch };
  }
  if (hatch.ctx.principal && !principalAtDoor) out.push(CURRENT_USER_BIND);
  out.push(...wrapper);
  return { lines: out };
}
