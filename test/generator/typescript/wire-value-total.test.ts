// `wireProjectionValue` writes every serialized field.  A type it has no wire
// form for must stop generation: answering the value as it is held in memory
// would send a domain object from inside a serializer, where the type of the
// result no longer shows it.
import { describe, expect, it } from "vitest";
import { wireProjectionValue } from "../../../src/generator/typescript/repository-wire-builder.js";
import type { BoundedContextIR, TypeIR } from "../../../src/ir/types/loom-ir.js";

const ctx = { aggregates: [], valueObjects: [], enums: [] } as unknown as BoundedContextIR;
const string: TypeIR = { kind: "primitive", name: "string" };

describe("wireProjectionValue", () => {
  it("refuses what has no wire form of its own", () => {
    for (const t of [
      { kind: "valueobject", name: "Elsewhere" },
      { kind: "entity", name: "Order", declKind: "aggregate" },
      { kind: "union", variants: [string] },
      { kind: "genericInstance", ctor: "paged", arg: string },
      { kind: "none" },
      { kind: "slot" },
      { kind: "action" },
    ] as TypeIR[]) {
      const inList: TypeIR = { kind: "array", element: { kind: "optional", inner: t } };
      expect(() => wireProjectionValue("v", t, ctx, false, "currentUser"), t.kind).toThrow(
        /cannot write/,
      );
      expect(() => wireProjectionValue("v", inList, ctx, false, "currentUser"), t.kind).toThrow(
        /cannot write/,
      );
    }
  });
});
