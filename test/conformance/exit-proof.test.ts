// M2's exit check for the conformance gate: on the exit model, the
// gate passes the generated node backend and fails each planted leak, naming
// the rule the leak breaks.
//
// It generates the node backend for `exitGateSource()` (the corpus fixture
// `tenancy-gated` plus the additions `exit-model.ts` lists), installs it, and
// runs `ddd conform`'s own entry point against it: the gate starts its mock
// OIDC issuer, boots the server pointed at it, and probes over HTTP.  Then it
// applies each plant in `planted-leaks.ts` to the generated output, runs the
// gate again, and restores the file.
//
// Opt-in: it needs a Postgres the generated server can migrate and network
// access for `npm install`.
//
//   LOOM_CONFORMANCE_GATE=1 \
//   LOOM_CONFORMANCE_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
//   npm run test:conformance-gate

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { conform } from "../../src/cli/conform/index.js";
import type { GateReport } from "../../src/conformance/gate.js";
import type { HarnessConfig } from "../../src/conformance/harness-contract.js";
import { findingKey } from "../../src/conformance/sweep.js";
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { buildLoomModel } from "../_helpers/index.js";
import { exitGateSource } from "./exit-model.js";
import { PLANTED_LEAKS } from "./planted-leaks.js";

const ENABLED = process.env.LOOM_CONFORMANCE_GATE === "1";
const DB = process.env.LOOM_CONFORMANCE_DATABASE_URL ?? "";
const REPO = join(__dirname, "..", "..");
const PORT = 4300 + (process.pid % 500);

describe.skipIf(!ENABLED)("conformance gate on the exit model (node)", () => {
  let work = "";
  let app = "";
  let loom: EnrichedLoomModel;
  const config = (): HarnessConfig => ({
    harnessContract: 1,
    baseUrl: `http://127.0.0.1:${PORT}`,
    server: {
      command: "npx tsx host/index.ts",
      cwd: app,
      env: {
        PORT: String(PORT),
        DATABASE_URL: DB,
        OIDC_ISSUER: "{issuer}",
        OIDC_CLIENT_ID: "{clientId}",
        SECURE_TRANSPORT: "false",
        // Lets the gate read the app's own document beside the reference.
        SCRAPE_TOKEN: "exit-proof",
      },
      readyPath: "/ready",
      readyTimeoutMs: 120_000,
    },
  });
  const failingRules = (r: GateReport) =>
    new Set(r.results.filter((x) => x.verdict !== "pass").map((x) => x.rule.statement));

  beforeAll(async () => {
    if (!DB)
      throw new Error("set LOOM_CONFORMANCE_DATABASE_URL to a Postgres the server can migrate");
    work = mkdtempSync(join(tmpdir(), "loom-conform-"));
    const src = join(work, "model.ddd");
    writeFileSync(src, exitGateSource());
    execFileSync(
      "node",
      [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(work, "gen")],
      {
        stdio: "pipe",
      },
    );
    app = join(work, "gen", "d");
    execFileSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: app, stdio: "pipe" });
    loom = await buildLoomModel(exitGateSource());
  }, 600_000);

  afterAll(() => {
    if (work && existsSync(work)) rmSync(work, { recursive: true, force: true });
  });

  it("passes the generated node backend on every binding tier", async () => {
    const report = await conform(loom, { config: config() });
    const failed = report.results.filter((r) => r.verdict !== "pass");
    expect(
      failed.map((r) => `${r.id} [${r.rule.statement}] ${r.failures[0]?.message ?? ""}`),
    ).toEqual([]);
    expect(report.wire).toEqual([]);
    expect(report.sweep?.findings.map((f) => f.message)).toEqual([]);
    expect(report.sweep?.run).toMatchObject({
      documents: { served: true, onlyServed: [], onlyReference: [] },
    });
    expect(report.verdict).toBe("pass");
    // Every rule kind the exit model carries is probed, so a pass is not
    // vacuous.
    const kinds = new Set(report.results.map((r) => r.rule.kind));
    for (const k of [
      "authn",
      "tenancy",
      "reference",
      "requires",
      "invariant",
      "mask",
      "concurrency",
      "merge-patch",
    ]) {
      expect(kinds, k).toContain(k);
    }
  }, 300_000);

  for (const leak of PLANTED_LEAKS) {
    it(`fails the planted leak "${leak.name}", naming ${leak.rule ?? leak.sweep}`, async () => {
      const backups = new Map<string, string>();
      try {
        for (const e of leak.edits) {
          const path = join(app, e.file);
          if (!backups.has(path)) {
            backups.set(path, `${path}.orig`);
            copyFileSync(path, `${path}.orig`);
          }
          const text = readFileSync(path, "utf8");
          expect(
            text.includes(e.find),
            `${leak.name}: ${e.file} no longer contains ${e.find}`,
          ).toBe(true);
          writeFileSync(path, text.split(e.find).join(e.replace));
        }
        const report = await conform(loom, { config: config() });
        expect(report.verdict).toBe("fail");
        if (leak.rule) expect([...failingRules(report)]).toContain(leak.rule);
        else expect([...failingRules(report)]).toEqual([]);
        const swept = (report.sweep?.findings ?? []).map(findingKey);
        if (leak.sweep) expect(swept).toContain(leak.sweep);
        else expect(swept).toEqual([]);
      } finally {
        for (const [path, orig] of backups) {
          copyFileSync(orig, path);
          rmSync(orig);
        }
      }
    }, 300_000);
  }
});
