import { describe, expect, it } from "vitest";
import type { Platform } from "../../src/ir/types/loom-ir.js";
import { descriptorFor } from "../../src/platform/metadata.js";
import {
  frameworkFacts,
  PACK_FAMILY_FACTS,
  TARGET_FACTS,
} from "../../src/platform/target-facts.js";
import { BUILTIN_PACK_LATEST } from "../../src/util/builtin-formats.js";

// ---------------------------------------------------------------------------
// The freeze census: the reference pair is `platform: node` + React with the
// `shadcn` pack, and every other renderer is frozen.  The frozen set is a fact
// on each target's row; this test pins it exactly, so unfreezing (or freezing)
// a target is a deliberate one-line edit here alongside the fact.
// ---------------------------------------------------------------------------

const FROZEN_PLATFORMS = ["dotnet", "elixir", "feliz", "flutter", "java", "python"];
const FROZEN_FRAMEWORKS = ["angular", "feliz", "flutter", "phoenixLiveView", "svelte", "vue"];
const LIVE_PACK_FAMILIES = ["shadcn"];
const FRAMEWORKS = ["react", ...FROZEN_FRAMEWORKS];

describe("frozen targets", () => {
  it("freezes exactly the non-reference platforms", () => {
    const frozen = Object.entries(TARGET_FACTS)
      .filter(([, f]) => f.frozen)
      .map(([p]) => p)
      .sort();
    expect(frozen).toEqual(FROZEN_PLATFORMS);
    expect(TARGET_FACTS.node.frozen).toBe(false);
  });

  it("freezes exactly the non-reference ui frameworks", () => {
    const frozen = FRAMEWORKS.filter((fw) => frameworkFacts(fw)?.frozen).sort();
    expect(frozen).toEqual(FROZEN_FRAMEWORKS);
    expect(frameworkFacts("react")?.frozen).toBe(false);
  });

  it("freezes every design-pack family but the reference pack", () => {
    expect(Object.keys(PACK_FAMILY_FACTS).sort()).toEqual(Object.keys(BUILTIN_PACK_LATEST).sort());
    const live = Object.entries(PACK_FAMILY_FACTS)
      .filter(([, f]) => !f.frozen)
      .map(([family]) => family);
    expect(live).toEqual(LIVE_PACK_FAMILIES);
  });

  it("carries the fact on every platform descriptor", () => {
    for (const p of Object.keys(TARGET_FACTS) as Platform[]) {
      expect(descriptorFor(p).facts.frozen).toBe(TARGET_FACTS[p].frozen);
    }
  });
});
