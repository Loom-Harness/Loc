// Unit tests for the unit-suite discovery helpers (web/src/testing/
// run-unit-tests.ts) — the pure file-tree selection that feeds the
// playground's Tests panel.  (The bundle/run path is browser-only and
// exercised live.)

import { describe, expect, it } from "vitest";
import type { VirtualFile } from "../../web/src/build/protocol.js";
import { findUnitTestFiles, unitSuiteFiles } from "../../web/src/testing/run-unit-tests.js";

const f = (path: string, content = ""): VirtualFile => ({
  path,
  content,
  size: content.length,
});

describe("unit-suite discovery", () => {
  const files = [
    f("catalog_web/catalog/product.ts"),
    f("catalog_web/catalog/product.test.ts", "test product"),
    f("catalog_web/catalog/value-objects.ts", "vo"),
    f("catalog_web/catalog/ids.ts", "ids"),
    f("catalog_web/kernel/errors.ts", "errors"),
    f("catalog_web/host/app.ts"),
    f("catalog_web/e2e/Acme.ui.spec.ts"), // not a unit test
    f("e2e/Acme.e2e.test.ts"), // api e2e, not a unit test
    f("other_api/sales/order.ts"), // another deployable
  ];

  it("finds only the aggregate unit suites, not the e2e suites", () => {
    expect(findUnitTestFiles(files).map((x) => x.path)).toEqual([
      "catalog_web/catalog/product.test.ts",
    ]);
  });

  it("offers the suite's whole deployable (context + kernel) to the bundle, nothing outside it", () => {
    const spec = findUnitTestFiles(files)[0];
    const bundleFiles = unitSuiteFiles(files, spec);
    // `./value-objects`, `./ids` and `../kernel/errors` resolve; the e2e
    // suites and another deployable's files stay out.
    expect(Object.keys(bundleFiles).sort()).toEqual([
      "catalog_web/catalog/ids.ts",
      "catalog_web/catalog/product.test.ts",
      "catalog_web/catalog/product.ts",
      "catalog_web/catalog/value-objects.ts",
      "catalog_web/host/app.ts",
      "catalog_web/kernel/errors.ts",
    ]);
    expect(bundleFiles).not.toHaveProperty("other_api/sales/order.ts");
  });
});
