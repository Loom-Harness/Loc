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
    f("catalog-web/catalog/product.ts"),
    f("catalog-web/catalog/product.test.ts", "test product"),
    f("catalog-web/catalog/value-objects.ts", "vo"),
    f("catalog-web/catalog/ids.ts", "ids"),
    f("catalog-web/kernel/errors.ts", "errors"),
    f("catalog-web/host/app.ts"),
    f("catalog-web/e2e/Acme.ui.spec.ts"), // not a unit test
    f("e2e/Acme.e2e.test.ts"), // api e2e, not a unit test
    f("other_api/sales/order.ts"), // another deployable
  ];

  it("finds only the aggregate unit suites, not the e2e suites", () => {
    expect(findUnitTestFiles(files).map((x) => x.path)).toEqual([
      "catalog-web/catalog/product.test.ts",
    ]);
  });

  it("offers the suite's whole deployable (context + kernel) to the bundle, nothing outside it", () => {
    const spec = findUnitTestFiles(files)[0];
    const bundleFiles = unitSuiteFiles(files, spec);
    // `./value-objects`, `./ids` and `../kernel/errors` resolve; the e2e
    // suites and another deployable's files stay out.
    expect(Object.keys(bundleFiles).sort()).toEqual([
      "catalog-web/catalog/ids.ts",
      "catalog-web/catalog/product.test.ts",
      "catalog-web/catalog/product.ts",
      "catalog-web/catalog/value-objects.ts",
      "catalog-web/host/app.ts",
      "catalog-web/kernel/errors.ts",
    ]);
    expect(bundleFiles).not.toHaveProperty("other_api/sales/order.ts");
  });
});
