// Gate for D-REALIZATION-AXES (docs/decisions).
// D-REALIZATION-AXES Phase 4 — the codegen-consumption keystone.
//
// Proves the backend's style adapter is THREADED end-to-end: the system
// orchestrator resolves it via `resolve-adapters`, passes it into
// `PlatformSurface.emitProject`, which forwards it into the generator's
// `EmitCtx`, where the per-aggregate dispatch uses it instead of the
// hardcoded sibling default.
//
// The style menu is size-1 — the only real style IS the default; that
// byte-identity is locked by the baseline-fixture test.  So we inject a
// SENTINEL adapter through the public `emitProject` arg and assert its
// output reaches the emitted file map — the wiring, not the menu.

import { describe, expect, it } from "vitest";
import type { EmittedArtifact, StyleAdapter } from "../../src/generator/_adapters/index.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { EnrichedBoundedContextIR } from "../../src/ir/types/loom-ir.js";
import { withColumnNaming } from "../../src/ir/util/column-name.js";
import dotnetPlatform from "../../src/platform/dotnet.js";
import elixirPlatform from "../../src/platform/elixir.js";
import honoPlatform from "../../src/platform/hono/v5/index.js";
import type { PlatformSurface } from "../../src/platform/surface.js";
import { parseValid } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SRC = (platform: string) => `
system Sys {
  subdomain Sales {
    context Orders has handlers {
      aggregate Order {
        name: string
        invariant name.length > 0
      }
    }
  }
  storage primary { type: postgres }
  resource ordersState { for: Orders, kind: state, use: primary }
  deployable api {
    platform: ${platformSource(platform)}
    contexts: [Orders]
    dataSources: [ordersState]
    port: 3000
  serves: none
  }
}
`;

async function emitInputs(platform: string) {
  const loom = enrichLoomModel(lowerModel(await parseValid(SRC(platform))));
  const sys = theSystem(loom);
  const deployable = sys.deployables[0]!;
  const all: EnrichedBoundedContextIR[] = sys.subdomains.flatMap((s) => s.contexts);
  const contexts = all.filter((c) => deployable.contextNames.includes(c.name));
  return { contexts, deployable, sys };
}

const SENTINEL_NAME = "sentinel-marker.txt";
const SENTINEL_BODY = "// sentinel-style-output";

/** A style whose per-aggregate emit returns one marker artifact, filed under
 *  `category` (plus whatever routing fields the backend's layout reads), so
 *  the per-aggregate repeats land on one path with identical content (the
 *  write-once sink accepts them). */
function sentinelStyle(category = "sentinel", routing: Record<string, string> = {}): StyleAdapter {
  return {
    name: "sentinel",
    emitEndpoint: () => [],
    emitHandlerOrService: () => [],
    // Marker DI line — observed in the Phoenix config (which splices
    // `emitDi` output into config/config.exs).
    emitDi: () => ["# sentinel-di-line"],
    emitForAggregate: (): readonly EmittedArtifact[] => [
      { name: SENTINEL_NAME, content: SENTINEL_BODY, category, ...routing },
    ],
  };
}

/** Backends whose orchestrator dispatches per-aggregate through the
 *  resolved style (dotnet, node), with a layout category each routes, the
 *  routing fields it reads (dotnet: the bare name; node: a per-aggregate
 *  file of the context), and the path it lands on. */
describe.each([
  ["dotnet", dotnetPlatform as PlatformSurface, "id", {}, `Kernel/${SENTINEL_NAME}`],
  [
    "node",
    honoPlatform as PlatformSurface,
    "domain-test",
    { aggregateName: "Sentinel", context: "Orders" },
    "orders/sentinel.test.ts",
  ],
] as const)("style threading — %s", (platform, surface, category, routing, sentinelPath) => {
  it("routes per-aggregate emission through the THREADED style", async () => {
    const { contexts, deployable, sys } = await emitInputs(platform);
    const files = withColumnNaming("reference-id", () =>
      surface.emitProject({
        contexts,
        deployable,
        sys,
        migrations: [],
        styleAdapter: sentinelStyle(category, routing),
      }),
    );
    // The injected style's output reached the file map — proving
    // emitProject → generator → EmitCtx → dispatch.
    expect(files.get(sentinelPath)).toBe(SENTINEL_BODY);
  });

  it("falls back to the sibling default when no adapter is threaded", async () => {
    const { contexts, deployable, sys } = await emitInputs(platform);
    const files = withColumnNaming("reference-id", () =>
      surface.emitProject({ contexts, deployable, sys, migrations: [] }),
    );
    // No sentinel; the backend's own CQRS/layered emission runs.
    expect(files.has(sentinelPath)).toBe(false);
    expect(files.size).toBeGreaterThan(0);
  });
});

describe("style threading — phoenix (vanilla)", () => {
  // The Elixir backend has a single foundation (vanilla — plain Phoenix+Ecto).
  // Its per-aggregate emit lives in the `vanilla/` subtree and does NOT consume
  // a threaded style adapter (see src/generator/elixir/adapters/layered-style.ts):
  // the `layered` style's `emitDi` returns nothing, so config/config.exs never
  // carries a DI block.  We therefore pin the ABSENCE of any sentinel splice —
  // a threaded sentinel style does not leak into the emitted config.
  it("does not splice a threaded style's DI into config (vanilla emit is self-contained)", async () => {
    const { contexts, deployable, sys } = await emitInputs("elixir");
    const files = (elixirPlatform as PlatformSurface).emitProject({
      contexts,
      deployable,
      sys,
      migrations: [],
      styleAdapter: sentinelStyle(),
    });
    expect(files.get("config/config.exs")).not.toContain("# sentinel-di-line");
  });

  it("emits config/config.exs with no DI block when no adapter is threaded", async () => {
    const { contexts, deployable, sys } = await emitInputs("elixir");
    const files = (elixirPlatform as PlatformSurface).emitProject({
      contexts,
      deployable,
      sys,
      migrations: [],
    });
    expect(files.get("config/config.exs")).toBeDefined();
    expect(files.get("config/config.exs")).not.toContain("# sentinel-di-line");
  });
});

// A guard at the resolution seam: the backend's DEFAULT axis keys are the
// ones the system orchestrator resolves to — so the threaded value under
// no explicit selection is the same sibling default the generator falls
// back to (the byte-identity the baseline-fixture test locks).
describe("default selection keys match the sibling defaults", () => {
  it("dotnet application default key is `cqrs`", () => {
    expect(dotnetPlatform.adapterDefaults?.().style).toBe("cqrs");
  });
  it("phoenix application default key is `layered` (vanilla is the only foundation)", () => {
    expect(elixirPlatform.adapterDefaults?.().style).toBe("layered");
  });
});
