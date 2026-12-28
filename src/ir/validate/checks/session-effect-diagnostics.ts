// What `signOut()` and `signIn()` are refused for, one site per code.

import { diagMessage } from "../../../diagnostics/messages.js";
import type { SessionEffect } from "../../util/session-effects.js";
import type { LoomDiagnostic } from "./diagnostic.js";

/** The effect stands outside an `action` body. */
export function refuseEffectPosition(
  diags: LoomDiagnostic[],
  effect: SessionEffect,
  where: string,
): void {
  if (effect === "signOut") {
    diags.push({
      severity: "error",
      code: "loom.action-sign-out",
      message: diagMessage("loom.action-sign-out#position", { where }),
      source: where,
    });
  } else {
    diags.push({
      severity: "error",
      code: "loom.action-sign-in",
      message: diagMessage("loom.action-sign-in#position", { where }),
      source: where,
    });
  }
}

/** The effect is called with arguments. */
export function refuseEffectArgs(
  diags: LoomDiagnostic[],
  effect: SessionEffect,
  where: string,
  count: number,
): void {
  if (effect === "signOut") {
    diags.push({
      severity: "error",
      code: "loom.action-sign-out",
      message: diagMessage("loom.action-sign-out#args", { where, count }),
      source: where,
    });
  } else {
    diags.push({
      severity: "error",
      code: "loom.action-sign-in",
      message: diagMessage("loom.action-sign-in#args", { where, count }),
      source: where,
    });
  }
}

/** The ui is mounted by a deployable without `auth: ui`. */
export function refuseEffectWithoutAuth(
  diags: LoomDiagnostic[],
  effect: SessionEffect,
  where: string,
  uiName: string,
  dName: string,
): void {
  if (effect === "signOut") {
    diags.push({
      severity: "error",
      code: "loom.action-sign-out",
      message: diagMessage("loom.action-sign-out#no-auth", { where, uiName, dName }),
      source: `${uiName}/${where}`,
    });
  } else {
    diags.push({
      severity: "error",
      code: "loom.action-sign-in",
      message: diagMessage("loom.action-sign-in#no-auth", { where, uiName, dName }),
      source: `${uiName}/${where}`,
    });
  }
}
