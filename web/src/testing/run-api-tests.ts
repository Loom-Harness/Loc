// API test runner — orchestrates running the generated `e2e/*.e2e.test.ts`
// suite in the playground against the booted runtime.
//
// Steps: strip the `vitest` import, transpile TS→JS (the only
// browser-only seam — esbuild-wasm — is injected as `compile`), then
// run the suite body via `new Function` with our harness globals +
// the dispatch-backed `fetch` injected.  No bundler, no blob import.
//
// `compile` is injected so the orchestration is unit-testable with a
// plain-JS source and a fake dispatcher.

import { createHarness, runTests, type TestCase, type TestResult } from "./harness.js";
import { makeDispatchFetch } from "./fetch-dispatch.js";
import type {
  DispatchResult,
  SerializedRequest,
} from "../runtime/protocol.js";
import { type SignInPlan, signInEnv } from "../../../src/util/sign-in-plan.js";
import type { VirtualFile } from "../build/protocol.js";
import { MOCK } from "../layout/vocabulary.js";

/** TS→JS transpile (strip types).  In the app this is esbuild-wasm
 *  `transform`; in tests it can be a passthrough for plain JS. */
export type TsCompile = (ts: string) => Promise<string>;

/** Why the API suite does not run, or null when it does.  The suite's
 *  requests go to the default dispatch target (`target`: the booted backend
 *  the first frontend talks to); when that is a mock, its answers come from
 *  generated rows with no rules applied, so assertions on behaviour would
 *  fail for a reason that is not the model's. */
export function apiSuiteRefusal(target: string | null, mocks: readonly string[]): string | null {
  return target !== null && mocks.includes(target) ? MOCK.apiRefusal(target) : null;
}

/** The generated API e2e suite within a generated file tree, if the
 *  source declared any `test e2e … against <backend>` blocks. */
export function findApiTestFile(files: VirtualFile[]): VirtualFile | null {
  return (
    files.find((f) => /(^|\/)e2e\/[^/]+\.e2e\.test\.ts$/.test(f.path)) ?? null
  );
}

const VITEST_IMPORT_RE =
  /^[ \t]*import\s*\{[^}]*\}\s*from\s*["']vitest["'];?[ \t]*$/m;

export interface SuiteSignIn {
  callers: SignInPlan;
  mint: (claims: Record<string, unknown>) => Promise<string>;
}

export interface RunApiTestsOpts {
  /** Contents of the generated `e2e/<System>.e2e.test.ts`. */
  source: string;
  compile: TsCompile;
  dispatch: (req: SerializedRequest) => Promise<DispatchResult>;
  /** Whom the suite's requests are signed in as, and the identity provider that
   *  mints their tokens.  Null for a system that signs nobody in. */
  signIn?: SuiteSignIn | null;
  /** Values exposed to the suite as `process.env`. */
  env?: Record<string, string | undefined>;
}

/** Register the suite (run `describe`/`it`, NOT the test bodies) so the
 *  caller can list and run cases individually.  The returned cases'
 *  `fn`s close over the dispatch-backed `fetch`, so they're runnable
 *  on demand via `runTests`. */
export async function loadApiTests(opts: RunApiTestsOpts): Promise<TestCase[]> {
  const stripped = opts.source.replace(VITEST_IMPORT_RE, "");
  const js = await opts.compile(stripped);
  const harness = createHarness();
  const tokens = opts.signIn ? await signInEnv(opts.signIn.callers, opts.signIn.mint) : {};
  const fetchImpl = makeDispatchFetch(opts.dispatch);
  const runSuite = new Function(
    "describe",
    "it",
    "expect",
    "fetch",
    "process",
    js,
  ) as (
    describe: typeof harness.describe,
    it: typeof harness.it,
    expect: typeof harness.expect,
    fetch: typeof fetchImpl,
    process: { env: Record<string, string | undefined> },
  ) => void;
  runSuite(harness.describe, harness.it, harness.expect, fetchImpl, {
    // `E2E_DEV_IDP=off`: the suite's `fetch` is the in-worker dispatch, which
    // reaches no identity provider.
    env: { E2E_DEV_IDP: "off", ...tokens, ...opts.env },
  });
  return harness.tests;
}

export async function runApiTests(
  opts: RunApiTestsOpts,
): Promise<TestResult[]> {
  return runTests(await loadApiTests(opts));
}
