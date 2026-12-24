// What the functions of an aggregate's serializer module (`aggregate-wire.ts`)
// are called, and the references that import them.

import { ref } from "../_imports/symbol.js";
import { tsNamed } from "../_imports/ts.js";
import { DOMAIN_NAMES } from "../_symbols/plan.js";
import { aggregateWireModule } from "./layout.js";

/** `employeeWire`. */
export const aggregateWireName = (agg: string): string => `${DOMAIN_NAMES.ts.stem(agg)}Wire`;
/** `employeeSnapshot`. */
export const aggregateSnapshotName = (agg: string): string =>
  `${DOMAIN_NAMES.ts.stem(agg)}Snapshot`;

/** `employeeShown`: what the caller sees of an observed row, unmarked and
 *  unrecorded, for a check that answers nothing. */
export const aggregateShownName = (agg: string): string => `${DOMAIN_NAMES.ts.stem(agg)}Shown`;

/** A reference to one of the functions above, importing it from its module. */
export const aggregateWireRef = (agg: string): string =>
  ref(tsNamed(aggregateWireModule(agg), aggregateWireName(agg)));
/** A reference to the serializer of `part`, which the module of the aggregate
 *  that contains it declares. */
export const partWireRef = (agg: string, part: string): string =>
  ref(tsNamed(aggregateWireModule(agg), aggregateWireName(part)));
export const aggregateSnapshotRef = (agg: string): string =>
  ref(tsNamed(aggregateWireModule(agg), aggregateSnapshotName(agg)));
export const aggregateShownRef = (agg: string): string =>
  ref(tsNamed(aggregateWireModule(agg), aggregateShownName(agg)));
