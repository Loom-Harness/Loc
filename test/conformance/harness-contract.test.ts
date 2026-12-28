// The harness contract (`src/conformance/harness-contract.ts`): one published,
// versioned statement of what the conformance gate needs from a server beyond
// HTTP.  Three things keep the published forms honest:
//
//   - `docs/harness-contract.json` is the rendering of the module, byte for
//     byte (regenerate with LOOM_UPDATE_HARNESS_CONTRACT=1);
//   - `docs/harness-contract.md` lists every requirement id and the version;
//   - the contract's digest is pinned per version, so a reworded requirement
//     needs a version bump.
//
// And the config check refuses the configs the contract does not allow,
// including any credential path other than the gate's issuer.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkHarnessConfig,
  HARNESS_CONTRACT_VERSION,
  HARNESS_REQUIREMENTS,
  harnessContractDigest,
  harnessContractDocument,
  parseHarnessConfig,
} from "../../src/conformance/harness-contract.js";

const ROOT = join(__dirname, "..", "..");
const JSON_PATH = join(ROOT, "docs/harness-contract.json");
const MD_PATH = join(ROOT, "docs/harness-contract.md");

/** The digest of each published version's text. */
const PINNED_DIGESTS: Record<number, string> = {
  1: "11919391",
  2: "2b68213a",
  3: "100a83b8",
  4: "c3a19af8",
  5: "4a85b31b",
  6: "f303a9f6",
};

describe("harness contract", () => {
  it("publishes the machine-readable form rendered from the module", () => {
    const rendered = `${JSON.stringify(harnessContractDocument(), null, 2)}\n`;
    if (process.env.LOOM_UPDATE_HARNESS_CONTRACT === "1") writeFileSync(JSON_PATH, rendered);
    expect(readFileSync(JSON_PATH, "utf8")).toBe(rendered);
  });

  it("lists every requirement and the version in the published page", () => {
    const md = readFileSync(MD_PATH, "utf8");
    expect(md).toContain(`**Version ${HARNESS_CONTRACT_VERSION}.**`);
    for (const r of HARNESS_REQUIREMENTS) expect(md).toContain(`\`${r.id}\``);
  });

  it("pins the text per version: a reworded contract is a new version", () => {
    expect(harnessContractDigest()).toBe(PINNED_DIGESTS[HARNESS_CONTRACT_VERSION]);
  });

  it("states why each requirement cannot be dropped", () => {
    for (const r of HARNESS_REQUIREMENTS) {
      expect(r.why.length, r.id).toBeGreaterThan(40);
      expect(r.statement.length, r.id).toBeGreaterThan(40);
    }
    expect(HARNESS_REQUIREMENTS.filter((r) => r.level === "required").map((r) => r.id)).toEqual([
      "H1-base-url",
      "H2-issuer-trust",
      "H3-claims",
      "H4-ids",
    ]);
  });

  it("names no bypass header and no Loom runtime variable", () => {
    const text = JSON.stringify(harnessContractDocument());
    expect(text).not.toMatch(/x-dev-claims|DEV_AUTH|TEST_RESET_TOKEN|DATABASE_URL/);
  });
});

describe("checkHarnessConfig", () => {
  const ok = {
    harnessContract: HARNESS_CONTRACT_VERSION,
    baseUrl: "http://127.0.0.1:4000",
    issuer: { port: 9400 },
  };

  it("accepts a server started beforehand that names the issuer port", () => {
    expect(checkHarnessConfig(ok)).toEqual([]);
    expect(parseHarnessConfig(ok)).toEqual({ config: ok });
  });

  it("accepts a server the gate starts, with any issuer port", () => {
    expect(
      checkHarnessConfig({
        harnessContract: HARNESS_CONTRACT_VERSION,
        baseUrl: "http://127.0.0.1:4000",
        server: { command: "./serve", env: { OIDC_ISSUER: "{issuer}" } },
      }),
    ).toEqual([]);
  });

  it("refuses a server that cannot know the issuer", () => {
    expect(
      checkHarnessConfig({
        harnessContract: HARNESS_CONTRACT_VERSION,
        baseUrl: "http://127.0.0.1:4000",
      }).map((p) => p.key),
    ).toEqual(["issuer.port"]);
  });

  it("refuses another contract version, a relative URL and unknown keys", () => {
    // 5 asks every server for what 6 does, bar a model that names the audience's claim.
    expect(checkHarnessConfig({ ...ok, harnessContract: 5 })).toEqual([]);
    for (const harnessContract of [4, HARNESS_CONTRACT_VERSION + 1])
      expect(checkHarnessConfig({ ...ok, harnessContract }).map((p) => p.key)).toEqual([
        "harnessContract",
      ]);
    expect(checkHarnessConfig({ ...ok, baseUrl: "/api" }).map((p) => p.key)).toEqual(["baseUrl"]);
    expect(checkHarnessConfig({ ...ok, devClaims: true }).map((p) => p.key)).toEqual(["devClaims"]);
  });

  it("refuses an empty reset token and a non-string env value", () => {
    expect(checkHarnessConfig({ ...ok, reset: { token: "" } }).map((p) => p.key)).toEqual([
      "reset.token",
    ]);
    expect(
      checkHarnessConfig({ ...ok, server: { command: "x", env: { PORT: 4000 } } }).map(
        (p) => p.key,
      ),
    ).toEqual(["server.env"]);
  });
});
