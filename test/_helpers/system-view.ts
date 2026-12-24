import type {
  DeclaredSystemIR,
  EnrichedDeclaredSystemIR,
  EnrichedSystemIR,
  SystemIR,
} from "../../src/ir/types/loom-ir.js";
import { deployableView, onlyTenancyView, tenancyViews } from "../../src/ir/util/tenancy-view.js";

/** The model's one system, as its one tenancy sees it: what every emitter and
 *  plan fact takes.  Throws on a system with several tenancies; a test of one
 *  picks a view itself (`src/ir/util/tenancy-view.ts`). */
export function theSystem(loom: { systems: EnrichedDeclaredSystemIR[] }): EnrichedSystemIR;
export function theSystem(loom: { systems: DeclaredSystemIR[] }): SystemIR;
export function theSystem(loom: { systems: DeclaredSystemIR[] }): SystemIR {
  const sys = loom.systems[0];
  if (!sys) throw new Error("the model declares no system");
  return onlyTenancyView(sys, "a test");
}

/** Every system of the model as each of its tenancies sees it, each view with the
 *  deployables generated from it, so a walk over views and their deployables
 *  meets every deployable once. */
export function systemsOf(loom: { systems: EnrichedDeclaredSystemIR[] }): EnrichedSystemIR[];
export function systemsOf(loom: { systems: DeclaredSystemIR[] }): SystemIR[];
export function systemsOf(loom: { systems: DeclaredSystemIR[] }): SystemIR[] {
  return loom.systems.flatMap((sys) =>
    tenancyViews(sys).map((view) => ({
      ...view,
      deployables: view.deployables.filter(
        (d) => deployableView(sys, d).tenancy?.registryName === view.tenancy?.registryName,
      ),
    })),
  );
}
