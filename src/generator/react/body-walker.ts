// React entry to the shared markup walker.
//
// The walker core (walk dispatch, primitive emitters, WalkContext)
// lives in `src/generator/_walker/walker-core.ts` and is shared with
// the Svelte frontend; this module re-exports its full surface so
// react-side consumers (page-shell, pages-emitter, frames-emitter,
// tests) keep their import path, and adds the TSX-flavoured entry
// point that threads `tsxTarget` into the walk.

import type { AggregateIR, ExprIR, ParamIR, UiApiParamIR } from "../../ir/types/loom-ir.js";
import type { LoadedPack } from "../_packs/loader.js";
import type { StateNow } from "../_walker/state-now.js";
import { type WalkResult, walkBody } from "../_walker/walker-core.js";
import {
  emptyWalkerModel,
  type WalkerModel,
  type WalkerWorkflow,
} from "../_walker/walker-model.js";
import { tsxTarget } from "./walker/tsx-target.js";

export * from "../_walker/walker-core.js";

/** Walk a page/component body and emit TSX through the shared walker
 *  core with the React target.  Signature unchanged from the
 *  pre-extraction inline walker — callers are agnostic of the split. */
export function walkBodyToTsx(
  body: ExprIR,
  pack: LoadedPack,
  paramNames: ReadonlySet<string> = new Set(),
  stateNames: ReadonlySet<string> = new Set(),
  userComponents: ReadonlyMap<string, readonly ParamIR[]> = new Map(),
  apiParams: ReadonlyArray<UiApiParamIR> = [],
  aggregatesByName: ReadonlyMap<string, AggregateIR> = new Map(),
  model: WalkerModel = emptyWalkerModel(),
  workflowsByName: ReadonlyMap<string, WalkerWorkflow> = new Map(),
  paramTypes: ReadonlyMap<string, string> = new Map(),
  pageRoutes: ReadonlyMap<string, string> = new Map(),
  /** Extern frontend function names declared on this ui. */
  externFunctions: ReadonlySet<string> = new Set(),
  /** Page/component `derived` binding names — body refs resolve to the
   *  hoisted `useMemo` const. */
  derivedNames: ReadonlySet<string> = new Set(),
  /** True when the hosting frontend deployable has `auth: ui` — enables
   *  currentUser-only operation `requires` gating on `Action(...)` buttons. */
  authUi = false,
  /** i18n key prefix (`page.<Page>` / `component.<Comp>`) — set only when the
   *  UI has extractable strings, so literal text slots emit `{t(...)}`
   *  (M-T1.11 React runtime).  Omitted → raw text (byte-identical). */
  i18nPrefix: string | undefined = undefined,
  /** Menu-link gates by route (`navLinkGates`). */
  navGates: ReadonlyMap<string, ExprIR> = new Map(),
  /** See `WalkEnv.storeReserved`. */
  storeReserved?: ReadonlySet<string>,
  /** See `WalkEnv.awaiting`. */
  awaiting?: ReadonlyMap<string, string[]>,
  /** See `WalkEnv.visitors`. */
  visitors = false,
  /** See `WalkEnv.stateNow`. */
  stateNow?: StateNow,
): WalkResult {
  return walkBody(
    body,
    tsxTarget,
    pack,
    paramNames,
    stateNames,
    userComponents,
    apiParams,
    aggregatesByName,
    model,
    workflowsByName,
    paramTypes,
    pageRoutes,
    externFunctions,
    derivedNames,
    authUi,
    i18nPrefix,
    undefined,
    undefined,
    navGates,
    storeReserved,
    awaiting,
    visitors,
    stateNow,
  );
}
