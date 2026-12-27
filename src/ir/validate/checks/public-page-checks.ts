// `loom.current-user-may-be-absent` — a read of `currentUser` that nothing
// tested, where a visitor who is not signed in can be on screen: a public page
// (`requires true` under `auth: ui`), a component it renders, or a frame or
// sub-frame around it (`visitorReach`, `src/ir/plan/public-pages.ts`).

import { diagMessage } from "../../../diagnostics/messages.js";
import { type VisitorReach, visitorReach } from "../../plan/public-pages.js";
import type { ComponentIR, DeclaredSystemIR, PageIR, UiIR } from "../../types/loom-ir.js";
import type { OriginRef } from "../../types/origin.js";
import { allHostBodies } from "../../util/bodies.js";
import {
  untestedPrincipalReads,
  untestedPrincipalReadsInStmts,
} from "../../util/principal-presence.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import { mountedUis } from "./ui-framework-checks.js";

export function validatePublicPages(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const seen = new Set<UiIR>();
  for (const d of sys.deployables) {
    if (!d.auth?.ui) continue;
    for (const { ui } of mountedUis(sys, d)) {
      if (seen.has(ui)) continue;
      seen.add(ui);
      const reach = visitorReach(ui);
      if (reach.pages.size > 0) checkUi(ui, reach, diags);
    }
  }
}

function checkUi(ui: UiIR, reach: VisitorReach, diags: LoomDiagnostic[]): void {
  const report = (where: string, page: string, origin?: OriginRef): void => {
    diags.push({
      severity: "error",
      code: "loom.current-user-may-be-absent",
      message: diagMessage("loom.current-user-may-be-absent", { where, page }),
      source: `${ui.name}/${where}`,
      origin,
    });
  };
  for (const page of reach.pages) {
    if (readsUntested(page)) report(`page '${page.name}'`, page.name, page.origin);
  }
  for (const c of ui.components) {
    const page = reach.components.get(c.name);
    if (page !== undefined && readsUntested(c)) {
      report(`component '${c.name}'`, page, c.origin);
    }
  }
  const inArea = (area: readonly string[]): string =>
    area.length === 0 ? "" : ` of area '${area.join(".")}'`;
  for (const f of ui.frames ?? []) {
    const page = reach.frames.get(f.area.join("_"));
    if (page !== undefined && untestedPrincipalReads(f.markup).length > 0) {
      report(`the frame${inArea(f.area)}`, page);
    }
  }
  for (const s of ui.subframes ?? []) {
    const page = reach.subframes.get(s.area.join("_"));
    if (page !== undefined && untestedPrincipalReads(s.markup).length > 0) {
      report(`the subframe${inArea(s.area)}`, page);
    }
  }
}

function readsUntested(host: PageIR | ComponentIR): boolean {
  let hit = false;
  allHostBodies(host, (b) => {
    if (b.form === "expr") hit ||= untestedPrincipalReads(b.expr).length > 0;
    if (b.form === "stmts") hit ||= untestedPrincipalReadsInStmts(b.stmts).length > 0;
  });
  return hit;
}
