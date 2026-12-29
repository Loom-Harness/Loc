// The names a deployable gives two declarations of one name
// (`src/ir/plan/shared-names.ts`): what a frozen target cannot give, and what
// nobody can, because the prefixed name is declared too.

import { diagMessage } from "../../../diagnostics/messages.js";
import { frozenUiTarget } from "../../../platform/frozen-ui.js";
import { factsFor } from "../../../platform/metadata.js";
import { sharedNames } from "../../plan/shared-names.js";
import type { DeclaredSystemIR, DeployableIR, SystemIR } from "../../types/loom-ir.js";
import type { NamedDecl } from "../../util/renamed-declarations.js";
import { deployableView, tenanciesServedBy } from "../../util/tenancy-view.js";
import type { LoomDiagnostic } from "./diagnostic.js";
import type { ConstructUse } from "./target-capability-checks.js";
import { mountedUis } from "./ui-framework-checks.js";

const spell = (d: NamedDecl): string => `${d.context}.${d.name}`;

export function validateSharedNames(sys: DeclaredSystemIR, diags: LoomDiagnostic[]): void {
  const reported = new Set<string>();
  for (const d of sys.deployables) {
    // `loom.tenancy-deployable-several` refuses it, and it has no one view.
    if (tenanciesServedBy(sys, d).length > 1) continue;
    const frozen =
      factsFor(d.platform)?.frozen === true ||
      mountedUis(sys, d).some(({ fw }) => frozenUiTarget(fw, d) !== undefined);
    if (frozen) continue;
    for (const { decl, name, taken } of sharedNames(deployableView(sys, d), d).refused) {
      const id = `${spell(decl)} ${spell(taken)}`;
      if (reported.has(id)) continue;
      reported.add(id);
      diags.push({
        severity: "error",
        code: "loom.foreign-name-clash",
        message: diagMessage("loom.foreign-name-clash#prefixed", {
          deployable: d.name,
          decl: spell(decl),
          given: name,
          taken: spell(taken),
        }),
        source: `${sys.name}/${d.name}`,
        origin: d.origin,
      });
    }
  }
}

/** The declarations `d` would have to rename.  An id counts where the context
 *  that refers to it has an aggregate of that name itself: two id types of one
 *  name are one brand on a frozen target, and nothing reads the difference. */
export function sharedNameUses(sys: SystemIR, d: DeployableIR): ConstructUse[] {
  const names = sharedNames(sys, d);
  const own = new Set(
    sys.subdomains
      .flatMap((s) => s.contexts)
      .filter((c) => d.contextNames.includes(c.name))
      .flatMap((c) => c.aggregates.flatMap((a) => [a, ...a.parts]).map((x) => x.name)),
  );
  const ids = [...names.ids.keys()].filter((key) => own.has(key.slice(key.indexOf(".") + 1)));
  return [...new Set([...names.values.keys(), ...ids, ...names.events.keys()])].map((key) => ({
    what: `'${key}'`,
    source: `${sys.name}/${d.name}`,
    origin: d.origin,
  }));
}
