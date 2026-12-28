// The node spelling of the `Codec` fact (src/generator/typescript/codec-spelling.ts):
// each spelling pinned to the exact text the emitters produced before the
// fact existed, so moving them onto it was byte-identical, plus the
// equivalence of the money regex to the fact's grammar.

import { describe, expect, it } from "vitest";
import { spellMarkers } from "../../../src/generator/_imports/symbol.js";
import {
  drizzleIdColumn,
  drizzleScalarColumn,
  mikroScalar,
  TS_MONEY_GRAMMAR,
  tsEnvelopeInstant,
  tsInstantWire,
  tsIntegerRange,
  tsLineageValue,
  tsLongRange,
  tsMoneyColumnLabel,
  tsMoneyIntegerDigits,
} from "../../../src/generator/typescript/codec-spelling.js";
import { moneyWire } from "../../../src/ir/enrich/codec.js";
import type { PrimitiveName, TypeIR } from "../../../src/ir/types/loom-ir.js";

const prim = (name: PrimitiveName) => ({ kind: "primitive", name }) as const;

describe("drizzle columns", () => {
  it("spells each scalar column as the schema emitter always has", () => {
    expect(spellMarkers(drizzleScalarColumn(prim("int"), "n"))).toBe('integer("n")');
    expect(spellMarkers(drizzleScalarColumn(prim("long"), "n"))).toBe(
      'bigint("n", { mode: "bigint" })',
    );
    expect(spellMarkers(drizzleScalarColumn(prim("decimal"), "n"))).toBe('numeric("n")');
    expect(spellMarkers(drizzleScalarColumn(prim("money"), "n"))).toBe(
      'numeric("n", { precision: 19, scale: 4 })',
    );
    expect(spellMarkers(drizzleScalarColumn(prim("string"), "n"))).toBe('text("n")');
    expect(spellMarkers(drizzleScalarColumn(prim("bool"), "n"))).toBe('boolean("n")');
    expect(spellMarkers(drizzleScalarColumn(prim("date"), "n"))).toBe(
      'date("n", { mode: "string" })',
    );
    expect(spellMarkers(drizzleScalarColumn(prim("datetime"), "n"))).toBe(
      'timestamp("n", { withTimezone: true })',
    );
    expect(spellMarkers(drizzleScalarColumn(prim("guid"), "n"))).toBe('uuid("n")');
    expect(spellMarkers(drizzleScalarColumn(prim("json"), "n"))).toBe('jsonb("n")');
    expect(spellMarkers(drizzleScalarColumn(prim("File"), "n"))).toBe('jsonb("n")');
  });

  it("spells an id column as the guid's uuid", () => {
    expect(spellMarkers(drizzleIdColumn("id"))).toBe('uuid("id")');
  });
});

describe("MikroORM scalars", () => {
  it("maps each scalar as the entity emitter always has", () => {
    expect(mikroScalar(prim("int"))).toEqual({ mikro: "integer", ts: "number" });
    expect(mikroScalar(prim("long"))).toEqual({ mikro: "bigint", ts: "bigint" });
    expect(mikroScalar(prim("decimal"))).toEqual({
      mikro: "decimal",
      ts: "string",
      columnType: "numeric",
    });
    expect(mikroScalar(prim("money"))).toEqual({
      mikro: "decimal",
      ts: "string",
      columnType: "numeric(19,4)",
    });
    expect(mikroScalar(prim("bool"))).toEqual({ mikro: "boolean", ts: "boolean" });
    expect(mikroScalar(prim("date"))).toEqual({ mikro: "date", ts: "string" });
    expect(mikroScalar(prim("datetime"))).toEqual({ mikro: "datetime", ts: "Date" });
    expect(mikroScalar(prim("guid"))).toEqual({ mikro: "uuid", ts: "string" });
    expect(mikroScalar(prim("json"))).toEqual({ mikro: "json", ts: "unknown" });
    expect(mikroScalar(prim("string"))).toEqual({ mikro: "string", ts: "string" });
    expect(mikroScalar(prim("File"))).toEqual({ mikro: "json", ts: "unknown" });
  });
});

describe("wire spellings", () => {
  it("trims only the all-zero millisecond group off a datetime (RS-38)", () => {
    const expr = tsInstantWire("d");
    expect(expr).toBe('d.toISOString().replace(/\\.000Z$/, "Z")');
    const fn = new Function("d", `return ${expr};`) as (d: Date) => string;
    expect(fn(new Date("2024-03-01T10:20:30.000Z"))).toBe("2024-03-01T10:20:30Z");
    expect(fn(new Date("2024-03-01T10:20:30.120Z"))).toBe("2024-03-01T10:20:30.120Z");
  });

  it("the money regex accepts exactly what the fact's grammar does", () => {
    // biome-ignore lint/security/noGlobalEval: evaluating the emitted regex literal is the point
    const ts = eval(TS_MONEY_GRAMMAR) as RegExp;
    const fact = new RegExp(moneyWire().grammar);
    for (const s of [
      "12",
      "-12.5",
      "0.0001",
      "12,50",
      "1e3",
      "+1",
      " 1",
      "1.",
      ".5",
      "١٢",
      "1.2.3",
    ])
      expect(ts.test(s), s).toBe(fact.test(s));
  });

  it("reads the money bounds and integer ranges off the fact", () => {
    expect(tsMoneyIntegerDigits()).toBe(15);
    expect(tsMoneyColumnLabel()).toBe("NUMERIC(19,4)");
    expect(tsIntegerRange()).toEqual({ min: -2147483648, max: 2147483647 });
    expect(tsLongRange()).toEqual({ min: "-9223372036854775808n", max: "9223372036854775807n" });
  });
});

describe("lineage values (#3527)", () => {
  const prim = (name: string): TypeIR => ({ kind: "primitive", name }) as TypeIR;

  it("writes money at the wire scale, null-guarded", () => {
    // `Decimal` is an import-binding marker here, resolved when the file is finalized.
    expect(tsLineageValue("x", prim("money"))).toMatch(
      /^\(x == null \? null : x\.toFixed\(4, [\s\S]*\.ROUND_HALF_EVEN\)\)$/,
    );
  });

  it("writes a datetime as the RS-38 instant, null-guarded (ruling 2)", () => {
    expect(tsLineageValue("x", prim("datetime"))).toBe(
      '(x == null ? null : x.toISOString().replace(/\\.000Z$/, "Z"))',
    );
    expect(tsLineageValue("x", { kind: "optional", inner: prim("datetime") } as TypeIR)).toContain(
      ".replace(",
    );
  });

  it("leaves a value whose node form is already its wire form as it is", () => {
    expect(tsLineageValue("x", prim("int"))).toBe("x");
    // Ruling 1: a node `decimal` is a JS number — the RS-24 wire number.
    expect(tsLineageValue("x", prim("decimal"))).toBe("x");
    expect(tsLineageValue("x", prim("date"))).toBe("x");
    expect(tsLineageValue("x", { kind: "array", element: prim("datetime") } as TypeIR)).toBe("x");
    expect(tsLineageValue("x", undefined)).toBe("x");
  });
});

describe("channel envelope (ruling 4)", () => {
  it("spells the envelope time as the RS-38 instant", () => {
    expect(tsEnvelopeInstant("new Date()")).toBe(
      'new Date().toISOString().replace(/\\.000Z$/, "Z")',
    );
  });
});
