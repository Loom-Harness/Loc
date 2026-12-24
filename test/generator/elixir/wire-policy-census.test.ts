// The Phoenix backend takes every wire refusal from ONE IR fact — the
// `wirePolicy` table (`src/ir/util/wire-policy.ts`): status, title, fixed
// detail or sentence, field message, ingress JSON type.  Twin of the node
// census (`test/generator/hono/wire-policy-census.test.ts`).
//
// Ingress consistency: the controller-edge guard checks exactly the JSON
// type `ingressFor` names for each wire primitive, because Ecto's `cast/3`
// would coerce across JSON types.
//
// That no emitter picks a refusal itself is held by the frozen-emitter lock
// (`test/system/frozen-emitter-census.test.ts`).

import { describe, expect, it } from "vitest";
import { strictIngressFields } from "../../../src/generator/elixir/wire-policy-ex.js";
import type { TypeIR } from "../../../src/ir/types/loom-ir.js";
import type { WirePrimitive } from "../../../src/ir/types/wire-types.js";
import { ingressFor } from "../../../src/ir/util/wire-policy.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

describe("elixir wire-policy census — ingress", () => {
  const prim = (name: WirePrimitive): TypeIR => ({ kind: "primitive", name }) as TypeIR;
  const check = (name: WirePrimitive) => strictIngressFields([{ name: "f", type: prim(name) }]);

  // The primitives whose Ecto cast is laxer than the fact: a number cast from
  // text (`int`/`long`/`decimal`), a `:decimal` cast from a JSON number
  // (`money`), a boolean cast from `"true"` / `1` (`bool`).
  it.each([
    "int",
    "long",
    "decimal",
    "money",
    "bool",
  ] as const)("a %s request field is guarded to exactly the fact's JSON type", (p) => {
    expect(check(p)).toEqual([{ key: "f", json: ingressFor(p).json }]);
  });

  it("names the JSON types the fact does: numbers are numbers, money is a string", () => {
    expect(ingressFor("int").json).toBe("number");
    expect(ingressFor("decimal").json).toBe("number");
    expect(ingressFor("money").json).toBe("string");
    expect(ingressFor("bool").json).toBe("boolean");
  });

  it.each([
    "string",
    "datetime",
    "date",
    "guid",
    "json",
  ] as const)("a %s field needs no raw-value guard (Ecto already refuses other JSON types)", (p) => {
    expect(check(p)).toEqual([]);
  });

  it("skips a collection and an optional's null", () => {
    expect(
      strictIngressFields([{ name: "f", type: { kind: "array", element: prim("int") } as TypeIR }]),
    ).toEqual([]);
  });
});

describe("elixir wire-policy census — emitted guard", () => {
  const SYSTEM = `system Strict {
  subdomain S {
    context C has handlers {
      aggregate Product is optimisticallyConcurrent, has crud {
        name: string
        price: money
        qty: int
        weight: decimal
        active: bool
        operation restock(n: int) { qty := qty + n }
      }
    }
  }
  api A has routes(of: S)
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable d { platform: elixir design: coreComponents contexts: [C] dataSources: [st] serves: A port: 4000 }
}`;
  let files: Map<string, string> | undefined;
  const emitted = async (suffix: string): Promise<string> => {
    files ??= await generateSystemFiles(SYSTEM);
    for (const [p, c] of files) if (p.endsWith(suffix)) return c;
    throw new Error(`${suffix} not emitted`);
  };

  it("the controller checks each lax-cast key against its fact JSON type, before the action", async () => {
    const c = await emitted("/product_controller.ex");
    expect(c).toContain(
      "@strict_params %{create: ~w(price:string qty:number weight:number active:boolean)",
    );
    expect(c).toContain("restock: ~w(n:number)");
    expect(c).toContain("plug :require_wire_types when action in [:create, :restock, :update]");
  });

  it("ProblemDetails carries one guard clause per JSON type the fact names", async () => {
    const p = await emitted("/problem_details.ex");
    for (const json of ["number", "string", "boolean"])
      expect(p).toContain(`defp json_type_ok?("${json}", v)`);
    expect(p).toContain("def type_mismatches_response(conn, mismatches)");
  });

  it('a required string stays cast with empty_values: [] (the fact: "" is valid)', async () => {
    expect(ingressFor("string").emptyStringValid).toBe(true);
    expect(await emitted("/product_changeset.ex")).toContain("empty_values: []");
  });

  it("an absent required field reads `<field> is required` at the pointer's last key", async () => {
    const p = await emitted("/problem_details.ex");
    expect(p).toContain('message: key <> " is required"');
    expect(p).toContain('segment_to_string(List.last(segments)) <> " is required"');
    expect(p).not.toContain("@missing_field");
  });
});
