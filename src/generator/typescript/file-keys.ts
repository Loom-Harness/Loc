// Where an aggregate keeps its `File` keys: the paths of its wire shape that end
// in one, for the mask and the attach check, and the first line of the save that
// asks the file store whether the writer may take a new key
// (`host/files.store.ts`).

import type {
  EnrichedAggregateIR,
  EnrichedBoundedContextIR,
  FieldIR,
  TypeIR,
} from "../../ir/types/loom-ir.js";
import { typeIsFile } from "../../ir/util/file-field.js";
import { T } from "./ts-symbols.js";

/** One member on the way to a `File`; `many` when it holds a list. */
export interface FileStep {
  readonly name: string;
  readonly many: boolean;
}
export type FilePath = readonly FileStep[];

/** The ways to a `File` inside a value of type `t`: whether the value itself is
 *  a list, and the members below it (none when the value is the file). */
export function filesInType(
  t: TypeIR,
  ctx: EnrichedBoundedContextIR,
  open: readonly string[] = [],
): { many: boolean; below: FilePath }[] {
  if (t.kind === "optional") return filesInType(t.inner, ctx, open);
  if (t.kind === "array") {
    return filesInType(t.element, ctx, open).map((f) => ({ ...f, many: true }));
  }
  if (typeIsFile(t)) return [{ many: false, below: [] }];
  if (t.kind !== "valueobject" || open.includes(t.name)) return [];
  const vo = [...ctx.valueObjects, ...(ctx.siblingValueObjects ?? [])].find(
    (v) => v.name === t.name,
  );
  return filesInFields(vo?.fields ?? [], ctx, [...open, t.name]).map((below) => ({
    many: false,
    below,
  }));
}

export function filesInFields(
  fields: readonly FieldIR[],
  ctx: EnrichedBoundedContextIR,
  open: readonly string[] = [],
): FilePath[] {
  return fields.flatMap((f) =>
    filesInType(f.type, ctx, open).map(({ many, below }) => [{ name: f.name, many }, ...below]),
  );
}

/** Every `File` in the parts `owner` contains, at any depth. */
export function filesInParts(
  agg: EnrichedAggregateIR,
  owner: Pick<EnrichedAggregateIR, "contains">,
  ctx: EnrichedBoundedContextIR,
  open: readonly string[] = [],
): FilePath[] {
  return owner.contains.flatMap((c) => {
    const part = agg.parts.find((p) => p.name === c.partName);
    if (!part || open.includes(part.name)) return [];
    const step = { name: c.name, many: c.collection };
    return [
      ...filesInFields(part.fields, ctx),
      ...filesInParts(agg, part, ctx, [...open, part.name]),
    ].map((below) => [step, ...below]);
  });
}

/** Every `File` an aggregate holds: in its fields, their value objects and its
 *  contained parts. */
export function filePaths(agg: EnrichedAggregateIR, ctx: EnrichedBoundedContextIR): FilePath[] {
  return [...filesInFields(agg.fields, ctx), ...filesInParts(agg, agg, ctx)];
}

/** The paths as the emitted module holds them. */
export const memberNames = (paths: readonly FilePath[]): string[][] =>
  paths.map((p) => p.map((s) => s.name));

/** The first statement of the `save` of an aggregate holding a `File`: a key the
 *  stored row does not hold must be one the writer may read.  It runs before
 *  anything is written or any event is pulled. */
export function attachCheckLines(
  agg: EnrichedAggregateIR,
  ctx: EnrichedBoundedContextIR,
  handle: "this.db" | "this.em",
): string[] {
  const paths = filePaths(agg, ctx);
  if (paths.length === 0) return [];
  return [
    `    await ${T.assertAttachable}(${JSON.stringify(memberNames(paths))}, this.toWire(aggregate), async () => {`,
    "      const stored = await this.findById(aggregate.id);",
    "      return stored ? this.toWire(stored) : null;",
    `    }, ${handle}, this.events);`,
  ];
}
