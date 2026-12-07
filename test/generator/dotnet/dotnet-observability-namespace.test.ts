// Regression: the observability metric calls (`HttpMetrics.Record` /
// `.RecordDomainFault`) are emitted into files whose own namespace is
// `<ns>.Api` (DomainExceptionFilter) or `<ns>.Middleware`
// (RequestLoggingMiddleware).  When a deployable is named `api`, the project
// root namespace is `Api`, so `<ns>.Api` = `Api.Api` — the root `Api` namespace
// then CONTAINS a nested `Api`, and a bare `Api.Platform.Observability.HttpMetrics`
// reference binds its leading `Api` to that nested `Api.Api`, resolving to the
// non-existent `Api.Api.Platform.Observability` (CS0234) and breaking `dotnet build`.
// The emitters defend against this by ROOT-qualifying every such reference with
// `global::`, which always binds to the project root regardless of the
// enclosing namespace.  This pins that invariant at the emitter level; the
// `build-generated-dotnet` / `behavioral-dotnet` gates (which emit a `deployable
// api`, i.e. root ns `Api`) are the compile-level guard.

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dotnetFile } from "../../_helpers/dotnet-layout.js";
import { generateFixtureBackend } from "../../_helpers/generate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

/** The `.NET` project for a bare-context example, hosted on one deployable. */
function generateExample(file: string): Promise<Map<string, string>> {
  return generateFixtureBackend(readFileSync(path.join(repoRoot, file), "utf8"), "dotnet");
}

// Any `<Ns>.Observability.HttpMetrics.<call>(` that is NOT root-qualified — the
// capture-prone form.  `global::Ns.Platform.Observability.HttpMetrics` is excluded by the
// lookbehind; a bare `Ns.Platform.Observability.HttpMetrics` is a regression.
const UNQUALIFIED_HTTP_METRICS = /(?<!global::)\b\w+\.Platform\.Observability\.HttpMetrics\.\w+\(/;

describe(".NET observability namespace qualification", () => {
  it("root-qualifies every HttpMetrics reference with `global::`", async () => {
    const files = await generateExample("examples/sales.ddd");

    // DomainExceptionFilter lives in `<ns>.Api` and emits domain-fault counters.
    const filter = dotnetFile(files, "Api/DomainExceptionFilter.cs")!;
    expect(filter).toMatch(/^namespace \w+\.Platform\.Http;/m);
    expect(filter).toContain("global::");
    expect(filter).toMatch(
      /global::\w+\.Platform\.Observability\.HttpMetrics\.RecordDomainFault\(/,
    );
    expect(filter).not.toMatch(UNQUALIFIED_HTTP_METRICS);

    // RequestLoggingMiddleware lives in `<ns>.Middleware` and records the
    // request-end metric.
    const mw = dotnetFile(files, "Middleware/RequestLoggingMiddleware.cs")!;
    expect(mw).toMatch(/^namespace \w+\.Platform\.Middleware;/m);
    expect(mw).toMatch(/global::\w+\.Platform\.Observability\.HttpMetrics\.Record\(/);
    expect(mw).not.toMatch(UNQUALIFIED_HTTP_METRICS);
  });
});
