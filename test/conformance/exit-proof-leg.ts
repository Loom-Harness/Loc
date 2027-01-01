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
// Each model has its own test file (`exit-proof.test.ts`, `exit-proof-member.test.ts`),
// which vitest runs side by side: a server, a port and a database per model.
//
// The second model (`member-model.ts`) proves the member probes: on a
// membership tenancy the gate founds each tenant, the founder invites the
// principals, and the gates that read the membership row are probed.
//
// Opt-in: it needs a Postgres the generated server can migrate and network
// access for `npm install`.
//
//   LOOM_CONFORMANCE_GATE=1 \
//   LOOM_CONFORMANCE_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
//   npm run test:conformance-gate
//
// With LOOM_CONFORMANCE_ROW_SECURITY=on the models have `rowSecurity: on`, and the database
// stops a planted leak that drops a tenant filter: the gate must then find nothing of it.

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
import { asRoot } from "../_helpers/versioned.js";
import { secureRows } from "../behavioral/row-security.mjs";
import { nodeDatabaseEnv } from "../e2e/support/node-roles.js";
import { exitGateSource } from "./exit-model.js";
import { memberGateSource } from "./member-model.js";
import { MEMBER_PLANTED_LEAKS, PLANTED_LEAKS, type PlantedLeak } from "./planted-leaks.js";

const ENABLED = process.env.LOOM_CONFORMANCE_GATE === "1";
const ROW_SECURITY = process.env.LOOM_CONFORMANCE_ROW_SECURITY === "on";
const DB = process.env.LOOM_CONFORMANCE_DATABASE_URL ?? "";
const REPO = join(__dirname, "..", "..");

/** Create the model's database afresh, through the generated app's `pg`. */
function createDatabase(app: string, admin: string, url: string): void {
  const name = new URL(url).pathname.slice(1);
  execFileSync(
    "node",
    [
      "-e",
      `const { Client } = require("pg");
       const c = new Client({ connectionString: ${JSON.stringify(admin)} });
       c.connect()
         .then(() => c.query('DROP DATABASE IF EXISTS "${name}" WITH (FORCE)'))
         .then(() => c.query('CREATE DATABASE "${name}"'))
         .then(() => c.end());`,
    ],
    { cwd: app, stdio: "pipe" },
  );
}

interface GateModel {
  readonly name: string;
  /** The lowest of the 250 ports its server may take, so two models never share one. */
  readonly firstPort: number;
  readonly source: () => string;
  /** Rule kinds a pass must carry, so it is not vacuous. */
  readonly kinds: readonly string[];
  readonly leaks: readonly PlantedLeak[];
  /** What the report says of the attack sweep's run. */
  readonly sweep: object;
}

const MODELS = {
  exit: {
    name: "exit",
    firstPort: 4300,
    source: exitGateSource,
    kinds: [
      "authn",
      "tenancy",
      "reference",
      "requires",
      "invariant",
      "mask",
      "concurrency",
      "merge-patch",
    ],
    leaks: PLANTED_LEAKS,
    sweep: { documents: { served: true, onlyServed: [], onlyReference: [] } },
  },
  member: {
    name: "member",
    firstPort: 4550,
    source: memberGateSource,
    kinds: ["authn", "tenancy", "requires", "concurrency"],
    leaks: MEMBER_PLANTED_LEAKS,
    sweep: { skipped: expect.stringContaining("membership row") },
  },
} satisfies Record<string, GateModel>;

/** Judge one model: the generated server passes, each planted leak fails. */
export function describeExitProof(name: keyof typeof MODELS): void {
  const model: GateModel = MODELS[name];
  const PORT = model.firstPort + (process.pid % 250);
  describe.skipIf(!ENABLED)(
    `conformance gate on the ${name} model (node${ROW_SECURITY ? ", rowSecurity: on" : ""})`,
    () => {
      let work = "";
      let app = "";
      let loom: EnrichedLoomModel;
      let logins: ReturnType<typeof nodeDatabaseEnv>;
      // A database per model: each server migrates its own schema.
      const database = DB.replace(/\/([^/?]*)(\?|$)/, `/$1_${model.name}$2`);
      const config = (): HarnessConfig => ({
        harnessContract: 6,
        baseUrl: `http://127.0.0.1:${PORT}`,
        server: {
          command: "npx tsx host/index.ts",
          cwd: app,
          env: {
            PORT: String(PORT),
            ...logins,
            OIDC_ISSUER: "{issuer}",
            OIDC_CLIENT_ID: "{clientId}",
            OIDC_AUDIENCE: "{audience}",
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
        const source = ROW_SECURITY ? (await secureRows(model.source()))! : model.source();
        writeFileSync(src, asRoot(source));
        execFileSync(
          "node",
          [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", join(work, "gen")],
          {
            stdio: "pipe",
          },
        );
        app = join(work, "gen", "d");
        execFileSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: app, stdio: "pipe" });
        createDatabase(app, DB, database);
        logins = nodeDatabaseEnv(app, database);
        loom = await buildLoomModel(source);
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
        expect(report.sweep?.run).toMatchObject(model.sweep);
        expect(report.verdict).toBe("pass");
        const kinds = new Set(report.results.map((r) => r.rule.kind));
        for (const k of model.kinds) expect(kinds, k).toContain(k);
      }, 300_000);

      for (const leak of model.leaks) {
        const stopped = ROW_SECURITY && leak.stoppedByTheDatabase;
        it(`${stopped ? "stops" : "fails"} the planted leak "${leak.name}", naming ${leak.rule ?? leak.sweep}`, async () => {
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
            if (stopped) {
              // A write it refuses is an error the app did not expect (500), which the probe fails.
              const letBy = report.results
                .filter((x) => x.verdict !== "pass" && x.rule.statement === leak.rule)
                .flatMap((x) => x.failures.map((f) => f.message))
                .filter((message) => !/, got 500\b/.test(message));
              expect(letBy).toEqual([]);
              expect((report.sweep?.findings ?? []).map(findingKey)).toEqual([]);
              return;
            }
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
    },
  );
}
