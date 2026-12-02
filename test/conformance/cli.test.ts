// `ddd conform`'s refusals before it touches a server: a harness config the
// contract does not allow exits 2 and names the key, so a team's CI fails
// with the fix rather than with a probe failure it cannot read.

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

const CLI = join(__dirname, "..", "..", "bin", "cli.js");

describe("ddd conform", () => {
  const run = (config: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "loom-conform-cli-"));
    writeFileSync(join(dir, "m.ddd"), corpusSourceFor("tenancy-gated", "node"));
    writeFileSync(join(dir, "h.json"), JSON.stringify(config));
    return spawnSync(
      "node",
      [CLI, "conform", join(dir, "m.ddd"), "--config", join(dir, "h.json")],
      {
        encoding: "utf8",
      },
    );
  };

  it("refuses a bypass key the contract does not have", () => {
    const r = run({ harnessContract: 1, baseUrl: "http://127.0.0.1:1", devClaims: true });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("devClaims: unknown key");
  });

  it("refuses a config whose server cannot know the gate's issuer", () => {
    const r = run({ harnessContract: 1, baseUrl: "http://127.0.0.1:1" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(
      "issuer.port: a server the gate does not start must already trust the gate's issuer",
    );
  });
});
