// Service principals — `user Janitor { role: janitor }` and the
// `with currentUser = Janitor | cause { … }` frames that run as one.
//
// A service principal is a named non-human actor.  It is a member of every
// tenant with its declared catalogue role, implied by the declaration: no
// membership row is written, nothing is backfilled, and no tenant admin can
// remove it (owner decision Q1).  Its permissions are that role's
// grants in every frame.
//
// Its id is a pure function of the system and principal names, so it is the
// same on every boot, in every deployable and in every record that keeps a
// copy of the actor; `service:<Name>` is only its display.
//
// Emitters read this fact; none derives the id or the display itself.

import type { SystemIR, WorkflowStmtIR } from "../types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../util/walk.js";

/** One declared service principal, as the runtime carries it. */
export interface ServicePrincipalPlan {
  readonly name: string;
  /** The catalogue role it holds in every tenant. */
  readonly role: string;
  /** Its stable id (a uuid-shaped string). */
  readonly id: string;
  /** How a record names it: `service:<Name>`. */
  readonly display: string;
}

/** The system's declared service principals, in declaration order. */
export function servicePrincipals(sys: SystemIR): ServicePrincipalPlan[] {
  return (sys.servicePrincipals ?? []).map((sp) => ({
    name: sp.name,
    role: sp.role,
    id: servicePrincipalId(sys.name, sp.name),
    display: `service:${sp.name}`,
  }));
}

/** Whether any body in `sys` runs a `with currentUser = …` frame. */
export function usesWithUser(sys: SystemIR): boolean {
  for (const sd of sys.subdomains) {
    for (const ctx of sd.contexts) {
      const bodies: WorkflowStmtIR[][] = [
        ...(ctx.workflows ?? []).flatMap((wf) => [
          ...(wf.creates ?? []).map((c) => c.statements),
          ...(wf.subscriptions ?? []).map((on) => on.statements),
        ]),
        ...(ctx.commandHandlers ?? []).map((h) => h.statements),
      ];
      for (const body of bodies) {
        for (const top of body) {
          let found = false;
          walkWorkflowStmtsDeep(top, (st) => {
            if (st.kind === "with-user") found = true;
          });
          if (found) return true;
        }
      }
    }
  }
  return false;
}

/** A uuid-shaped id from the system and principal names: 128 bits of four
 *  seeded FNV-1a passes, with the version nibble set to 8 (RFC 9562's
 *  custom-format uuid).  Deterministic and dependency-free, so the browser
 *  playground derives the same id. */
export function servicePrincipalId(system: string, name: string): string {
  const input = `loom.service-principal:${system}:${name}`;
  const words = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b].map((seed) => {
    let h = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  });
  const hex = words.map((w) => w.toString(16).padStart(8, "0")).join("");
  const v = `${hex.slice(0, 12)}8${hex.slice(13, 16)}${((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)}${hex.slice(17)}`;
  return `${v.slice(0, 8)}-${v.slice(8, 12)}-${v.slice(12, 16)}-${v.slice(16, 20)}-${v.slice(20, 32)}`;
}
