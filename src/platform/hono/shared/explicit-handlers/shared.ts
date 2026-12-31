// What every part of a context's route and dispatch emission names: the handler,
// its file and dispatch spellings.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import { DOMAIN_NAMES } from "../../../../generator/_symbols/plan.js";
import {
  authModule,
  contextFiles,
  handlerImplModule,
} from "../../../../generator/typescript/layout.js";
import { hostedContext } from "../../../../generator/typescript/repository-find-predicate.js";
import { admitsAnonymous } from "../../../../ir/plan/anonymous-gates.js";
import type { CachedHandlerRead } from "../../../../ir/plan/cache.js";
import { dispatchedRecord } from "../../../../ir/plan/command-bus.js";
import {
  type CreateOmissions,
  createOmissions,
  type RequestBody,
} from "../../../../ir/plan/create-omissions.js";
import type { EntryKind } from "../../../../ir/plan/entry-surface.js";
import type { BodyEntry } from "../../../../ir/plan/gate-ladder.js";
import { pagedReturn } from "../../../../ir/stdlib/generics.js";
import type {
  BoundedContextIR,
  CommandHandlerIR,
  DeployableIR,
  EnrichedBoundedContextIR,
  ExprIR,
  QueryHandlerIR,
  SystemIR,
} from "../../../../ir/types/loom-ir.js";
import { commandedOperation, handlerAction } from "../../../../ir/util/handler-action.js";
import { handlesVisitors } from "../../../../ir/util/principal-presence.js";
import { snake } from "../../../../util/naming.js";
import { currentUserLine, names, WORK } from "../body-frame.js";
import { asSentFrom, SENT_RECORD } from "../workflow/shared.js";

export type Handler = CommandHandlerIR | QueryHandlerIR;

/** The request fields a body hands on as they came (`createOmissions`). */
export const omissionsOf = (h: RequestBody, ctx: BoundedContextIR): CreateOmissions =>
  createOmissions(ctx, h, hostedContext);

/** What a handler's body reads them from, where its `cmd` has `null` for one left out. */
export const sentValues = (h: Handler, ctx: BoundedContextIR): ReadonlyMap<ExprIR, string> => {
  const omissions = omissionsOf(h, ctx);
  return omissions.readBeside ? asSentFrom(omissions, SENT_RECORD) : new Map();
};

/** The type a body's `currentUser` is bound as.  Wherever nobody may be signed in,
 *  behind `requires true` or in a body that tests it (`handlesVisitors`), nobody
 *  reads as null: `undefined` would pass the test `currentUser != null`.  A body
 *  that hands it on as the writer of a row, or has no test, keeps the caller's
 *  type. */
function boundUser(h: Handler, passesOn: boolean): { type: string; orNull: string } {
  const user = `import("${authModule("user-types")}").User`;
  const tests = handlesVisitors(h);
  const open = h.statements.some((s) => s.kind === "requires" && admitsAnonymous([s.expr]));
  if (!tests && !open) return { type: user, orNull: "" };
  return { type: tests && !passesOn ? `${user} | null` : user, orNull: " ?? null" };
}

/** The user of `h`'s caller, bound where `body` names one (`boundUser`). */
export function callerLine(
  h: Handler,
  passesOn: boolean,
  body: readonly string[],
  pad: string,
): string[] {
  const { type, orNull } = boundUser(h, passesOn);
  if (orNull === "" || !names(body, "currentUser")) return currentUserLine(body, pad);
  return [`${pad}const currentUser = (${WORK}.caller.user${orNull}) as ${type};`];
}

// --- Extern handler (bodyless) — scaffold-once user impl file --------------
// An `extern` commandHandler / queryHandler has NO DSL body: the route
// still wires up identically (metadata + param coercion), but instead of a
// rendered workflow body it calls a scaffold-once, user-owned impl module the
// user fills in.  The impl path/name is DETERMINISTIC and stable forever
// (renames would orphan user code): `<context>/<kebab>-handler-impl.ts`
// exporting `<camelName>Impl`.  The types that file imports are generated beside
// it (`<kebab>-handler-contract.ts`, rewritten on every build), so the user's
// file holds no copy of anything the model decides.

/** Kebab basename of a handler impl file (`PlaceOrder` → `place-order`).  A
 *  name that already ends in `Handler` keeps one: the file adds the suffix
 *  (`ChargeInvoiceHandler` → `charge-invoice`, so `charge-invoice-handler-impl.ts`). */
export const handlerKebab = (name: string): string => {
  const stem = name.length > "Handler".length ? name.replace(/Handler$/, "") : name;
  return snake(stem).replace(/_/g, "-");
};
/** The system and deployable a route is served on. */
export interface CacheHost {
  readonly sys: SystemIR;
  readonly deployable: DeployableIR;
}

/** The request id a cached handler route reads its entry under: the bound
 *  param, or the record field the load reads. */
export function cachedIdExpr(cached: CachedHandlerRead): string {
  const param = DOMAIN_NAMES.ts.binding(cached.id.param);
  return cached.id.field === undefined
    ? param
    : `${param}.${DOMAIN_NAMES.ts.field(cached.id.field)}`;
}

/** The exported impl function name (`PlaceOrder` → `placeOrderImpl`). */
export const externImplFn = (name: string): string => `${DOMAIN_NAMES.ts.stem(name)}Impl`;
/** Emitted impl file path (`out.set` key): in the handler's context. */
export const externImplFilePath = (context: string, name: string): string =>
  contextFiles(context).handlerImpl(handlerKebab(name));
/** The impl function as a reference whose import derives from its use. */
export const externImplRef = (context: string, name: string): string =>
  ref(tsNamed(handlerImplModule(context, handlerKebab(name)), externImplFn(name)));

/** What a routed handler's body answers: a read or a write (`BodyEntry`). */
export function handlerEntry(h: Handler, ctx: EnrichedBoundedContextIR): BodyEntry {
  return (ctx.queryHandlers ?? []).includes(h as QueryHandlerIR) ? "query" : "command";
}

/** The entry a handler's route is in the entry plan: the aggregate action its
 *  body is one of (a read runs in no command), else an explicit route. */
export function handlerEntryKey(
  h: Handler,
  ctx: EnrichedBoundedContextIR,
): { kind: EntryKind; owner: { handler: string; operation?: string; commandOperation?: string } } {
  const action = handlerAction(h, ctx);
  if (!action) {
    const commandOperation = commandedOperation(h, ctx);
    return {
      kind: "explicitRoute",
      owner: { handler: h.name, ...(commandOperation ? { commandOperation } : {}) },
    };
  }
  return {
    kind: action.kind,
    owner: {
      handler: h.name,
      ...("operation" in action ? { operation: action.operation.name } : {}),
    },
  };
}

/** Whether `h` answers a page: a route alone reads one, so its entry is
 *  `page<Record>` and the bus has none for it. */
export const answersPage = (h: Handler): boolean => !!h.returnType && !!pagedReturn(h.returnType);

/** Whether an entry of the context's dispatch module runs `h`: it is the one catcher
 *  of its record. */
export const hasDispatchEntry = (h: Handler, ctx: EnrichedBoundedContextIR): boolean =>
  dispatchedRecord(ctx, h.name) !== undefined;
