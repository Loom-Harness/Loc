// M-T5.1 — a value object BUILT by a domain body, whose invariant refuses the
// value, answers the domain-floor 422 PLUS one RFC 7807 `errors[]` entry
// (`{ pointer: "", message, code? }`) on all five backends.
//
// Before: node/.NET/java/python threw the plain domain-floor error (`detail`
// only, no `errors[]`, no `code`), and elixir never checked the value at all —
// the op persisted the body's rebinding through `force_change`, so `resize(0)`
// answered 204 with `{"value": 0}` stored.
//
// The runtime half is the behavioural tier's `vo-invariant-in-body` case (its
// wire golden carries the 422 body the other legs are diffed against); this
// file pins each backend's CARRIER, so a regression names the backend and the
// seam rather than surfacing as a golden divergence on one booted leg.  The
// last case is the byte-identity guard: a project with no value-object
// invariant emits none of it.

import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

type Backend = "node" | "dotnet" | "java" | "python" | "elixir";

async function files(backend: Backend): Promise<Map<string, string>> {
  // The corpus harness keys the elixir backend `vanilla` (its only emission).
  return generateSystemFiles(
    corpusSourceFor("vo-invariant-in-body", backend === "elixir" ? "vanilla" : backend),
  );
}

function find(fs: Map<string, string>, suffix: string): string {
  const hitPath = dotnetPaths(fs, suffix)[0];
  const hit = hitPath === undefined ? undefined : ([hitPath, fs.get(hitPath)!] as const);
  if (!hit) throw new Error(`no emitted file ends with ${suffix}`);
  return hit[1];
}

describe("M-T5.1 — a value object refused inside a body answers 422 with errors[]", () => {
  it("node: the constructor raises ValueObjectInvariantError and every body router answers it", async () => {
    const fs = await files("node");
    expect(find(fs, "orders/value-objects.ts")).toContain(
      'throw new ValueObjectInvariantError("Qty", "Quantity must be positive", "Orders.Qty.rule.quantityPositive", { value: this.value })',
    );
    expect(find(fs, "orders/value-objects.ts")).toContain(
      'throw new ValueObjectInvariantError("Label", "Invalid value", "field.rule")',
    );
    expect(find(fs, "kernel/errors.ts")).toContain(
      "export class ValueObjectInvariantError extends DomainError",
    );
    const pd = find(fs, "platform/problem-details.ts");
    // Renamed `domainFloorProblem` by M-T1.11 (c): ONE answer for both refusals.
    expect(pd).toContain("export function domainFloorProblem(");
    expect(pd).toContain('const entry = { pointer: "", message: err.message, code');
    const answer = 'domainFloorProblem(c, err, 422, "Unprocessable Entity") ?? problem(422';
    expect(find(fs, "platform/error-answers.ts")).toContain(answer);
    expect(find(fs, "host/workflows.ts")).toContain("return answerError(err, c);");
  });

  it("emits none of it for a project whose value objects declare no invariant", async () => {
    const src = corpusSourceFor("vo-invariant-in-body", "node")
      .replace("invariant quantityPositive: value > 0", "")
      .replace("invariant text.length > 0", "");
    for (const backend of ["node", "dotnet", "java", "python", "elixir"] as const) {
      const fs = await generateSystemFiles(
        src.replace("platform: node", `platform: ${platformSource(backend)}`),
      );
      const all = [...fs.values()].join("\n");
      expect(all, backend).not.toMatch(
        /ValueObjectInvariant|domainFloorProblem|validate_body_value_objects|body_value_object_error/,
      );
    }
  });
});
