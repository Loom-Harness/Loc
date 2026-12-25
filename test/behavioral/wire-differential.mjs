// ---------------------------------------------------------------------------
// Runner-side glue for the cross-backend runtime wire differential
// (M-T9.11 slices b + c).  The pure logic lives in test/_helpers/wire-record.ts
// (fast-suite tested); this file is the thin `.mjs` wrapper the booted-backend
// runners call — load the golden, diff, apply waivers, print, gate.
//
// THE SHAPE OF THE GATE.  Slice (a) diffed the five backends against EACH OTHER
// over one heavy compose boot (nightly).  Here each backend is diffed against a
// COMMITTED canonical recording instead, which buys two things:
//
//   • an ORACLE — the golden is a reviewed answer key, so a divergence names a
//     winner.  (Slice (a)'s RS-11 finding is the cautionary tale: three
//     backends agreed and all three were wrong.)
//   • PER-PR for free — A ≡ golden ∧ B ≡ golden ⇒ A ≡ B, so the N-way diff
//     becomes N independent one-way gates, each riding a behavioral workflow
//     that already boots that backend on every PR.  No new CI boot.
//
// Env:
//   LOOM_WIRE_UPDATE=1  rebaseline — write the goldens from THIS run instead of
//                       comparing.  Deliberate + reviewable: the diff lands in
//                       the PR as a change to a checked-in file.
//   LOOM_WIRE_OFF=1     skip the gate entirely (local debugging escape hatch).
// ---------------------------------------------------------------------------

// `esbuild` is a DYNAMIC import inside `loadWireCore` for the same reason
// `cases.mjs` defers its own: it is a runner-only dependency (this directory's
// pinned `package.json`), and the fast suite imports THIS module for
// `GOLDEN_OPT_OUT` — the register that decides which cases may run ungated
// (test/behavioral/golden-coverage.test.ts).  A static import would break that
// import at resolution time.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { diffEffects, isEmptyEffects } from "../support/fakes/index.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const GOLDEN_DIR = join(HERE, "wire-golden");
const SYSTEMS_DIR = join(HERE, "systems");

// Pure registers — kept dependency-free so the fast-suite golden-coverage gate
// can import them without test/behavioral/node_modules (see registers.mjs).
import {
  GOLDEN_OPT_OUT,
  goldenPath,
  requiredGoldenCases,
  sharedSystemGoldenCases,
} from "./registers.mjs";

export { GOLDEN_OPT_OUT, goldenPath, requiredGoldenCases, sharedSystemGoldenCases };

/** The legs of the frozen backends. */
const FROZEN_LEGS = new Set(["dotnet", "dapper", "java", "python", "elixir"]);

export const WIRE_OFF = process.env.LOOM_WIRE_OFF === "1";
export const WIRE_UPDATE = process.env.LOOM_WIRE_UPDATE === "1";

/** The TS core (`wire-record.ts` + `wire-waivers.ts`) bundled once per process —
 *  the same one-shot-esbuild trick `cases.mjs` uses for `manifest.ts`, so the
 *  runners consume the fast-suite-tested source rather than a forked copy. */
let corePromise = null;
export function loadWireCore(workDir) {
  if (corePromise) return corePromise;
  corePromise = (async () => {
    const { build } = await import("esbuild");
    mkdirSync(workDir, { recursive: true });
    const shim = join(workDir, "_wire-core-entry.mts");
    writeFileSync(
      shim,
      `export * from ${JSON.stringify(join(REPO, "test/_helpers/wire-record.ts"))};\n` +
        `export { WIRE_WAIVERS } from ${JSON.stringify(join(REPO, "test/_helpers/wire-waivers.ts"))};\n`,
    );
    const outfile = join(workDir, "_wire-core.mjs");
    await build({
      entryPoints: [shim],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      logLevel: "silent",
    });
    return import(pathToFileURL(outfile).href);
  })();
  return corePromise;
}


