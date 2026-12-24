// Flutter Track A — discriminated-union Dart models.  Lowers a small `.ddd`
// with a named union payload (`payload Foo = A or B`) through the real
// parse → lower → enrich pipeline into the system's Frontend Contract, then
// drives the sealed-class emitter directly.  String assertions pin the emitted `sealed class` base, its
// tag-switching `fromJson`, and the per-variant `final class … extends`
// hierarchy (record + scalar variants), so a regression surfaces in the fast
// suite.  The `generated-flutter-build.yml` CI gate + the local Flutter SDK
// own "does the Dart compile"; these pin the shape.

import { describe, expect, it } from "vitest";
import {
  renderDartModels,
  renderDartUnion,
} from "../../../src/generator/flutter/dart-model-emit.js";
import { buildFrontendContract } from "../../../src/ir/contract/frontend-contract.js";
import { enrichLoomModel } from "../../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../../src/ir/lower/lower.js";
import { withBackendSystem } from "../../_helpers/backend-system.js";
import { parseString } from "../../_helpers/parse.js";
import { theSystem } from "../../_helpers/system-view.js";

// A named union over two events (record variants) plus a union over a scalar
// (`int`) and a value object (record) variant.
const SRC = `
  context Shop {
    event OrderPlaced { sku: string  qty: int }
    event OrderCancelled { reason: string }
    valueObject Cost { amount: decimal  currency: string }

    payload OrderEvent = OrderPlaced or OrderCancelled
    payload Scored = int or Cost

    aggregate Product { name: string }
  }
`;

async function shopContract() {
  const { model } = await parseString(withBackendSystem(SRC, "node").source, { validate: false });
  const enriched = enrichLoomModel(lowerModel(model));
  return buildFrontendContract(enriched, theSystem(enriched));
}

function unionPayload(contract: Awaited<ReturnType<typeof shopContract>>, name: string) {
  const p = contract.wire.records.find((pl) => pl.name === name && pl.variants)!;
  return renderDartUnion(name, p.variants!, contract.wire);
}

describe("flutter Dart discriminated-union emitter", () => {
  it("emits a sealed base + tag-switching fromJson for a record-variant union", async () => {
    const contract = await shopContract();
    const dart = unionPayload(contract, "OrderEvent");

    // Sealed base with a const ctor and an abstract toJson.
    expect(dart).toContain("sealed class OrderEvent {");
    expect(dart).toContain("  const OrderEvent();");
    expect(dart).toContain("  Map<String, dynamic> toJson();");

    // fromJson switches on the `type` discriminator into each variant.
    expect(dart).toContain("factory OrderEvent.fromJson(Map<String, dynamic> json) {");
    expect(dart).toContain("    switch (json['type'] as String) {");
    expect(dart).toContain("      case 'OrderPlaced':");
    expect(dart).toContain("        return OrderEventOrderPlaced.fromJson(json);");
    expect(dart).toContain("      case 'OrderCancelled':");
    expect(dart).toContain("        return OrderEventOrderCancelled.fromJson(json);");
    // Unknown-tag fallback throws (substring stops short of the interpolation
    // so the Dart string's `${...}` doesn't read as a JS template here).
    expect(dart).toContain("        throw ArgumentError('Unknown OrderEvent variant: ");
  });

  it("emits one final variant class per record variant, re-stamping the tag", async () => {
    const contract = await shopContract();
    const dart = unionPayload(contract, "OrderEvent");

    expect(dart).toContain("final class OrderEventOrderPlaced extends OrderEvent {");
    expect(dart).toContain("  final String sku;");
    expect(dart).toContain("  final int qty;");
    expect(dart).toContain("  const OrderEventOrderPlaced({");
    expect(dart).toContain(
      "  factory OrderEventOrderPlaced.fromJson(Map<String, dynamic> json) => OrderEventOrderPlaced(",
    );
    expect(dart).toContain("        sku: json['sku'] as String,");
    // toJson re-stamps the discriminator and flattens the fields.
    expect(dart).toContain("  @override");
    expect(dart).toContain("        'type': 'OrderPlaced',");
    expect(dart).toContain("        'sku': sku,");

    expect(dart).toContain("final class OrderEventOrderCancelled extends OrderEvent {");
    expect(dart).toContain("        'type': 'OrderCancelled',");
  });

  it("wraps a scalar variant in a `value` field", async () => {
    const contract = await shopContract();
    const dart = unionPayload(contract, "Scored");

    expect(dart).toContain("sealed class Scored {");
    // `int` scalar variant → a single `value` field.
    expect(dart).toContain("final class ScoredInt extends Scored {");
    expect(dart).toContain("  final int value;");
    expect(dart).toContain("        value: json['value'] as int,");
    expect(dart).toContain("        'type': 'int',");
    expect(dart).toContain("        'value': value,");
    // `Cost` value-object variant → a record (its wire fields flattened).
    expect(dart).toContain("final class ScoredCost extends Scored {");
    expect(dart).toContain("  final double amount;");
    expect(dart).toContain("  final String currency;");
    expect(dart).toContain("        'type': 'Cost',");
  });

  it("routes union payloads into the combined models library exactly once", async () => {
    const lib = renderDartModels(await shopContract(), ["Shop"]);

    // Both the sealed union and its variant classes appear.
    expect(lib).toContain("sealed class OrderEvent {");
    expect(lib).toContain("final class OrderEventOrderPlaced extends OrderEvent {");
    // The record-payload event classes still emit alongside (unchanged path).
    expect(lib).toContain("class OrderPlaced {");
    // No duplicate sealed base.
    expect(lib.match(/sealed class OrderEvent \{/g)?.length).toBe(1);
  });
});
