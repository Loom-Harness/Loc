// The hand-written half of a route: the call of an `extern` handler's code.

import { refType, tsNamed } from "../../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../../generator/_symbols/plan.js";
import { authModule, contextModules } from "../../../../generator/typescript/layout.js";
import { type HatchHost, handlerHatch } from "../../../../ir/plan/handler-hatch.js";
import type { EnrichedBoundedContextIR, TypeIR } from "../../../../ir/types/loom-ir.js";
import { typeLabel } from "../../../../ir/util/type-label.js";
import {
  answerEmptyLine,
  answered,
  answeredId,
  answeredInTransaction,
  answersMasked,
  refusalAnswers,
} from "../handler-answer.js";
import { mayBeNothing } from "../hatch-result.js";
import {
  failureArms,
  type HatchAnswer,
  hatchCtxName,
  hatchDeclaredErrors,
  hatchRequestName,
  hatchResultName,
  renderHatchWrapper,
} from "../hatch-wrapper.js";
import { countLines, takeLine } from "../workflow-builder.js";
import { dispatchFunction, dispatchRef, entryArg } from "./dispatch.js";
import type { Materialised } from "./request.js";
import { maskBind } from "./responses.js";
import { type AnsweredBody, exitLines, type RouteAnswers } from "./route-answers.js";
import type { RequestLocals } from "./route-registration.js";
import {
  CURRENT_USER_BIND,
  externImplRef,
  type Handler,
  handlerKebab,
  hasDispatchEntry,
} from "./shared.js";

/** An extern handler's route body: no DSL body — no workflow statements.  The
 *  generated wrapper (`handlerHatch`: gates, unit of work, call, commit, events)
 *  runs the scaffold-once user impl as `(request, ctx)`.  The impl returns domain
 *  values, which leave through the serializers a bodied handler's do.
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
  const { hasReturn, success } = answers;
  const out: string[] = [];
  const hatch = handlerHatch(h, ctx, hatchHost)!;
  const only = materialised.length === 1 ? materialised[0] : undefined;
  const record = only?.kind === "record" ? h.params[0]!.type : undefined;
  const dispatched =
    hasDispatchEntry(h, ctx) && only?.kind === "record" && record?.kind === "entity";
  const declaredErrors = hatchDeclaredErrors(hatch);
  const contractType = (name: string): string =>
    refType(tsNamed(contextModules(ctx.name).handlerContract(handlerKebab(h.name)), name));
  const wireOf = (value: string): string =>
    success.body === "id-object" ? answeredId(value) : value;
  const inTx = hatch.steps.some((s) => s.kind === "unit-of-work" && s.transaction.holdsTransaction);
  /** The serialized `__result`, and the lines ahead of it. */
  const writtenAnswer = (t: TypeIR): HatchAnswer => {
    if (success.body === "id-object") return { pre: [], value: "__result" };
    const mask = maskBind(answersMasked(t, ctx, "written"), dispatched ? "dispatch" : "route");
    const own = inTx
      ? answeredInTransaction(t, "__result", ctx, h.name, declaredErrors, ctx.name, "written")
      : undefined;
    if (own)
      return {
        pre: [],
        value: own.value,
        inTx: { before: [...mask, ...own.before.map((l) => `    ${l}`)], last: own.inTx },
      };
    const wire = answered(t, "__result", ctx, { name: h.name, on: "request" }, ctx.name, "written");
    return { pre: [...mask, ...wire.pre.map((l) => `    ${l}`)], value: wire.value };
  };
  const wrapper = renderHatchWrapper(hatch, ctx, {
    implFn: externImplRef(ctx.name, h.name),
    ctxType: contractType(hatchCtxName(h)),
    requestType: contractType(hatchRequestName(h)),
    paramExprs,
    usingMikro,
    errorAnswer: dispatched ? "dispatch" : "route",
    ...(h.returnType
      ? {
          result: {
            type: contractType(hatchResultName(h)),
            ...(mayBeNothing(h.returnType) ? {} : { promised: typeLabel(h.returnType) }),
            ...writtenAnswer(h.returnType),
          },
        }
      : {}),
    exit: (value) =>
      value === undefined ? [answerEmptyLine(success.status)] : exitLines(answers, wireOf(value)),
    ...(h.rateLimit
      ? {
          count: countLines([takeLine(h.rateLimit, ctx, paramExprs, "      ", dispatched)], "    "),
        }
      : {}),
  });
  if (dispatched && only?.kind === "record" && record?.kind === "entity") {
    const dispatch = dispatchFunction(h, ctx, record.name, only, wrapper, usingMikro);
    const userArg = dispatch.usesUser
      ? `, (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User | undefined }).get("currentUser")`
      : "";
    const call = `${dispatchRef(ctx.name, record.name)}(db, events, ${DOMAIN_NAMES.ts.binding(only.name)}${userArg}${entryArg(h, ctx)})`;
    if (hasReturn) {
      // The entry rolled a declared error back and returned it.
      out.push(
        `    const __result = await ${call};`,
        ...refusalAnswers(failureArms(declaredErrors), ctx, "__result"),
        ...exitLines(answers, wireOf("__result")),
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