function readGolden(caseName) {
  const p = goldenPath(caseName);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

function writeGolden(caseName, backend, entries, effects) {
  mkdirSync(GOLDEN_DIR, { recursive: true });
  // `effects` is written only when the case's fakes observed something, so a
  // case with no external service keeps the golden shape it always had.
  const golden = { case: caseName, oracle: backend, entries, ...(isEmptyEffects(effects) ? {} : { effects }) };
  writeFileSync(goldenPath(caseName), `${JSON.stringify(golden, null, 2)}\n`);
}

/**
 * The `effects` half of the gate: what the case's fake services observed
 * (test/support/fakes/) against the golden's `effects` section.  Every
 * divergence gates — there is no waiver for an effect, because the effect is
 * the observable the case exists to pin.
 */
export function gateEffects(backend, caseName, golden, actual) {
  const divergences = diffEffects(golden, actual);
  if (!divergences.length) {
    return { gating: [], report: isEmptyEffects(actual) ? "" : `  ⟐ effects: ${Object.keys(actual).join(", ")} match the golden` };
  }
  const show = (v) => (v === undefined ? "(absent)" : JSON.stringify(v));
  return {
    gating: divergences,
    report: [
      `  ✗ effects: ${divergences.length} divergence(s) from the golden for ${backend} on ${caseName}:`,
      ...divergences.slice(0, 12).map((d) => `      ${d.path}: golden ${show(d.golden)}, actual ${show(d.actual)}`),
    ].join("\n"),
  };
}

/**
 * Compare one case's recording against its golden.
 *
 * Returns `{ gating, waived, report, usedWaivers, skipped }`.  `gating > 0` is a
 * gate failure the caller folds into its exit code; `skipped` means there is no
 * golden for this case (and it isn't a required one), so nothing was asserted.
 */
export async function gateWireRecording({ backend, caseName, entries, effects, workDir }) {
  const none = { gating: [], waived: [], usedWaivers: new Set(), skipped: true, report: "" };
  if (WIRE_OFF) return none;

  const core = await loadWireCore(workDir);

  if (WIRE_UPDATE) {
    writeGolden(caseName, backend, entries, effects);
    return {
      ...none,
      skipped: false,
      report: `  ⟐ wire: golden rebaselined from ${backend} (${entries.length} requests)`,
    };
  }

  const golden = readGolden(caseName);
  if (!golden) {
    const { optedOut, shared } = requiredGoldenCases();
    if (optedOut.has(caseName)) return none;
    const kindOfCase = shared.includes(caseName) ? `shared system "${caseName}"` : `case "${caseName}"`;
    return {
      gating: [{ seq: -1, request: "(recording)", kind: "request-count", path: "$", golden: undefined, actual: entries.length }],
      waived: [],
      usedWaivers: new Set(),
      skipped: false,
      report:
        `  ✗ wire: no golden for ${kindOfCase} — every case the tier records is\n` +
        `      compared.  Capture one with:  LOOM_WIRE_UPDATE=1 node run.mjs ${caseName}\n` +
        "      (or add a signed entry to GOLDEN_OPT_OUT in wire-differential.mjs).",
    };
  }

  const oracle = FROZEN_LEGS.has(backend)
    ? core.goldenForFrozenLists(golden.entries, entries)
    : golden.entries;
  const divergences = core.diffRecording(oracle, entries);
  const split = core.applyWaivers(divergences, backend, caseName, core.WIRE_WAIVERS);
  const fx = gateEffects(backend, caseName, golden.effects, effects);
  return {
    gating: [...split.gating, ...fx.gating],
    waived: split.waived,
    usedWaivers: split.usedWaivers,
    skipped: false,
    report: [core.renderWireReport(backend, caseName, split), fx.report].filter(Boolean).join("\n"),
  };
}

/**
 * Run-level ratchet: waivers that apply to this backend but matched nothing
 * across every case that ran are STALE — the divergence they excuse is fixed,
 * so the entry must go.  Without this the registry only ever grows and stops
 * meaning anything (the same anti-slack rule as the M-T9.8 allowlist ratchet).
 */
export async function reportStaleWaivers({ backend, ranCases, usedWaivers, workDir, owns }) {
  if (WIRE_OFF || WIRE_UPDATE) return { stale: [], report: "" };
  const core = await loadWireCore(workDir);
  let stale = core.staleWaivers(core.WIRE_WAIVERS, backend, ranCases, usedWaivers);
  const lines = [];
  // A sharded run (`owns` = this shard's cases) sees only its slice, so it can
  // judge a waiver only when all of the waiver's cases are its own.  A waiver
  // with no `cases`, or with cases on different shards, would read as stale on
  // a shard that never ran the case using it, and as live on none: it FAILS
  // instead, so the ratchet is never silently off.
  const unjudgeable = owns
    ? core.WIRE_WAIVERS.filter(
        (w) =>
          w.backends.includes(backend) &&
          (!w.cases || (w.cases.some(owns) && !w.cases.every(owns))),
      )
    : [];
  if (owns) stale = stale.filter((w) => w.cases);
  if (unjudgeable.length) {
    lines.push(
      `\n✗ wire: ${unjudgeable.length} waiver(s) for ${backend} that a sharded run cannot judge — scope`,
      "  each to `cases` on one shard (test/behavioral/shard.mjs), or run the leg unsharded:",
      ...unjudgeable.map((w) => `    - ${w.backends.join(",")} @ ${w.path} — ${w.reason}`),
    );
  }
  if (stale.length) {
    lines.push(
      `\n✗ wire: ${stale.length} STALE waiver(s) for ${backend} — the divergence they excuse no`,
      "  longer occurs. Delete them from test/_helpers/wire-waivers.ts:",
      ...stale.map((w) => `    - ${w.backends.join(",")} @ ${w.path} — ${w.reason}`),
    );
  }
  return { stale: [...stale, ...unjudgeable], report: lines.join("\n") };
}

/**
 * The whole gate for one runner, as a two-call object — so all SEVEN runner
 * legs (five backends + the dapper/mikroorm persistence adapters) share ONE
 * implementation instead of seven copies of the same bookkeeping.
 *
 *   const wire = makeWireGate("java", WORK);
 *   …per case…  await wire.check(c.name, out.wire, out.results)
 *   …at the end… const bad = await wire.finish()   // fold into the exit code
 */
export function makeWireGate(backend, workDir, { owns = () => true, sharded = false } = {}) {
  const usedWaivers = new Set();
  const ranCases = [];
  let gating = 0;
  return {
    /**
     * Compare one case's recording; prints its own line, returns the count.
     * `expectFailure` marks a tracked expected-failure cell: the count is
     * returned for the case loop to settle and kept out of the run's total.
     *
     * `results` (optional) is the case's test outcomes.  A recording is only
     * MEANINGFUL when the api tier actually completed: a failed or half-run
     * suite makes fewer requests, which the differ would faithfully report as a
     * `request-count` divergence — technically true, but it restates a failure
     * the runner is already gating on and buries the real error. So a failed
     * tier is noted and skipped, never re-diagnosed.
     *
     * A `skip` is NOT such a failure and must not disable the gate.  It used to:
     * the predicate was `status !== "pass"`, and #2515's authz ladder reports
     * `skip` for an arm the case's auth flavour cannot express (a dev-stub
     * system has no anonymous caller).  From that day every `auth-simple` run on
     * every backend printed "the tier did not pass" and compared NOTHING — the
     * whole golden, not just the ladder — while reading like a deliberate skip.
     * A silently-off gate is worse than an absent one, so the predicate names
     * the failing statuses instead of everything that isn't a pass: a new
     * outcome has to be classified deliberately rather than turning the gate off
     * by default.
     */
    async check(caseName, entries, results, { expectFailure = false, effects } = {}) {
      if (WIRE_OFF) return 0;
      // No recording at all ⇒ the api tier never ran (a boot/infra failure the
      // runner has ALREADY counted as an errored case).
      if (entries == null) return 0;
      if (results?.some((r) => r.status === "fail" || r.status === "error")) {
        process.stdout.write(
          "  ⟐ wire: skipped — the tier did not pass, so its recording is not comparable\n",
        );
        return 0;
      }
      const res = await gateWireRecording({ backend, caseName, entries, effects, workDir });
      if (res.report) process.stdout.write(`${res.report}\n`);
      if (res.skipped) return 0;
      // A tracked expected failure (BEHAVIOURAL_XFAIL) is settled by the case
      // loop, which needs the divergence count to judge it — but its
      // divergences are not the run's, and a waiver it happens to match must
      // not be kept alive by a case that is known to be wrong.
      if (expectFailure) return res.gating.length;
      ranCases.push(caseName);
      for (const i of res.usedWaivers) usedWaivers.add(i);
      gating += res.gating.length;
      return res.gating.length;
    },
    /** Run-level ratchet + summary. Non-zero ⇒ the runner must exit non-zero. */
    async finish() {
      if (WIRE_OFF) {
        process.stdout.write("\nwire differential: SKIPPED (LOOM_WIRE_OFF=1)\n");
        return 0;
      }
      if (WIRE_UPDATE) {
        process.stdout.write("\nwire differential: goldens REBASELINED (LOOM_WIRE_UPDATE=1)\n");
        return 0;
      }
      const { stale, report } = await reportStaleWaivers({
        backend,
        ranCases,
        usedWaivers,
        workDir,
        owns: sharded ? owns : undefined,
      });
      if (report) process.stdout.write(`${report}\n`);
      // The same ratchet, one level up: an opt-out whose case now HAS a golden
      // (or no longer runs) is excusing nothing, and a list that only grows
      // stops meaning anything — exactly the failure the waiver registry guards
      // against.
      // A sharded run judges only the opt-outs whose case it owns (a case no
      // shard runs is owned by the first, shard.mjs).
      const staleOptOuts = GOLDEN_OPT_OUT.filter(
        (o) => owns(o.case) && (!ranCases.includes(o.case) || existsSync(goldenPath(o.case))),
      );
      if (staleOptOuts.length) {
        process.stdout.write(
          `\n✗ wire: ${staleOptOuts.length} STALE golden opt-out(s) — the case now has a\n` +
            "  golden, or no longer runs. Delete them from GOLDEN_OPT_OUT in\n" +
            "  test/behavioral/wire-differential.mjs:\n" +
            `${staleOptOuts.map((o) => `    - ${o.case} — ${o.reason}`).join("\n")}\n`,
        );
      }
      const bad = gating + stale.length + staleOptOuts.length;
      process.stdout.write(
        `\nwire differential (${backend}): ${ranCases.length} case(s) compared to golden, ` +
          `${gating} divergence(s)${stale.length ? `, ${stale.length} stale waiver(s)` : ""}` +
          `${staleOptOuts.length ? `, ${staleOptOuts.length} stale opt-out(s)` : ""}\n`,
      );
      return bad;
    },
  };
}

/** The recorder source spliced into each runner's bundled entry.  Wraps the ONE
 *  dispatch chokepoint so request N is captured on every backend identically;
 *  the ordinal is the alignment key (ids are not — they differ per run). */
export function recorderPreamble() {
  return `import { toWireEntry as __toWireEntry, isInfraRequest as __isInfraRequest } from ${JSON.stringify(join(REPO, "test/_helpers/wire-record.ts"))};
import { BASELINE_SECURITY_HEADERS as __BASELINE_SECURITY_HEADERS, HSTS_HEADER as __HSTS_HEADER, SECURE_TRANSPORT_ENV as __SECURE_TRANSPORT_ENV, SECURE_TRANSPORT_OFF_VALUES as __SECURE_TRANSPORT_OFF_VALUES } from ${JSON.stringify(join(REPO, "src/util/security-headers.ts"))};
const __wire = [];
// The raw URLs, kept beside the recording rather than derived from it: the
// recorded \`path\` is TEMPLATED (\`/api/x/{id}\`), which is right for aligning
// two runs and useless as a URL to request.  Not itself compared.
const __urls = [];
// The request bodies, index-aligned with \`__urls\` — what the empty-command-body
// probe below reads to find a parameterless command.  Not itself compared.
const __bodies = [];
// The credentials the tier itself used.  Without them the probes below measure the
// AUTH arm instead of the framework arm on any \`auth {}\` system — and the two
// disagree across backends for a reason that has nothing to do with RS-9 (node
// mounts auth as \`app.use("*", …)\` ahead of routing, so an unauthenticated
// miss is 401; phoenix routes first, so it is 404).  Forwarding them keeps the
// probe pointed at the thing it is meant to measure.
let __authHeaders = {};
// Whether each recorded request carried an \`If-Match\` precondition, index-aligned
// with \`__urls\` — what the two-writer probe below reads to find a checked write.
const __ifMatched = [];
// The dispatch UNDER the recorder, for the requests the two-writer probe fires
// concurrently: their completion order is a race, so the probe records them
// itself, in a canonical order.
let __rawDispatch = null;
// Drops the dispatch the recorder holds.  An in-process runner imports each
// case's bundle as an ES module, which is never unloaded, so a dispatch left
// here keeps that case's app, its db and the database's memory alive for the
// rest of the run.
const __releaseDispatch = () => { __rawDispatch = null; };
// Outcomes of the probes that assert (rather than only record), appended to the
// runner's results so the expected-failure register settles them per test.
const __probeResults = [];
// ── the baseline security-header probe ──────────────────────────────────────
// Every response a backend sends carries the shared baseline security headers
// (src/util/security-headers.ts), and Strict-Transport-Security exactly when
// the deploy flag says the service is behind TLS.  Checked on EVERY recorded
// response — successes, refusals, the framework-fault probes' 404/405/400s —
// because the defect this catches is a header set that one layer (an error
// handler, a static mount) answers around.  The booted server inherits this
// process's environment, so the flag is read from here.  Asserting only: no
// request is added, so no golden ordinal moves.
const __secureTransport = !__SECURE_TRANSPORT_OFF_VALUES.includes(
  String(process.env[__SECURE_TRANSPORT_ENV] ?? "").trim().toLowerCase(),
);
const __headerGaps = [];
const __checkSecurityHeaders = (req, r) => {
  const got = {};
  for (const [k, v] of Object.entries(r.headers ?? {})) got[k.toLowerCase()] = String(v);
  const gaps = [];
  for (const [name, value] of __BASELINE_SECURITY_HEADERS) {
    const have = got[name.toLowerCase()];
    if (have !== value) gaps.push(name + " is " + JSON.stringify(have ?? null) + ", not " + JSON.stringify(value));
  }
  const hsts = got[__HSTS_HEADER[0].toLowerCase()];
  if (__secureTransport && hsts !== __HSTS_HEADER[1]) {
    gaps.push(__HSTS_HEADER[0] + " is " + JSON.stringify(hsts ?? null) + ", not " + JSON.stringify(__HSTS_HEADER[1]));
  }
  if (!__secureTransport && hsts !== undefined) {
    gaps.push(__HSTS_HEADER[0] + " is sent although " + __SECURE_TRANSPORT_ENV + " is off");
  }
  if (gaps.length) {
    let path = req.url;
    try { path = new URL(req.url).pathname; } catch { /* keep the raw url */ }
    __headerGaps.push(req.method + " " + path + " → " + r.status + ": " + gaps.join("; "));
  }
};
const __securityHeaderResult = () => {
  if (__wire.length === 0) return;
  __probeResults.push({
    tier: "probe",
    name: "baseline security headers on every response",
    status: __headerGaps.length === 0 ? "pass" : "fail",
    ...(__headerGaps.length === 0
      ? {}
      : { error: __headerGaps.length + " response(s) without them, first: " + __headerGaps.slice(0, 3).join(" | ") }),
  });
};
const __record = (dispatch) => {
  __rawDispatch = dispatch;
  return async (req) => {
    const out = await dispatch(req);
    try {
      const r = out?.response;
      // The emitted suite calls the dev-only state reset before every test.
      // It is infra, not the domain wire, and recording it would put an extra
      // entry in front of every block and shift every seq after it.
      if (r && !__isInfraRequest(req.url)) {
        __urls.push(req.url);
        __bodies.push(req.body);
        __ifMatched.push(Object.keys(req.headers ?? {}).some((k) => /^if-match$/i.test(k)));
        // A request made under a test's \`as { … }\` principal carries other
        // dev claims than the runner's own; the ladder and the probes keep
        // authenticating as the runner's principal, so its claims stand in.
        // A test's \`in { tenant, reason }\` switch is the test's own, not a
        // credential: the ladder and the probes operate in the home tenant.
        for (const [k, v] of Object.entries(req.headers ?? {})) {
          if (/^content-(type|length)$/i.test(k)) continue;
          if (/^x-(tenant-context|access-reason)$/i.test(k)) continue;
          __authHeaders[k] =
            /^x-dev-claims$/i.test(k) && typeof DEV_CLAIMS === "string"
              ? Buffer.from(DEV_CLAIMS).toString("base64")
              : v;
        }
        __wire.push(__toWireEntry(__wire.length, req.method, req.url, r.status, r.body ?? ""));
        __checkSecurityHeaders(req, r);
      }
    } catch { /* recording must never affect the tier's pass/fail */ }
    return out;
  };
};

// ── framework-fault probes (RS-9) ───────────────────────────────────────────
// The emitted e2e suites only ever request what the API serves, so the wire
// golden ran five legs green while a wrong verb, an unknown path and an
// unreadable body answered five different shapes across three statuses.  These
// three requests go through the SAME dispatch, so they are recorded, diffed and
// waivable exactly like every other entry — no new boot, no new workflow.
//
// The target is taken from what the tier already requested: the first plain
// \`/api/<collection>\` it hit.  That keeps the probe backend-agnostic (the HTTP
// runners have only a base URL; there is no router to introspect) and skips a
// case that never makes such a call rather than guessing a path.
//
// PATCH is the wrong verb because no emitter produces a PATCH route — the REST
// surface is GET/POST/DELETE — so the mismatch is guaranteed rather than
// dependent on the fixture.  If the tier DID use PATCH on that path (an
// explicit \`route PATCH …\` api), the probe steps aside rather than assert a
// mismatch that isn't one.
// \`opts.auth\` — whether this case's deployable declares \`auth: required\` at
// all.  Passed in by the runner (which knows) rather than sniffed from the
// recorded headers (which cannot tell): the emitted suite forwards
// \`x-dev-claims\` on EVERY case, inert where nothing reads it, so a header
// test would probe \`/api/auth/me\` on the ~35 auth-less cases too and freeze a
// 404 that \`/__loom_no_such_path\` already pins in every one of their goldens.
//
// The security-header verdict is settled here, after the last probe, whichever
// way the probes end: every response recorded so far has been checked.
const __frameworkProbes = async (dispatch, opts = {}) => {
  try {
    await __frameworkProbesRun(dispatch, opts);
  } finally {
    __securityHeaderResult();
  }
};
const __frameworkProbesRun = async (dispatch, opts = {}) => {
  const paths = __urls.map((u) => { try { return new URL(u); } catch { return null; } }).filter(Boolean);
  const collection = paths.find((u) => /^\\/api\\/[^/]+$/.test(u.pathname));
  if (!collection) return;
  const usedPatch = __wire.some((e) => e.method === "PATCH");
  const origin = collection.origin;
  const json = { ...__authHeaders, "content-type": "application/json" };
  if (!usedPatch) {
    await dispatch({ method: "PATCH", url: origin + collection.pathname, headers: json, body: "{}" });
  }
  await dispatch({ method: "GET", url: origin + "/__loom_no_such_path", headers: { ...__authHeaders } });
  // The malformed-body probe fires only where POST is actually SERVED on this
  // collection — evidenced by the tier's own successful POST to it.
  //
  // Its subject is the BODY PARSER.  On a collection that serves no POST it
  // cannot reach the parser at all: it measures whichever layer answers first,
  // and the backends legitimately differ there — node routes before reading the
  // body and answers 405, elixir parses at the endpoint (BodyParser is plugged
  // in endpoint.ex, ahead of the router) and answers 400.  Both are RFC-legal,
  // so a probe that lands on an unserved POST is measuring a DIFFERENT THING on
  // each backend, which is not a test of its subject.  Measured on
  // \`corpus/handler-triad\`, whose create-less \`Order\` serves no POST: it was
  // the only one of 63 cases where this fired, and it cost that case its whole
  // behavioural tier (M-T6.73).
  //
  // This is the same step-aside \`usedPatch\` above already makes, for the same
  // reason, so it restores a convention rather than adding an exemption.
  //
  // The condition is derived from the CASE, never from the response: the tier's
  // request sequence is one emitted file replayed against every backend, so
  // every leg reaches the same verdict and the recordings keep the same LENGTH.
  // Deciding per-response (drop it when the answer is 405) would have node skip
  // the entry and elixir keep it, shifting every later ordinal — the probes are
  // appended precisely so they never do that.
  //
  // \`__wire\` and \`__urls\` are pushed together, so they are index-aligned; the
  // recorded path is templated, which is why the RAW url is what gets compared.
  // A 2xx is required: a POST the tier made that was itself refused is no
  // evidence the method is served.
  const tierPostedHere = __wire.some((e, i) => {
    if (e.method !== "POST" || e.status < 200 || e.status >= 300) return false;
    try {
      return new URL(__urls[i]).pathname === collection.pathname;
    } catch {
      return false;
    }
  });
  if (tierPostedHere) {
    await dispatch({ method: "POST", url: origin + collection.pathname, headers: json, body: "{not json" });
  }
  await __absentReadProbes(dispatch);
  // The AUTH arm, which no recording ever reached: an emitted suite always
  // authenticates successfully, which is how all five backends came to answer
  // 401 outside the RFC 7807 contract, two of them in text/plain, and none of
  // them with the WWW-Authenticate header RFC 9110 makes mandatory.
  //
  // The session probe, anonymously.  /api/auth/me is emitted by every
  // auth-bearing backend and is deliberately NOT on the middleware's bypass
  // list, so it is the one path guaranteed to reach authentication with no id,
  // no body and no dependence on the fixture's shape:
  //
  //   auth system -> 401 + the RFC 7807 body this probe exists to pin
  //   no auth     -> 404, the framework miss, equally fixed
  //
  // The two shapes tried before both asserted more than that.  An anonymous
  // GET of the collection coupled the golden to END-OF-TIER DATA (seeding's
  // fixture rows, an operation-returns version counter).  A by-id GET with a
  // fixed all-zero uuid assumed every aggregate keys on a uuid — elixir raised
  // ArgumentError and answered 500 for an id its type could not parse, which
  // is a real defect but not this probe's subject.
  //
  // Only on an \`auth: required\` deployable — but on EITHER flavour now, not
  // only OIDC (#2548).  What the anonymous probe records differs by flavour,
  // and both answers are wire contracts worth freezing:
  //
  //   oidc  -> 401 + the RFC 7807 body above
  //   stub  -> 200 + the dev stub's BUILT-IN principal
  //
  // The stub arm was excluded while it was undecided what that 200 should say:
  // a dev-stub \`auth {}\` system (no \`oidc\` block) fabricates a principal for
  // ANY caller, and the answer diverged — phoenix's identity was a fixed
  // \`%{"id","role","permissions"}\` claim map read by declared field name, so it
  // filled a field NAMED \`role\` and nulled every other one the other four
  // backends filled from the declared \`user { … }\` shape.  That is now decided
  // (the stub serialises the declared shape, one type-shaped value per declared
  // field) and this probe is what holds it: the identity is exactly what a
  // frontend's \`auth: ui\` guard reads, and nothing else in the tier ever
  // requests it.
  //
  // Deliberately WITHOUT the tier's credentials, on both arms: the header would
  // hand the stub an override (\`DEV_CLAIMS\`) and record that instead of the
  // built-in identity, which is the half that had nothing pinning it.
  //
  // A no-auth system is still skipped for free and loses nothing: its
  // \`/api/auth/me\` 404 is the same framework miss \`/__loom_no_such_path\`
  // already pins.
  if (opts.auth) {
    await dispatch({ method: "GET", url: origin + "/api/auth/me", headers: {} });
  }
  // ── the absent-FILE probe (M-T6.39) ───────────────────────────────────────
  // \`GET /files/{key}\` is a root-mounted read like the two above, and it had the
  // same blind spot for the same reason — the \`test e2e\` DSL speaks
  // \`api.<agg>.<op>\`, so no emitted suite can ask for an object key that does
  // not exist. It shipped a FOURTH envelope shape, wrong on all five backends
  // at once: node/python/elixir \`{"error":"not found"}\` as plain
  // \`application/json\`, dotnet/java bodiless (then filled by
  // \`UseStatusCodePages\` / the container with the FRAMEWORK-miss sentence "no
  // route for GET /files/…", which is a lie — the route exists, the object does
  // not). Every golden was green throughout, because none reached the route.
  //
  // \`opts.files\` — whether this case's deployable mounts the pair at all,
  // decided by the runner via \`fileProbesOf\` (cases.mjs), the same shape as
  // \`opts.auth\` above. Without the gate this would fire on the ~48 cases that
  // mount no such route and freeze 48 copies of the framework miss
  // \`/__loom_no_such_path\` already pins.
  //
  // Fired LAST in this function, after the auth probe, so it can only APPEND a
  // trailing ordinal — never shift one an existing golden aligns on.
  if (opts.files) {
    const files = origin + (opts.filesBase ?? "") + "/files";
    await dispatch({ method: "GET", url: files + "/__loom_absent", headers: { ...__authHeaders } });
    // The upload with no \`file\` part: a multipart POST carrying only another
    // field.  Like the absent read, no \`test e2e\` step can send it (the DSL
    // speaks \`api.<agg>.<op>\`, JSON only), so it rides the probe tier and is
    // diffed against the golden on every leg.  Every backend answers the same
    // RFC 9457 400 \`problem.malformed-body\`.
    await dispatch({
      method: "POST",
      url: files,
      headers: { ...__authHeaders, "content-type": "multipart/form-data; boundary=loomb" },
      body: '--loomb\\r\\nContent-Disposition: form-data; name="other"\\r\\n\\r\\nx\\r\\n--loomb--\\r\\n',
    });
  }
  await __emptyCommandBodyProbes(dispatch);
  await __twoWriterProbe(dispatch);
  if (opts.files?.collection) await __fileRoundTripProbe(origin, { ...opts.files, files: (opts.filesBase ?? "") + "/files" });
};

// ── the stored-file probe ──────────────────────────────────────────────────
// A row may only name a file its writer uploaded or may read, and the
// \`test e2e\` DSL cannot upload one, so no emitted suite stores a \`File\`.
// This uploads one through \`POST /files\`, stores the FileRef the server
// answered on a row, and reads it back by id, in the list, through the
// projection and as bytes: a reference column that is written or read as text
// answers a string, a null or a 500 here.
//
// \`target\` names the routes (registers.mjs \`FILE_ROUND_TRIPS\`).  Off the
// recorder: a minted key is random, and the subject is what comes back, not
// how a stranger's golden spells it.
const __fileRoundTripProbe = async (origin, target) => {
  const problems = [];
  const send = async (method, path, body, contentType = "application/json") => {
    const headers = { ...__authHeaders, ...(body === undefined ? {} : { "content-type": contentType }) };
    const r = await __rawDispatch({ method, url: origin + path, headers, body });
    const text = r?.response?.body ?? "";
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r?.response?.status ?? 0, text, json };
  };
  const upload = async (content) => {
    const r = await send("POST", target.files,
      '--loomb\\r\\nContent-Disposition: form-data; name="file"; filename="spec.txt"\\r\\nContent-Type: text/plain\\r\\n\\r\\n' + content + "\\r\\n--loomb--\\r\\n",
      "multipart/form-data; boundary=loomb");
    if (r.status !== 201 || typeof r.json?.key !== "string") problems.push("upload answered " + r.status + " " + r.text);
    return r.json;
  };
  // Key order is not part of the contract: a JSONB column does not keep it.
  const same = (a, b) => {
    const flat = (v) => JSON.stringify(Object.entries(v ?? {}).sort(([x], [y]) => (x < y ? -1 : 1)));
    return typeof a === "object" && a !== null && flat(a) === flat(b);
  };
  const readsBack = async (id, ref, content, when) => {
    const rowsOf = (j) => (Array.isArray(j) ? j : (j?.items ?? []));
    const byId = await send("GET", target.collection + "/" + id);
    const list = await send("GET", target.collection);
    const projection = await send("GET", target.projection);
    for (const [where, r, row] of [
      ["by id", byId, byId.json],
      ["in the list", list, rowsOf(list.json).find((x) => x.id === id)],
      ["through the projection", projection, rowsOf(projection.json).find((x) => x[target.label] === when)],
    ]) {
      if (!same(row?.[target.field], ref)) problems.push(when + ": read " + where + " answered " + r.status + " " + r.text);
    }
    const bytes = await send("GET", target.files + "/" + ref.key);
    if (bytes.status !== 200 || bytes.text !== content) problems.push(when + ": the bytes answered " + bytes.status + " " + bytes.text);
  };
  const first = await upload("first file");
  const second = await upload("second file");
  if (problems.length === 0) {
    const made = await send("POST", target.collection, JSON.stringify({ [target.label]: "created", [target.field]: first }));
    const id = made.json?.id;
    if (made.status !== 201 || !id) problems.push("create answered " + made.status + " " + made.text);
    else {
      await readsBack(id, first, "first file", "created");
      const changed = await send("POST", target.collection + "/" + id + "/update", JSON.stringify({ [target.label]: "replaced", [target.field]: second }));
      if (changed.status >= 300) problems.push("update answered " + changed.status + " " + changed.text);
      await readsBack(id, second, "second file", "replaced");
    }
  }
  __probeResults.push({
    tier: "probe",
    name: "an uploaded File is stored on a row and read back by id, in the list, through a projection and as bytes",
    status: problems.length === 0 ? "pass" : "fail",
    ...(problems.length === 0 ? {} : { error: problems.join("; ") }),
  });
};

// ── the two-writer probe (the \`checksVersion\` concurrency contract) ─────────
// Two clients read the same row, both write it carrying the version they read
// as \`If-Match\`, at the same moment.  Exactly one may win; the other answers the
// RS-40 409, whatever the timing — the loser is refused by the think-time check
// when the winner committed first, and by the write-time guard when both loaded
// before either saved.  A backend that only checks the header against the row it
// just loaded, and then saves without the guard, lets both through and loses a
// write (#3521).  No emitted suite can say this: the \`test e2e\` DSL is strictly
// sequential.
//
// The target is the first write the tier itself sent WITH an \`If-Match\` and
// got a 2xx for — evidence the route reads the header and the body is accepted —
// replayed on the same row with the same body.  A case whose tier deleted that
// row is skipped (there is nothing left to write).  Derived from the CASE, so
// every leg fires the same probe and records the same number of entries.
//
// Each pair's two answers are recorded in a canonical order (by status, then
// body) rather than in completion order, which is a race; the reads between
// pairs are recorded as usual and show the version moving by one per pair.
const __TWO_WRITER_PAIRS = 5;
const __twoWriterProbe = async (dispatch) => {
  let i = -1;
  for (let j = 0; j < __wire.length; j++) {
    const e = __wire[j];
    if (__ifMatched[j] && e.method === "POST" && e.status >= 200 && e.status < 300) { i = j; break; }
  }
  if (i < 0 || !__rawDispatch) return;
  let u;
  try { u = new URL(__urls[i]); } catch { return; }
  const m = /^(\\/api\\/[^/]+\\/[^/]+)\\/[^/]+$/.exec(u.pathname);
  if (!m) return;
  const rowPath = m[1];
  const deleted = __wire.some((e, j) => {
    if (e.method !== "DELETE") return false;
    try { return new URL(__urls[j]).pathname === rowPath; } catch { return false; }
  });
  if (deleted) return;
  const headers = {};
  for (const [k, v] of Object.entries(__authHeaders)) if (!/^if-match$/i.test(k)) headers[k] = v;
  const name = "two writers with the same If-Match: exactly one 409 per pair (" + u.pathname.replace(/\\/[0-9a-f-]{36}(?=\\/|$)/gi, "/{id}") + ")";
  const problems = [];
  const versions = [];
  const readVersion = async () => {
    const r = await dispatch({ method: "GET", url: u.origin + rowPath, headers: { ...headers } });
    try { return JSON.parse(r?.response?.body ?? "")?.rowVersion; } catch { return undefined; }
  };
  for (let p = 0; p < __TWO_WRITER_PAIRS; p++) {
    const v = await readVersion();
    versions.push(v);
    if (typeof v !== "number") { problems.push("pair " + (p + 1) + ": the read carries no numeric version"); break; }
    const req = () => ({
      method: "POST",
      url: __urls[i],
      headers: { ...headers, "content-type": "application/json", "if-match": '"' + v + '"' },
      body: __bodies[i] ?? "{}",
    });
    // Two reads in flight together first, unrecorded: an HTTP client keeps one
    // idle keep-alive connection per finished request, so without this the
    // second writer pays a fresh connect and reaches the server after the first
    // has already committed — the pair would test the think-time check only.
    const warm = () => __rawDispatch({ method: "GET", url: u.origin + rowPath, headers: { ...headers } });
    await Promise.all([warm(), warm()]);
    const both = await Promise.all([__rawDispatch(req()), __rawDispatch(req())]);
    const answers = both
      .map((o) => ({ status: o?.response?.status ?? 0, body: o?.response?.body ?? "" }))
      .sort((a, b) => a.status - b.status || (a.body < b.body ? -1 : a.body > b.body ? 1 : 0));
    for (const a of answers) {
      __urls.push(__urls[i]);
      __bodies.push(__bodies[i]);
      __ifMatched.push(true);
      __wire.push(__toWireEntry(__wire.length, "POST", __urls[i], a.status, a.body));
    }
    const won = answers.filter((a) => a.status >= 200 && a.status < 300).length;
    const lost = answers.filter((a) => a.status === 409).length;
    if (won !== 1 || lost !== 1) problems.push("pair " + (p + 1) + ": " + answers.map((a) => a.status).join(", "));
  }
  const last = await readVersion();
  versions.push(last);
  // One winner per pair moves the version by exactly one per pair; anything
  // else means a write was lost or applied twice.
  if (problems.length === 0 && last !== versions[0] + __TWO_WRITER_PAIRS) {
    problems.push("version moved " + versions[0] + " → " + last + " over " + __TWO_WRITER_PAIRS + " pairs");
  }
  __probeResults.push({
    tier: "probe",
    name,
    status: problems.length === 0 ? "pass" : "fail",
    ...(problems.length === 0 ? {} : { error: problems.join("; ") }),
  });
};

// The instance command \`raw\` calls (\`/api/<rows>/<id>/<op>\`), on an id no row
// has, or null.  The middle segment must be an id: a handler's route may have
// any text there (\`/invoices/remind/{email}\`).
const __absentCommandUrl = (raw) => {
  let u;
  try { u = new URL(raw); } catch { return null; }
  const m = /^(\\/api\\/[^/]+)\\/([^/]+)\\/([^/]+)$/.exec(u.pathname);
  if (!m || m[1] === "/api/workflows" || m[1] === "/api/projections") return null;
  const absent = __absentKey(m[2]);
  return absent === "__loom_absent" ? null : u.origin + m[1] + "/" + absent + "/" + m[3];
};

// ── the empty-command-body probes (RS-39) ──────────────────────────────────
// An emitted suite calls a parameterless command (\`operation confirm()\`, a
// workflow started with no input) with the body \`{}\` — so no recording ever
// sent what a caller with nothing to say actually sends: NO body.  Five
// backends answered that request four ways (415, 400, 422, a 2xx, and a 500
// for a body the action never read) with every golden green.
//
// The target is the FIRST instance command (\`/api/<aggs>/<id>/<op>\`) the tier
// itself POSTed \`{}\` to and got a 2xx, and that refuses an absent id — evidence the route is served and
// takes nothing — re-requested three ways AGAINST AN ABSENT ID: with no body
// and no Content-Type, with \`Content-Type: application/json\` and zero bytes,
// and with \`{}\` under a foreign media type.  The body is judged before the row
// is loaded, so the first two answer the 404 a \`{}\` earns for that id and the
// third the declared 415.  The absent id keeps the probe free of side effects:
// re-running the command on the tier's own row would move its state, and with
// it every authorization-ladder read recorded after this.
//
// Derived from the CASE (the tier's request sequence is one emitted file), so
// every leg fires the same probes and the recordings keep the same length.
// Fired LAST in this function, so it only appends trailing ordinals.
const __emptyCommandBodyProbes = async (dispatch) => {
  // A handler's route can answer an id with no row (an archive of whatever the
  // bin holds), so the probe goes on to the next route until one refuses.
  const tried = new Set();
  const requests = __wire.length;
  for (let i = 0; i < requests; i++) {
    const e = __wire[i];
    if (e.method !== "POST" || e.status < 200 || e.status >= 300 || __bodies[i] !== "{}") continue;
    const url = __absentCommandUrl(__urls[i]);
    if (!url || tried.has(url)) continue;
    tried.add(url);
    const bare = __wire.length;
    await dispatch({ method: "POST", url, headers: { ...__authHeaders } });
    await dispatch({ method: "POST", url, headers: { ...__authHeaders, "content-type": "application/json" }, body: "" });
    await dispatch({ method: "POST", url, headers: { ...__authHeaders, "content-type": "text/plain" }, body: "{}" });
    if (__wire[bare].status >= 400) break;
  }
  // The missing-parameter probe: the first instance command the tier sent a
  // ONE-key body to, re-sent \`{}\` against an absent id.  A required parameter
  // left out is refused at the wire — 422 with one \`errors[]\` entry,
  // \`{ pointer: "/<key>", message: "<key> is required" }\`, before the row is loaded — on
  // every backend; elixir used to hand the nil to the operation body and answer
  // 500.  One key, so the entry list has one order on every backend.  When the
  // command is the generated \`update\`, \`{}\` is a valid merge patch (RS-47), so
  // the probe records the 404 the absent id earns instead.
  for (let i = 0; i < __wire.length; i++) {
    const e = __wire[i];
    if (e.method !== "POST" || e.status < 200 || e.status >= 300) continue;
    let sent;
    try { sent = JSON.parse(__bodies[i] ?? ""); } catch { continue; }
    if (sent === null || typeof sent !== "object" || Array.isArray(sent) || Object.keys(sent).length !== 1) continue;
    const url = __absentCommandUrl(__urls[i]);
    if (!url) continue;
    await dispatch({ method: "POST", url, headers: { ...__authHeaders, "content-type": "application/json" }, body: "{}" });
    return;
  }
};


// ── absent-read probes (M-T6.31) ────────────────────────────────────────────
// The aggregate by-id 404 is the one error body several goldens already record
// (an emitted suite deletes a row and reads it back).  The OTHER by-key reads —
// the projection show and the workflow-instance show — no suite ever misses,
// because the \`test e2e\` DSL has no verb for "read this key that does not
// exist".  So those two routes shipped THREE different envelopes across the five
// backends (.NET's \`ProblemDetailsFactory\` shape, java's empty body, and a
// detail sentence elixir spelled differently) with every golden green.
//
// The probe is derived from what the tier ALREADY requested: for each distinct
// projection-show / instance-show URL it hit, re-request the same route with a
// key of the same SHAPE that cannot exist.  Two consequences worth stating:
//   * it is backend-agnostic (the HTTP runners have only a base URL — there is
//     no router to introspect), exactly like the framework probes above;
//   * a case that reads neither route is skipped rather than guessed at, so only
//     projection/instance-bearing goldens grow entries.
// Appended AFTER the framework probes so no existing ordinal moves.
const __absentKey = (seg) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)
    ? "00000000-0000-0000-0000-000000000000"
    : /^\\d+$/.test(seg)
      // Max int32: absent on every backend, and parses under an \`int\`/\`long\`
      // path binding (a larger value would measure the BINDING, not the miss).
      ? "2147483647"
      : "__loom_absent";
const __absentReadProbes = async (dispatch) => {
  const seen = new Set();
  for (const raw of __urls) {
    let u;
    try { u = new URL(raw); } catch { continue; }
    // \`/api/projections/<slug>/<key>\` and \`/api/workflows/<slug>/instances/<id>\`.
    const m = /^(\\/api\\/projections\\/[^/]+|\\/api\\/workflows\\/[^/]+\\/instances)\\/([^/]+)$/.exec(u.pathname);
    if (!m) continue;
    const target = m[1] + "/" + __absentKey(m[2]);
    if (seen.has(target)) continue;
    seen.add(target);
    await dispatch({ method: "GET", url: u.origin + target, headers: { ...__authHeaders } });
  }
};

// ── authorization ladder (M-T9.28 slice 1) ──────────────────────────────────
// The behavioural tier used to hold ONE identity, so the only authz statement it
// could make was "the satisfying principal gets through".  A \`requires\` emitted
// as a no-op passes that identically — which is exactly how #2446 shipped a
// guarded create with an OPEN route.  This walks the full ladder over each
// declared gated surface instead:
//
//   unauthenticated              → 401   (authn precedes authz)
//   authenticated-but-UNauthORIZED → 403 (the gate actually denies)
//   authorized                   → 2xx   (the gate is not always-deny)
//
// The middle rung is the one that needed the new principal, and the third rung
// is what keeps the first two honest — a backend that 403s everything would pass
// arms 1+2 alone.  All three requests go through the SAME RECORDED dispatch the
// tier uses (M-T9.11), so each 401/403/2xx response is captured, templated, and
// diffed against the committed golden exactly like every other wire entry — the
// 401/403 wire contract is now a per-PR five-backend gate at zero new boot cost.
// The ladder runs LAST (after the tier and the framework probes) so its recorded
// entries land at stable trailing ordinals rather than shifting the ones the
// golden already aligns on.  It stays backend-agnostic: the HTTP runners hand it
// a base URL and it never introspects a router.
//
// Credentials are supplied by the runner (\`creds\`), not derived here, because
// what "unauthorized" means is auth-flavour-shaped: dev-stub → an
// \`x-dev-claims\` header carrying DEV_CLAIMS_UNAUTHORIZED; OIDC → a second
// mock-issuer token.  \`authorized\` is whatever the tier itself just used, read
// off the recorder — so it cannot drift from the credential the suite passed.
// It is SNAPSHOTTED at entry below: the recorder folds every dispatched request's
// headers into the shared \`__authHeaders\`, so without the copy the unauthorized
// arm's non-granting claims would leak into the authorized arm that runs after it
// and turn its 2xx into a 403.
//
// An arm whose expected status is \`null\` is SKIPPED and reported as skipped, not
// silently passed: under the dev stub there is no anonymous caller to express
// (the emitted verifier accepts every request and falls back to its built-in
// identity), so that rung is unavailable rather than green.
// The refusal envelope a 401 / 403 must carry (M-T9.25).  Returns the list of
// violations — empty when the response is a conforming problem document.
// Header names arrive lower-cased (every runner builds the map with
// Headers.forEach), so the lookups are too.
const __refusalEnvelope = (res, status) => {
  const out = [];
  const headers = res?.headers ?? {};
  const ct = String(headers["content-type"] ?? "");
  if (!ct.toLowerCase().startsWith("application/problem+json")) {
    out.push("content-type is " + JSON.stringify(ct) + ", not application/problem+json");
  }
  let body = null;
  try { body = JSON.parse(res?.body ?? ""); } catch { out.push("body is not JSON: " + String(res?.body ?? "").slice(0, 120)); }
  if (body !== null && typeof body === "object") {
    const title = status === 401 ? "Unauthorized" : "Forbidden";
    if (body.status !== status) out.push("status member " + JSON.stringify(body.status) + " != " + status);
    if (body.title !== title) out.push("title " + JSON.stringify(body.title) + " != " + JSON.stringify(title));
    if (typeof body.type !== "string" || body.type.length === 0) out.push("type member missing");
    if (typeof body.detail !== "string" || body.detail.length === 0) out.push("detail member missing");
  } else if (body !== null) {
    out.push("body is not a JSON object");
  }
  if (status === 401) {
    const challenge = String(headers["www-authenticate"] ?? "");
    if (!challenge.trim().toLowerCase().startsWith("bearer")) {
      out.push("WWW-Authenticate is " + JSON.stringify(challenge) + ", not a Bearer challenge");
    }
  }
  return out;
};

const __authzLadder = async (spec, creds, dispatch) => {
  if (!spec || !dispatch) return [];
  const first = __urls.map((u) => { try { return new URL(u); } catch { return null; } }).find(Boolean);
  if (!first) return [];
  const origin = first.origin;
  // Freeze the authorized credential before the first dispatch — see the note
  // above on __authHeaders leakage through the recorder.
  const authorized = { ...creds.authorized };
  const unauthorized = creds.unauthorized;
  // The CROSS-TENANT principal (row 3.3): granting claims, different tenant.
  // May be null (OIDC has no tenancy claim to vary) — the arm then reports as
  // skipped rather than passing, same rule as the anonymous rung.
  const otherTenant = creds.otherTenant ?? null;
  const json = (h) => ({ ...h, "content-type": "application/json" });
  const out = [];
  const push = (name, status, error) => out.push({ tier: "authz", name, status, error });
  // A gated READ surface is a GET, and fetch refuses a body on GET/HEAD — so the
  // body is conditional on the method, not on the spec declaring one.
  const withBody = (m, b) => (m === "GET" || m === "HEAD" ? {} : { body: JSON.stringify(b ?? {}) });

  // Seed with the AUTHORIZED principal so the gated surface addresses a real
  // row.  Several backends load the aggregate BEFORE evaluating the guard, so a
  // made-up id would answer 404 and the ladder would measure not-found instead
  // of denial.  A spec may declare SEVERAL seed steps (a create, then the
  // operation whose emitted event a folded read model needs) — they run in
  // order under the authorized principal, and the first id any of them returns
  // is the one \`{id}\` substitutes.
  // Run seed steps under the authorized principal; the first id any step
  // returns is the one \`{id}\` substitutes.  Null (with a failed result pushed)
  // when a step is refused or no step returns an id.
  const seedRows = async (seed, label) => {
    const seedSteps = Array.isArray(seed) ? seed : [seed];
    let sid = null;
    for (const step of seedSteps) {
      const r = await dispatch({
        method: step.method ?? "POST",
        url: origin + step.path.replace("{id}", sid ?? ""),
        headers: json(authorized),
        ...withBody(step.method ?? "POST", step.body),
      });
      const st = r?.response?.status;
      if (!(st >= 200 && st < 300)) {
        push(label, "fail", \`seed \${step.method ?? "POST"} \${step.path} → \${st}: \${String(r?.response?.body ?? "").slice(0, 200)}\`);
        return null;
      }
      if (sid === null) {
        try {
          sid = JSON.parse(r?.response?.body ?? "{}")?.id ?? null;
        } catch { /* handled by the null check below */ }
      }
    }
    if (!sid) push(label, "fail", \`seed \${seedSteps[0].path}: no id in any seed response body\`);
    return sid;
  };
  const id = await seedRows(spec.seed, "authz ladder: seed");
  if (!id) return out;

  // ONE spec may gate SEVERAL surfaces — the read side alone has three distinct
  // emission sites (gated list read, folded projection, query-time projection)
  // behind a single system, and booting a fixture per surface would pay a whole
  // generate+migrate+boot for each.  \`gated\` is therefore normalised to a list;
  // a surface may carry its own \`arms\`, otherwise the spec-level arms apply to
  // all of them.
  const surfaces = (Array.isArray(spec.gated) ? spec.gated : [spec.gated]).map((g) => ({
    method: g.method,
    path: g.path,
    body: g.body,
    label: g.label ?? null,
    arms: g.arms ?? spec.arms,
    // A surface may SEED ITS OWN ROW (M-T9.28 residue): the spec-level seed
    // carries ONE \`{id}\`, so a second aggregate's row — or a fresh row for a
    // surface whose arms would otherwise act on one another's leftovers (a
    // destroy after an update) — was unaddressable.  Run immediately before
    // this surface's arms, under the authorized principal, like the spec seed.
    seed: g.seed ?? null,
    // Why a \`null\` arm on THIS surface is skipped (overrides anonymousNote).
    note: g.note ?? null,
    // Per-rung ROW VISIBILITY, for a 2xx surface whose status cannot see a
    // leak — a collection read answers 200 to every tenant, so only its BODY
    // says whether another tenant's row is in it.  \`{ otherTenant: false }\`
    // asserts the seeded id is absent from that rung's response, \`true\` that
    // it is present (the control, and the deliberate \`ignoring tenantOwned\`
    // bypass).  Keyed by rung: anonymous / unauthorized / otherTenant /
    // authorized.
    rowVisible: g.rowVisible ?? null,
    // Extra request headers for every rung of this surface (a stale
    // \`If-Match\`, say).
    headers: g.headers ?? null,
  }));

  const arm = async (surface, rung, headers, expected, skipNote, sid, rungKey) => {
    const where = surface.label ? \`\${surface.label} — \` : "";
    if (expected === null || expected === undefined) {
      push(\`authz ladder: \${where}\${rung} (skipped — \${skipNote ?? spec.anonymousNote ?? "not expressible"})\`, "skip");
      return;
    }
    const r = await dispatch({
      method: surface.method,
      url: origin + surface.path.replace("{id}", sid),
      headers: { ...json(headers), ...(surface.headers ?? {}) },
      ...withBody(surface.method, surface.body),
    });
    const got = r?.response?.status;
    push(
      \`authz ladder: \${where}\${rung} → \${expected}\`,
      got === expected ? "pass" : "fail",
      got === expected ? undefined : \`expected \${expected}, got \${got}: \${String(r?.response?.body ?? "").slice(0, 200)}\`,
    );
    const visible = surface.rowVisible?.[rungKey];
    if (got === expected && got >= 200 && got < 300 && typeof visible === "boolean") {
      // A substring test on the raw body, not a parse: every collection shape
      // (bare array, \`paged\`, a single object) carries the id as a JSON string.
      const seen = String(r?.response?.body ?? "").includes(sid);
      push(
        \`authz ladder: \${where}\${rung} → the seeded row is \${visible ? "visible" : "absent"}\`,
        seen === visible ? "pass" : "fail",
        seen === visible ? undefined : \`row \${sid} \${seen ? "present" : "missing"} in: \${String(r?.response?.body ?? "").slice(0, 200)}\`,
      );
    }
    // M-T9.25 — the refusal's WIRE CONTRACT, on the booted app.  The status arm
    // above says the gate refused; this says HOW, against the two RFCs rather
    // than against any emitter: RFC 7807 (an application/problem+json body
    // whose status member equals the HTTP status and whose title is the
    // RFC 9110 reason phrase) and, on a 401, RFC 9110 §15.5.2 + RFC 6750 §3
    // (a WWW-Authenticate Bearer challenge — a MUST).  The recorded golden pins
    // the BODY five ways already (#2541); it records no HEADERS, so the
    // content type and the challenge had no runtime witness at all.
    if (got === expected && (got === 401 || got === 403)) {
      const problems = __refusalEnvelope(r?.response, got);
      push(
        \`authz ladder: \${where}\${rung} → \${got} is an RFC 7807 problem\${got === 401 ? " with a Bearer challenge" : ""}\`,
        problems.length === 0 ? "pass" : "fail",
        problems.length === 0 ? undefined : problems.join("; "),
      );
    }
  };

  // Order matters: the two DENIED arms run first, so the surface is still in its
  // pre-operation state when they run and a 403 cannot be an artefact of the
  // operation having already been applied.  The authorized arm mutates, so it
  // goes last.  With several surfaces that ordering is kept PER SURFACE — the
  // walk is surface-major, not rung-major — so a mutating surface's authorized
  // arm cannot disturb the next surface's denial arms.
  // The CROSS-TENANT rung joins the DENIED group for the same reason the other
  // two are there: it must run while the surface is still in its pre-operation
  // state, so a refusal cannot be an artefact of the authorized arm having
  // already mutated the row.  It is declared per-surface as \`arms.otherTenant\`
  // and is OPT-IN — a surface that does not declare it is not asserting a
  // tenancy statement, and an undeclared arm skips (see \`arm\`) rather than
  // inventing an expectation.
  for (const s of surfaces) {
    let sid = id;
    if (s.seed) {
      sid = await seedRows(s.seed, \`authz ladder: \${s.label ?? s.path} — seed\`);
      if (!sid) continue;
    }
    await arm(s, "unauthenticated", {}, s.arms.anonymous, null, sid, "anonymous");
    await arm(s, "authenticated-but-unauthorized", unauthorized, s.arms.unauthorized, s.note, sid, "unauthorized");
    if (s.arms.otherTenant !== undefined) {
      await arm(
        s,
        "cross-tenant",
        otherTenant,
        otherTenant ? s.arms.otherTenant : null,
        "this system's auth flavour carries no tenancy claim to vary",
        sid,
        "otherTenant",
      );
    }
    await arm(s, "authorized", authorized, s.arms.authorized, s.note, sid, "authorized");
  }
  return out;
};`;
}

// The shared invocation tail every runner splices AFTER `__frameworkProbes`.  It
// records the ladder through the tier's own `dispatch` (so its 4xx entries enter
// the wire recording) and appends the arm outcomes to the runner's results
// array.  `AUTHZ_LADDER` / `UNAUTHORIZED_CREDS` are per-case consts the runner's
// entry declares; `__authHeaders` is the authorized credential read off the
// recorder.  A case with no ladder spec (or no expressible unauthorized
// credential) is a no-op.
export function authzLadderTail(resultsVar) {
  return `if (AUTHZ_LADDER && UNAUTHORIZED_CREDS) {
    for (const r of await __authzLadder(AUTHZ_LADDER, { authorized: __authHeaders, unauthorized: UNAUTHORIZED_CREDS, otherTenant: OTHER_TENANT_CREDS }, dispatch)) ${resultsVar}.push(r);
  }`;
}
