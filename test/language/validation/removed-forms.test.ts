import { describe, expect, it } from "vitest";
import type { LspDiagnostic as Diagnostic } from "../../_helpers/diagnostics.js";
import { parseString } from "../../_helpers/parse.js";

// A form the language dropped still parses, so the error lands on the keyword
// the author wrote and names its replacement (`loom.removed-*`).

const codes = (d: Diagnostic[]): string[] => d.map((x) => String(x.code ?? "")).filter(Boolean);

const model = (resource: string): string => `
  system S {
    subdomain M { context C { aggregate Order { code: string } } }
    storage pg { type: postgres }
    storage kv { type: redis }
    ${resource}
  }
`;

describe("removed forms", () => {
  describe("resource kinds", () => {
    it.each(["snapshot", "replica"])("`kind: %s` is refused", async (kind) => {
      const { diagnostics } = await parseString(
        model(`resource r { for: C, kind: ${kind}, use: pg }`),
      );
      const hit = diagnostics.find((d) => d.code === "loom.removed-resource-kind");
      expect(hit?.message).toContain(`kind: ${kind}`);
    });
  });

  describe("resource knobs", () => {
    it.each(["every: 100", "retain: 5"])("`%s` is refused", async (knob) => {
      const { diagnostics } = await parseString(
        model(`resource r { for: C, kind: eventLog, use: pg, ${knob} }`),
      );
      const hit = diagnostics.find((d) => d.code === "loom.removed-resource-knob");
      expect(hit?.message).toContain(knob.split(":")[0]!);
    });

    it("a unitless `ttl` is refused and a duration `ttl` is accepted", async () => {
      const bare = await parseString(model("resource r { for: C, kind: cache, use: kv, ttl: 60 }"));
      expect(codes(bare.diagnostics)).toContain("loom.removed-resource-knob");
      const unit = await parseString(
        model("resource r { for: C, kind: cache, use: kv, ttl: 60s }"),
      );
      expect(codes(unit.diagnostics)).not.toContain("loom.removed-resource-knob");
    });
  });
});
