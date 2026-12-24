// ---------------------------------------------------------------------------
// Java backend — single (non-collection) containments.  JPA has no
// unidirectional one-to-one with the FK on the part table, so the part
// carries a hidden owning `_parent` @OneToOne (writing the parent-FK
// column) and the root maps the inverse via mappedBy + orphanRemoval.
// The part's `_create` factory takes the parent *entity* (the relation
// needs the instance); collection parts keep the parent-id form.
// Boot-verified end-to-end against Postgres via
// test/e2e/fixtures/java-build/single-containment.ddd (null read,
// ship op, replacement orphan removal, list mapping).
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { withPlurals } from "../../_helpers/plurals.js";

const SRC = readFileSync("test/e2e/fixtures/java-build/single-containment.ddd", "utf8");

describe("java generator — single containment (root-declared)", () => {
  it("passes validation (the gate now covers part-declared single containments only)", async () => {
    const loom = await buildLoomModel(withPlurals(SRC));
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
  });

  it("maps a part-declared (nested) single containment to the sibling part's table", async () => {
    const nested = SRC.replace(
      "entity Shipment { carrier: string  trackingCode: string }",
      `entity Shipment {
          carrier: string
          trackingCode: string
          contains label: Label?
        }
        entity Label { zpl: string }`,
    );
    const loom = await buildLoomModel(withPlurals(nested));
    // No longer gated — a nested part FKs to its DIRECT parent (the sibling
    // part), so the JPA join column matches the Flyway DDL (DEBT-15).
    expect(
      validateLoomModel(loom).some((d) => d.code === "loom.java-single-containment-unsupported"),
    ).toBe(false);

    const files = await generateSystemFiles(withPlurals(nested));
    const label = [...files.entries()].find(([k]) => k.endsWith("/Label.java"))?.[1];
    expect(label).toBeDefined();
    // Owning side + read-only mirror reference the DIRECT parent (Shipment), not
    // the root (Order) — and the `_create` factory takes the Shipment instance.
    expect(label!).toMatch(/@JoinColumn\(name = "shipment_id", nullable = false\)/);
    expect(label!).toMatch(/Shipment _parent;/);
    expect(label!).toMatch(/ShipmentId parentId;/);
    expect(label!).toMatch(/public ShipmentId parentId\(\)/);
    expect(label!).toMatch(/public static Label _create\(Shipment parent,/);
    expect(label!).not.toMatch(/OrderId parentId/);

    // The migration FKs the labels table to shipments, not orders.
    const ddl = [...files.entries()]
      .filter(([k]) => k.endsWith(".sql"))
      .map(([, v]) => v)
      .join("\n");
    expect(ddl).toMatch(
      /CREATE TABLE "shop"\."labels"[\s\S]*?"shipment_id" UUID NOT NULL[\s\S]*?REFERENCES "shop"\."shipments"/,
    );
  });
});
