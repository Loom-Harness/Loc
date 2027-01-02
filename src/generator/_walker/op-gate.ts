// The `can_<op>` probe of a `when`-gated operation trigger, shared by every
// walker primitive that renders one (`Modal { OperationForm }`, a bare
// `OperationForm`, `Action`).

import { gateForVisitors } from "../../ir/plan/public-pages.js";
import { upperFirst } from "../../util/naming.js";
import { tryRenderGate } from "../_frontend/gate-expr.js";
import { opGateReasonName } from "./i18n-chrome.js";
import { localizedPageChromeValue } from "./i18n-emit.js";
import { isReferencePair } from "./reference-pair.js";
import type { OpGateState, WalkContext } from "./walker-core.js";
import type { WalkerOperation } from "./walker-model.js";

/** The `can_<op>` probe wiring for a `when`-gated operation trigger, or
 *  undefined for an ungated op (no probe query, byte-identical output).  Every
 *  backend serves `GET /{id}/can_<op>` → `{ allowed }` for exactly the ops that
 *  carry `when` (`api-surface.ts`'s `gateProbe`); the trigger disables while it
 *  answers false instead of opening a dialog whose submit can only 409.
 *  The caller registers the probe hook's import the way it registers the
 *  mutation hook's (an `addImport`, or a hoisted `actionMutations` entry). */
export function opGateFor(
  ctx: WalkContext,
  _agg: { readonly name: string },
  op: WalkerOperation,
  local = `can${upperFirst(op.name)}`,
): OpGateState | undefined {
  if (!op.gated) return undefined;
  const hook = `useCan${op.baseName}`;
  return {
    local,
    hook,
    disabledExpr: ctx.target.renderOpGateDisabled?.(local) ?? `${local}.data?.allowed === false`,
    reasonExpr: localizedPageChromeValue(ctx, opGateReasonName(ctx.pack.manifest.sentenceChrome)),
  };
}

/** The client-side spelling of an operation's `requires` gate for a trigger
 *  rendered on an `auth: ui` frontend, or null when the trigger stays visible.
 *
 *  The action-level mirror of a page's `requires` guard: when EVERY `requires`
 *  predicate on the op reads only `currentUser`, the verified session claims
 *  decide it in the browser, so a principal the backend would answer 403 does
 *  not see the button at all.  An op with no `requires`, or one whose gate
 *  reads `this.<field>` or a param (`tryRenderGate` returns null — not
 *  client-evaluable), keeps its trigger; the backend still enforces every gate.
 *  A gate that reads `currentUser.isSystem` is decided on the reference pair only.
 *  Sets `ctx.usesCurrentUser` so the page shell binds `currentUser`.
 *
 *  Shared by `Action` and the `Modal { OperationForm }` trigger on the JS
 *  targets; Feliz, Flutter and HEEx spell the same predicate in their own
 *  language (`opActionGate` / `gateActionButton`). */
export function opRequiresClientGate(
  op: Pick<WalkerOperation, "clientGates" | "personGates">,
  ctx: WalkContext,
): string | null {
  if (!ctx.authUi) return null;
  const gates = op.clientGates ?? (isReferencePair(ctx) ? op.personGates : undefined) ?? [];
  if (gates.length === 0) return null;
  const parts = gates.map((g) =>
    tryRenderGate(ctx.visitors ? gateForVisitors(g) : g, "currentUser"),
  );
  if (!parts.every((p) => p !== null)) return null;
  ctx.usesCurrentUser = true;
  return parts.map((p) => `(${p})`).join(" && ");
}

/** The condition under which the trigger of `op` is shown, or null when it always
 *  is: what the operation's own gates ask of the session, and, on the reference
 *  pair, that the loaded `record` answers every masked field the operation always
 *  writes.  A field answered `null` is one this caller may not read, so every
 *  submit would be a 403. */
export function opTriggerShown(
  op: Pick<WalkerOperation, "clientGates" | "personGates" | "maskedWrites">,
  record: string | undefined,
  ctx: WalkContext,
): string | null {
  const own = opRequiresClientGate(op, ctx);
  const readable =
    record !== undefined && isReferencePair(ctx)
      ? (op.maskedWrites ?? []).map((f) => `${record}?.${f} !== null`)
      : [];
  return own === null && readable.length === 0
    ? null
    : [own, ...readable].filter(Boolean).join(" && ");
}
