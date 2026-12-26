// The proof of skeleton form C (ruling 909): the shell plus `ddd conform
// --suite` judges the bodies.  On `test/fixtures/skeleton-form-c/shop.ddd` the
// gate FAILS the shell as generated (every body answers 501), PASSES it with
// the hand-written reference fill of `src/routes.ts` beside the model, and
// fails each planted wrong body, naming the promise it breaks.
//
// It writes the bundle with `ddd generate skeleton --form c`, installs the
// shell and the suite, and runs `ddd conform`'s own entry point with the
// suite: the gate starts its issuer, starts the shell with `npm start`, probes
// over HTTP and runs the model's tests with one token per principal.
//
// Opt-in: it needs a Postgres the shell can create its tables in and network
// access for `npm install`.
//
//   LOOM_SKELETON_FORM_C=1 \
//   LOOM_CONFORMANCE_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres \
//   npm run test:skeleton-form-c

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
import type { EnrichedLoomModel } from "../../src/ir/types/loom-ir.js";
import { buildLoomModel } from "../_helpers/index.js";

const ENABLED = process.env.LOOM_SKELETON_FORM_C === "1";
const DB = process.env.LOOM_CONFORMANCE_DATABASE_URL ?? "";
const REPO = join(__dirname, "..", "..");
const FIXTURE = join(REPO, "test/fixtures/skeleton-form-c");
const PORT = 4800 + (process.pid % 500);

/** A wrong body planted in the reference fill, and the promise it breaks. */
const PLANTED: readonly { name: string; find: string; replace: string; promise: string }[] = [
  {
    name: "the requires check is missing",
    find: `if (user.role !== "agent") return problem(c, "forbidden", "forbidden");`,
    replace: "",
    promise: "P-2",
  },
  {
    name: "the invariant is not checked on create",
    find: "if (body.amountDue < 0) return negative(c);",
    replace: "",
    promise: "P-5",
  },
];

describe.skipIf(!ENABLED)("skeleton form C under ddd conform --suite", () => {
  let work = "";
  let bundle = "";
  let loom: EnrichedLoomModel;
  const routes = () => join(bundle, "src/routes.ts");
  const run = (): Promise<GateReport> =>
    conform(loom, {
      suite: join(bundle, "tests/e2e"),
      config: {
        harnessContract: 5,
        baseUrl: `http://127.0.0.1:${PORT}`,
        server: {
          command: "npm start",
          cwd: bundle,
          env: {
            PORT: String(PORT),
            DATABASE_URL: DB,
            OIDC_ISSUER: "{issuer}",
            OIDC_CLIENT_ID: "{clientId}",
            OIDC_AUDIENCE: "{audience}",
          },
          readyPath: "/ready",
          readyTimeoutMs: 120_000,
        },
      } satisfies HarnessConfig,
    });
  const failing = (r: GateReport) =>
    r.results.filter((x) => x.verdict !== "pass").map((x) => x.promise ?? x.rule.statement);

  beforeAll(async () => {
    if (!DB) throw new Error("set LOOM_CONFORMANCE_DATABASE_URL to a Postgres the shell can use");
    work = mkdtempSync(join(tmpdir(), "loom-form-c-"));
    const src = join(work, "shop.ddd");
    copyFileSync(join(FIXTURE, "shop.ddd"), src);
    bundle = join(work, "bundle");
    execFileSync(
      "node",
      [join(REPO, "bin/cli.js"), "generate", "skeleton", src, "-o", bundle, "--form", "c"],
      { stdio: "pipe" },
    );
    for (const dir of [bundle, join(bundle, "tests/e2e")]) {
      execFileSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: dir, stdio: "pipe" });
    }
    loom = await buildLoomModel(readFileSync(src, "utf8"));
  }, 600_000);

  afterAll(() => {
    if (work && existsSync(work)) rmSync(work, { recursive: true, force: true });
  });

  it("fails the shell as generated with 501s only", async () => {
    execFileSync("npx", ["tsc", "--noEmit"], { cwd: bundle, stdio: "pipe" });
    const report = await run();
    expect(report.verdict).toBe("fail");
    // Every failure is a stub answering 501: nothing the shell itself writes
    // (sign-in, validation, start-up, the tables) fails a probe or a test.
    const failures = [
      ...report.results
        .filter((r) => r.verdict !== "pass")
        .map((r) => r.failures[0]?.message ?? ""),
      ...report.wire.map((w) => w.message),
      ...(report.suite?.tests ?? [])
        .filter((t) => t.verdict === "fail")
        .map((t) => t.message ?? ""),
    ];
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.filter((m) => !/\b501\b/.test(m))).toEqual([]);
    expect(report.suite?.error).toBeUndefined();
    expect(report.suite?.tests.some((t) => t.verdict === "fail")).toBe(true);
    // Sign-in is the shell's: the authentication probes pass on the stubs.
    const authn = report.results.filter((r) => r.rule.kind === "authn");
    expect(authn.length).toBeGreaterThan(0);
    expect(authn.every((r) => r.verdict === "pass")).toBe(true);
  }, 300_000);

  it("passes the reference fill", async () => {
    copyFileSync(join(FIXTURE, "routes.fill.ts"), routes());
    execFileSync("npx", ["tsc", "--noEmit"], { cwd: bundle, stdio: "pipe" });
    const report = await run();
    expect(failing(report)).toEqual([]);
    expect(report.wire).toEqual([]);
    expect(report.suite?.tests.length).toBeGreaterThan(0);
    expect(report.suite?.tests.every((t) => t.verdict === "pass")).toBe(true);
    expect(report.verdict).toBe("pass");
  }, 300_000);

  for (const plant of PLANTED) {
    it(`fails a fill where ${plant.name}, naming ${plant.promise}`, async () => {
      const fill = readFileSync(join(FIXTURE, "routes.fill.ts"), "utf8");
      expect(fill.includes(plant.find), `the fill no longer contains ${plant.find}`).toBe(true);
      writeFileSync(routes(), fill.split(plant.find).join(plant.replace));
      try {
        const report = await run();
        expect(report.verdict).toBe("fail");
        expect(failing(report)).toContain(plant.promise);
      } finally {
        copyFileSync(join(FIXTURE, "routes.fill.ts"), routes());
      }
    }, 300_000);
  }
});
