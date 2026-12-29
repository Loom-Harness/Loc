// The React toasts a page raises — `src/lib/toast.ts` (the `toast(<msg>)` page
// effect) and `src/lib/refusal-toast.ts` (a refused delete or action button).
//
// A live design pack mounts one toaster at the app root and ships the
// `realtime-toast` micro-template that calls it, so both modules call that same
// toaster: an author's toast, a refusal, a form's success and a live event stack
// in one place, in the theme.  A frozen pack, and a pack whose toast needs a
// hook inside a component (`realtime-toast-setup`), keep the self-mounting DOM
// element (`_frontend/toast-effect.ts`, `_frontend/refusal-toast.ts`).

import { toastImports } from "../_frontend/realtime.js";
import { REFUSAL_TOAST_PATH, refusalToastTs } from "../_frontend/refusal-toast.js";
import { REFUSAL_TOAST_TESTID } from "../_frontend/submit-failure.js";
import { DOM_TOAST_SOURCE } from "../_frontend/toast-effect.js";
import { finalizeFrontendModule } from "../_frontend/ts-frontend-symbols.js";
import { ref } from "../_imports/symbol.js";
import { tsImportSlot, tsNamed } from "../_imports/ts.js";
import type { LoadedPack } from "../_packs/loader.js";

export { uiUsesToastEffect, usesToastEffect } from "../_frontend/toast-effect.js";

/** The emitted module's path inside the generated project. */
export const REACT_LIB_TOAST_PATH = "src/lib/toast.ts";

const CREATE_ELEMENT = ref(tsNamed("react", "createElement"));

/** Whether a module outside any component can call the pack's toaster. */
function callsPackToaster(pack: LoadedPack): boolean {
  return pack.templates.has("realtime-toast") && !pack.templates.has("realtime-toast-setup");
}

/** `src/lib/toast.ts` — the generated project's toast effect. */
export function reactLibToast(pack: LoadedPack, live: boolean): string {
  if (!live || !callsPackToaster(pack)) return DOM_TOAST_SOURCE;
  const message = `${CREATE_ELEMENT}("span", { "data-testid": "app-toast" }, String(message))`;
  return finalizeFrontendModule(
    `// Auto-generated.  Do not edit by hand.
${tsImportSlot("react")}
${toastImports(pack).join("\n")}

/** Show a transient message.  The page-language \`toast(<expr>)\` effect — in an
 *  \`action\` body or an \`Action { …, then: … }\` slot — lowers to this call. */
export function toast(message: unknown): void {
  ${pack.render("realtime-toast", { message }).trim()}
}
`,
    REACT_LIB_TOAST_PATH,
  );
}

/** `src/lib/refusal-toast.ts` — a refused button's message. */
export function reactRefusalToast(pack: LoadedPack, live: boolean): string {
  const classifier = "./apply-server-errors";
  if (!live || !callsPackToaster(pack)) return refusalToastTs(classifier);
  const message = `${CREATE_ELEMENT}("span", { role: "alert", "data-testid": ${JSON.stringify(REFUSAL_TOAST_TESTID)} }, message)`;
  const module = refusalToastTs(classifier, {
    imports: [tsImportSlot("react"), ...toastImports(pack)],
    show: pack.render("realtime-toast", { message, refusal: true }).trim(),
  });
  return finalizeFrontendModule(module, REFUSAL_TOAST_PATH);
}
