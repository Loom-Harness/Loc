// `ddd conform --suite <dir>`: the model's backend `test e2e` suite, run
// against the server under test with tokens from the gate's own issuer.
//
// A block's `as { role: "clerk" }` clause is literal claims in the IR, so
// every distinct principal the blocks declare is known before the run: one
// token is minted for each (the default identity with the clause's claims over
// it, the same identity a dev-stub system gives that block), and the suite
// finds its block's token by the claims' JSON (`E2E_PRINCIPAL_TOKENS`).  A
// block with no clause runs as the default identity, `E2E_BEARER_TOKEN`.

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { SuitePrincipal, SuiteReport, SuiteTest } from "../../conformance/gate.js";
import type { ProbeSet } from "../../conformance/probes.js";
import { toClaimPaths } from "../../conformance/run.js";
import {
  e2ePrincipalKey,
  e2ePrincipals,
  principalClaimObject,
  testPrincipal,
  testPrincipalShape,
} from "../../ir/plan/test-principal.js";
import type { DeployableIR, EnrichedSystemIR } from "../../ir/types/loom-ir.js";
import { e2eBaseEnvVar } from "../../system/e2e-render.js";
import { RUNTIME_ENV } from "../../util/runtime-wire-names.js";
import { serviceSlug } from "../../util/service-slug.js";
import type { GateIssuer } from "./issuer.js";

export interface SuiteArgs {
  readonly dir: string;
  readonly sys: EnrichedSystemIR;
  readonly deployable: DeployableIR;
  readonly set: ProbeSet;
  readonly baseUrl: string;
  readonly issuer: GateIssuer;
  readonly resetToken?: string;
}

/** Mint a token for every principal the system's `test e2e` blocks declare,
 *  and for the default identity of a block with no clause. */
export async function mintSuiteTokens(
  sys: EnrichedSystemIR,
  set: ProbeSet,
  issuer: GateIssuer,
): Promise<{ bearer: string; byKey: Record<string, string>; principals: SuitePrincipal[] }> {
  const shape = testPrincipalShape(sys);
  const enums = sys.subdomains.flatMap((s) => s.contexts.flatMap((c) => c.enums ?? []));
  const mint = async (declared: Parameters<typeof testPrincipal>[1]) => {
    const claims = principalClaimObject(testPrincipal(shape, declared, enums));
    return { claims, token: await issuer.mint(toClaimPaths(set, claims)) };
  };
  const principals: SuitePrincipal[] = [];
  const base = await mint(undefined);
  principals.push({ declared: null, claims: base.claims });
  const byKey: Record<string, string> = {};
  for (const [key, p] of e2ePrincipals(sys)) {
    const m = await mint(p);
    byKey[key] = m.token;
    principals.push({
      declared: Object.fromEntries(p.claims.map((c) => [c.name, c.value])),
      claims: m.claims,
    });
  }
  return { bearer: base.token, byKey, principals };
}

interface VitestJson {
  testResults?: {
    assertionResults?: {
      fullName?: string;
      title?: string;
      status?: string;
      failureMessages?: string[];
    }[];
  }[];
}

/** Run the suite in `args.dir` (`npx vitest run`) and fold its results. */
export async function runSuite(args: SuiteArgs): Promise<SuiteReport> {
  const { dir } = args;
  if (!fs.existsSync(path.join(dir, "package.json"))) {
    return { dir, principals: [], tests: [], error: `no suite at ${dir} (no package.json)` };
  }
  const minted = await mintSuiteTokens(args.sys, args.set, args.issuer);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ddd-suite-")), "results.json");
  // The suite is its own vitest project: nothing of an enclosing vitest run
  // (its worker id, mode) may leak into it.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("VITEST")),
  ) as Record<string, string>;
  const env: Record<string, string> = {
    ...inherited,
    [e2eBaseEnvVar(serviceSlug(args.deployable.name))]: args.baseUrl,
    E2E_BEARER_TOKEN: minted.bearer,
    E2E_PRINCIPAL_TOKENS: JSON.stringify(minted.byKey),
    E2E_DEV_IDP: "off",
  };
  if (args.resetToken) env[RUNTIME_ENV.testResetToken] = args.resetToken;
  const tail: string[] = [];
  // The suite covers the whole system; only the blocks run against the judged
  // server have a server to answer them (`renderE2EFile` names each block's).
  const against = ` against ${serviceSlug(args.deployable.name)}`;
  const code = await new Promise<number>((resolve) => {
    const child = spawn(
      "npx",
      ["vitest", "run", "-t", `${against}$`, "--reporter=json", `--outputFile=${out}`],
      { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const keep = (b: Buffer) => {
      tail.push(...b.toString().split("\n"));
      tail.splice(0, Math.max(0, tail.length - 20));
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("error", () => resolve(-1));
    child.on("exit", (c) => resolve(c ?? -1));
  });
  let ran: SuiteTest[] = [];
  try {
    const json = JSON.parse(fs.readFileSync(out, "utf8")) as VitestJson;
    ran = (json.testResults ?? []).flatMap(
      (f) =>
        (f.assertionResults ?? []).map((a) => ({
          name: a.fullName ?? a.title ?? "(unnamed)",
          verdict: a.status === "passed" ? "pass" : a.status === "failed" ? "fail" : "skip",
          ...(a.status === "failed" && a.failureMessages?.length
            ? { message: a.failureMessages[0]!.split("\n")[0]! }
            : {}),
        })) as SuiteTest[],
    );
  } catch {
    // No results file: vitest never ran (missing install, bad config).
  }
  const error =
    ran.length === 0
      ? `the suite produced no results (vitest exited ${code}; run \`npm install\` in ${dir}):\n${tail.join("\n")}`
      : undefined;
  // vitest lists the blocks of the other deployables as skipped.
  const tests = ran.filter((t) => t.name.endsWith(against));
  return { dir, principals: minted.principals, tests, ...(error ? { error } : {}) };
}

export { e2ePrincipalKey };
