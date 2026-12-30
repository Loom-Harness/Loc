// An aggregate's serializer: `<context>/<aggregate>.wire.ts`.
//
//   export function employeeWire(employee: Employee, currentUser: User | null) {
//     return wire({ …, salary: currentUser !== null && (…) ? employee.salary : null });
//   }
//
// A pure function, one expression per field of the declared response record.  An
// aggregate that masks nothing, and links no file whose address names the caller's
// tenant (`ir/plan/file-links.ts`), takes no principal, so adding its first mask
// fails `tsc` at every exit until the caller is passed.
//
// `employeeSnapshot(employee)` is the same projection with nothing masked: what the
// audit trail stores.  It is a `Snapshot`, which `answer()` refuses.

import { rowLinksFile, wireAsksCaller } from "../../ir/plan/file-links.js";
import { aggregateWireMasked } from "../../ir/plan/mask-points.js";
import type { EnrichedAggregateIR, EnrichedBoundedContextIR } from "../../ir/types/loom-ir.js";
import { responseMaskPlan } from "../../ir/util/response-wire.js";
import { lines } from "../../util/code-builder.js";
import { lowerFirst } from "../../util/naming.js";
import { ref } from "../_imports/symbol.js";
import { refType, tsNamed } from "../_imports/ts.js";
import {
  aggregateShownName,
  aggregateSnapshotName,
  aggregateWireName,
} from "./aggregate-wire-names.js";
import { readOnlyRow } from "./gates-builder.js";
import { aggregateModule, NODE_MODULES } from "./layout.js";
import {
  recordsPart,
  recordsRow,
  servedParam,
  servedPartLines,
  servedRowLines,
} from "./read-record.js";
import { rowAddressedTo, wireProjectionEntity } from "./repository-wire-builder.js";
import { TT } from "./ts-symbols.js";

const kit = (name: "wire" | "snapshot"): string => ref(tsNamed(NODE_MODULES.wire, name));

/** The masks of a part answered by itself. */
const partMaskPlan = (
  agg: EnrichedAggregateIR,
  part: EnrichedAggregateIR["parts"][number],
  ctx: EnrichedBoundedContextIR,
): ReturnType<typeof responseMaskPlan> => responseMaskPlan(ctx.payloads, part, agg.parts);

/** Whether the answer of a part by itself depends on its caller. */
export const partAsksCaller = (...of: Parameters<typeof partMaskPlan>): boolean =>
  partMaskPlan(...of) !== undefined || rowLinksFile(of[1], of[2]);

export function buildAggregateWireFile(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  /** The contained parts a body answers by themselves. */
  parts: ReadonlySet<string> = new Set(),
): string {
  const masked = aggregateWireMasked(agg);
  const plan = masked ? responseMaskPlan(ctx.payloads, agg, agg.parts) : null;
  const domain = (part: string): string => refType(tsNamed(aggregateModule(agg.name), part));
  const instance = `__${lowerFirst(agg.name)}__0`;
  const project = (withPlan: boolean): string =>
    wireProjectionEntity(agg, instance, ctx, {
      ...(withPlan && plan ? { plan } : {}),
      partType: domain,
      to: rowAddressedTo(agg, instance, ctx, "currentUser"),
    });
  const principal = `, currentUser: ${TT.User} | null`;
  const partSerializers = agg.parts
    .filter((p) => parts.has(p.name))
    .flatMap((p) => {
      const inner = partMaskPlan(agg, p, ctx);
      const part = `__${lowerFirst(p.name)}__0`;
      const project = wireProjectionEntity(p, part, ctx, {
        ...(inner ? { plan: inner } : {}),
        partType: domain,
        to: "currentUser",
      });
      return [
        "",
        `export function ${aggregateWireName(p.name)}(${part}: ${domain(p.name)}${partAsksCaller(agg, p, ctx) ? principal : ""}${recordsPart(p, agg, ctx) ? servedParam() : ""}) {`,
        ...servedPartLines(p, agg, ctx, inner, part),
        `  return ${kit("wire")}(${project});`,
        "}",
      ];
    });
  // Whatever a body holds: a loaded row, one a gated function returned, or the class.
  const root = `${instance}: ${readOnlyRow(agg, ctx)}`;
  const recorded = recordsRow(agg, ctx);
  const asks = wireAsksCaller(agg, ctx);
  const caller = asks ? principal : "";
  const body = lines(
    ...(recorded
      ? [
          "/** What the caller sees of a row, for a check that answers nothing: `answer()`",
          " *  does not take it, and nothing records it. */",
          `export function ${aggregateShownName(agg.name)}(${root}${caller}) {`,
          `  return ${project(true)};`,
          "}",
          "",
          `export function ${aggregateWireName(agg.name)}(${root}${caller}${servedParam()}) {`,
          `  const __answered = ${kit("wire")}(${aggregateShownName(agg.name)}(${instance}${asks ? ", currentUser" : ""}));`,
          ...servedRowLines(agg, ctx, instance),
          "  return __answered;",
          "}",
        ]
      : [
          `export function ${aggregateWireName(agg.name)}(${root}${caller}) {`,
          `  return ${kit("wire")}(${project(true)});`,
          "}",
        ]),
    ...(masked
      ? [
          "",
          "/** Every field in full, for the audit trail: `answer()` does not take it. */",
          `export function ${aggregateSnapshotName(agg.name)}(${root}${rowLinksFile(agg, ctx) ? principal : ""}) {`,
          `  return ${kit("snapshot")}(${project(false)});`,
          "}",
        ]
      : []),
    ...partSerializers,
    "",
  );
  return lines("// Auto-generated.  Do not edit by hand.", "", body);
}
