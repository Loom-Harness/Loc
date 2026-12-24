// An aggregate's serializer: `<context>/<aggregate>.wire.ts`.
//
//   export function employeeWire(employee: Employee, currentUser: User | null) {
//     return wire({ …, salary: currentUser !== null && (…) ? employee.salary : null });
//   }
//
// A pure function, one expression per field of the declared response record.  An
// aggregate that masks nothing takes no principal, so adding its first mask
// fails `tsc` at every exit until the caller is passed.
//
// `employeeSnapshot(employee)` is the same projection with nothing masked: what the
// audit trail stores.  It is a `Snapshot`, which `answer()` refuses.

import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { responseMaskPlan } from "../../ir/util/response-wire.js";
import { lines } from "../../util/code-builder.js";
import { lowerFirst } from "../../util/naming.js";
import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { aggregateSnapshotName, aggregateWireName } from "./aggregate-wire-names.js";
import { aggregateModule, NODE_MODULES } from "./layout.js";
import { wireProjectionEntity } from "./repository-wire-builder.js";
import { TT } from "./ts-symbols.js";

const kit = (name: "wire" | "snapshot"): string => ref(tsNamed(NODE_MODULES.wire, name));

export function buildAggregateWireFile(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
): string {
  const masked = aggregateWireMasked(agg);
  const plan = masked ? responseMaskPlan(ctx.payloads, agg, agg.parts) : null;
  // Written by hand, not through `ref`: an aggregate can be called `User`, and the
  // finalizer aliases a derived import (the principal's type) around a hand one.
  const classes = new Set([agg.name]);
  const domain = (name: string): string => {
    classes.add(name);
    return name;
  };
  const instance = `__${lowerFirst(agg.name)}__0`;
  const project = (withPlan: boolean): string =>
    wireProjectionEntity(agg, instance, ctx, {
      ...(withPlan && plan ? { plan } : {}),
      partType: domain,
    });
  const root = `${instance}: ${domain(agg.name)}`;
  const body = lines(
    `export function ${aggregateWireName(agg.name)}(${root}${masked ? `, currentUser: ${TT.User} | null` : ""}) {`,
    `  return ${kit("wire")}(${project(true)});`,
    "}",
    ...(masked
      ? [
          "",
          "/** Every field in full, for the audit trail: `answer()` does not take it. */",
          `export function ${aggregateSnapshotName(agg.name)}(${root}) {`,
          `  return ${kit("snapshot")}(${project(false)});`,
          "}",
        ]
      : []),
    "",
  );
  return lines(
    "// Auto-generated.  Do not edit by hand.",
    `import type { ${[...classes].join(", ")} } from "${aggregateModule(agg.name)}";`,
    "",
    body,
  );
}
