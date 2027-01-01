// Shared behavioural case assembly — the ONE place that decides WHICH sources a
// backend runner boots.  Replaces the per-backend `corpus-*.json` allowlists and
// forked `.ddd`s: every runner derives its cases from the SAME two sources of
// truth, token-swapped to its platform:
//
//   1. featureCases  — the typed corpus manifest (test/fixtures/corpus): every
//      feature that declares the runner's backend AND carries a behavioural
//      block (`test e2e` / `test`).
//   2. sharedSystemCases — the tokenized broad systems under systems/*.ddd
//      (e.g. sales), run on every backend.
//
// A case is `{ name, source, locales }`; `source` has `__PLATFORM__` already
// swapped and `locales` is the translator tree beside the `.ddd` (the rule texts
// of a migrated model — see case-source.mjs), or undefined.

import { build } from "esbuild";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { hatchesBeside, localesBeside } from "./case-source.mjs";
// The pure registers live in a dependency-free module so the fast suite can
// read them without test/behavioral/node_modules (see registers.mjs).
import { ADAPTER_ONLY_CASES, BEHAVIOURAL_SKIP, BEHAVIOURAL_XFAIL, declaresE2e, fileProbesOf, hasBehaviouralBlock } from "./registers.mjs";

/** The platform clause as source text: Elixir renders its ui, so it names its design. */
const platformSource = (p) => (p === "elixir" ? "elixir design: coreComponents" : p);

export { BEHAVIOURAL_SKIP, declaresE2e, fileProbesOf, hasBehaviouralBlock };

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");

/** Parse a JUnit-XML report string into `{ tier: "unit", name, status, error }`
 *  rows — the shared shape every runner's unit tier returns.  Passing cases
 *  self-close (`<testcase … />`); a failure/error nests a `<failure>`/`<error>`
 *  child.  Emitted by pytest (`--junitxml`) and gradle (`build/test-results`). */
export function parseJUnitXml(xml) {
  const results = [];
  const re = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const name = /\bname="([^"]*)"/.exec(m[1])?.[1] ?? "(unknown)";
    const inner = m[2] ?? "";
    const failed = /<(?:failure|error)\b/.test(inner);
    const failMsg = /<(?:failure|error)\b[^>]*\bmessage="([^"]*)"/.exec(inner)?.[1];
    results.push({ tier: "unit", name, status: failed ? "fail" : "pass", error: failed ? (failMsg ?? "assertion failed") : undefined });
  }
  return results;
}

/** Parse a VS Test `.trx` report (`dotnet test --logger trx`) into the same
 *  `{ tier: "unit", name, status, error }` rows.  TRX carries one
 *  `<UnitTestResult testName="…" outcome="Passed|Failed">` per test; a failure
 *  nests `<Output><ErrorInfo><Message>…`. */
export function parseTrx(xml) {
  const results = [];
  const re = /<UnitTestResult\b([^>]*?)(?:\/>|>([\s\S]*?)<\/UnitTestResult>)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const name = /\btestName="([^"]*)"/.exec(m[1])?.[1] ?? "(unknown)";
    const outcome = /\boutcome="([^"]*)"/.exec(m[1])?.[1] ?? "";
    const failed = outcome !== "Passed";
    const msg = /<Message>([\s\S]*?)<\/Message>/.exec(m[2] ?? "")?.[1]?.trim();
    results.push({ tier: "unit", name, status: failed ? "fail" : "pass", error: failed ? (msg ?? outcome) : undefined });
  }
  return results;
}
const CORPUS_DIR = join(REPO, "test/fixtures/corpus");
const SYSTEMS_DIR = join(HERE, "systems");

/** Load the typed corpus manifest via a one-shot esbuild bundle — the same
 *  single source of truth the generation and compile tiers iterate. */
export async function loadCorpusFeatures(workDir) {
  mkdirSync(workDir, { recursive: true });
  const bundled = join(workDir, "_manifest.mjs");
  await build({
    stdin: {
      contents: 'export { CORPUS } from "./manifest.ts"; export { corpusCopy } from "./backends.ts";',
      resolveDir: CORPUS_DIR,
      loader: "ts",
    },
    outfile: bundled,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  // The bundle lives in workDir, so the manifest cannot find its sidecars
  // from its own URL; it reads the corpus dir from here instead.
  process.env.LOOM_CORPUS_DIR = CORPUS_DIR;
  const { CORPUS, corpusCopy } = await import(pathToFileURL(bundled).href);
  copyFor = corpusCopy;
  return CORPUS;
}

/** `corpusCopy` of `test/fixtures/corpus/backends.ts`, loaded with the manifest. */
let copyFor;

/** Corpus-feature cases for one backend: every manifest feature that declares
 *  `backendKey` and carries a behavioural block, source-swapped to
 *  `platformClause` (e.g. key "vanilla" → clause "elixir") — plus every case
 *  `leg` boots as a tracked expected failure (`BEHAVIOURAL_XFAIL`), declared or
 *  not. */
export async function featureCases(backendKey, platformClause, workDir, leg) {
  const cases = [];
  const skip = BEHAVIOURAL_SKIP[platformClause] ?? {};
  // Armed on this ADAPTER's leg beyond the manifest's backend set (registers.mjs).
  const armed = ADAPTER_ONLY_CASES[platformClause] ?? {};
  const xfail = BEHAVIOURAL_XFAIL[leg] ?? {};
  if (!(leg in BEHAVIOURAL_XFAIL)) throw new Error(`featureCases: unknown runner leg ${JSON.stringify(leg)}`);
  for (const f of await loadCorpusFeatures(workDir)) {
    if (!f.backends.includes(backendKey) && !(f.id in armed) && !(f.id in xfail)) continue;
    if (f.id in skip) continue; // known runtime gap on this backend — see the bug register
    const raw = readFileSync(join(CORPUS_DIR, `${f.id}.ddd`), "utf8");
    if (!hasBehaviouralBlock(raw)) continue;
    cases.push({
      name: f.id,
      source: copyFor(raw, platformClause),
      locales: localesBeside(join(CORPUS_DIR, `${f.id}.ddd`)),
      hatches: hatchesBeside(join(CORPUS_DIR, `${f.id}.ddd`), f.id, backendKey),
    });
  }
  return cases;
}

/** Per-case authorization-ladder probes (M-T9.28).
 *
 *  Keyed by case name; the runner hands the matching entry to `__authzLadder`
 *  in the shared recorder preamble.
 *
 *  Slice 1 called this map a placeholder that slice 2 would "replace with a
 *  census DERIVED from the enriched IR … at which point this map goes away".
 *  Slice 2 landed and did the opposite, deliberately: the map STAYS and the
 *  census (`test/ir/authz-gate-census.test.ts`) READS it.  Deriving the probes
 *  would have made the instrument unable to fail — the same derivation that
 *  found the gate would have written the arm that "proves" it, so a gate
 *  emitted as a no-op would have produced a matching probe and a green ladder.
 *  What the census derives instead is the QUESTION (every gated surface, from
 *  `deriveContextOperations` ∪ `apiSurfaceCoverage.notLifted`); each ANSWER is
 *  hand-written here or explicitly pinned with a reason, and the census fails
 *  when a gate has neither.  Two consequences worth knowing before editing:
 *  deleting an arm below fails the census, and adding a gate to any corpus
 *  fixture fails it until an arm or a pin exists.
 *
 *  A probe may also be a CONTROL (`unauthorized` expecting a 2xx) — see
 *  `field-mask` — which is what stops the refusal arms from passing for the
 *  wrong reason.  The census does not count a control as a refusal.
 *
 *  Shape:
 *    seed    — what the AUTHORIZED principal performs first, so the gated
 *              surface has a row to address.  `{ path, body }` (method defaults
 *              to POST), or an ARRAY of those to run in order — the first id
 *              any of them returns is what `{id}` substitutes.  A non-2xx seed
 *              step fails the ladder rather than being measured as denial.
 *    gated   — the `requires`-guarded surface, `{ method, path, body }`, or an
 *              ARRAY of them when one system gates several.  `{id}` in `path`
 *              is substituted with the seeded id; `label` names the surface in
 *              the arm output and a per-surface `arms` overrides the spec-level
 *              one.
 *    arms    — expected status per identity.  `null` means "not expressible on
 *              this system's auth flavour" and the arm is SKIPPED (see
 *              `anonymousNote`), never silently passed. */
export { AUTHZ_LADDERS } from "./registers.mjs";

/** Reset a shared Postgres to a pristine state before a case boots.  The backend
 *  runners (java/dotnet/python/elixir) boot against ONE external DB and each
 *  case emits its own migrations at a FIXED version — so running more than one
 *  case per DB collides (Flyway/EF/Ecto checksum mismatch, or "relation already
 *  exists") unless the DB is wiped between them.  Generated backends put each
 *  bounded context in its OWN schema (named after the context, e.g. `orders`,
 *  `sales`), so dropping `public` alone is not enough — this drops EVERY
 *  non-system schema and recreates `public`.  `pgUrl` is a standard
 *  `postgresql://user:pass@host/db`.  (The node tier needs none — PGlite is a
 *  fresh in-process DB per case.) */
export async function resetDatabase(pgUrl) {
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  try {
    await client.query(`
      DO $$
      DECLARE s text;
      BEGIN
        FOR s IN SELECT nspname FROM pg_namespace
                 WHERE nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'
        LOOP
          EXECUTE format('DROP SCHEMA IF EXISTS %I CASCADE', s);
        END LOOP;
        EXECUTE 'CREATE SCHEMA IF NOT EXISTS public';
      END $$;
    `);
  } finally {
    await client.end();
  }
}


const { OUTBOX_PENDING_PREDICATE } = await import(new URL("../../out/util/channels.js", import.meta.url).href);

/** Wait (bounded) until no outbox row in the shared Postgres is still owed
 *  delivery.  A durable event reaches its broker through the backend's relay,
 *  on the relay's own poll, after the request that raised it has answered; a
 *  runner reads the broker effects only once that relay has caught up, as the
 *  node leg does in process.  Every table with the outbox's `dispatched_at` /
 *  `dead_at` columns counts, whichever schema the backend put it in; a database
 *  with none returns at once.  On the bound it returns, and the effects diff
 *  names what never arrived. */
/** The HTTP reply does not wait for listeners, and a test waits for them with
 *  `settle`.  A frozen backend has no hook for it, so its runner settles after
 *  every request of a case whose model carries a durable channel: it waits
 *  (bounded) until the outbox holds nothing still owed delivery, so the next
 *  statement reads what the listeners wrote. */
export function settlesOutbox(source) {
  return /\bretention:\s*(work|log)\b/.test(source);
}

export async function awaitOutboxDrained(pgUrl, { timeoutMs = 15_000 } = {}) {
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  try {
    const { rows } = await client.query(`
      SELECT table_schema AS s, table_name AS t FROM information_schema.columns
      WHERE column_name IN ('dispatched_at', 'dead_at')
      GROUP BY table_schema, table_name HAVING count(*) = 2`);
    if (rows.length === 0) return;
    const q = rows
      .map((r) => `SELECT count(*)::int AS n FROM ${pg.escapeIdentifier(r.s)}.${pg.escapeIdentifier(r.t)} WHERE ${OUTBOX_PENDING_PREDICATE}`)
      .join(" UNION ALL ");
    const until = Date.now() + timeoutMs;
    for (;;) {
      const pending = (await client.query(q)).rows.reduce((n, r) => n + r.n, 0);
      if (pending === 0 || Date.now() > until) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    await client.end();
  }
}

/** Filter a case-name list against the platform's behavioural skip set. */
function notSkipped(names, platformClause) {
  const skip = BEHAVIOURAL_SKIP[platformClause] ?? {};
  return names.filter((name) => !(name in skip));
}

/** Shared broad-system cases (systems/*.ddd), source-swapped to `platformClause`.
 *  Run on every backend — the tokenized replacement for the forked sales.ddd. */
export function sharedSystemCases(platformClause) {
  const names = readdirSync(SYSTEMS_DIR)
    .filter((p) => p.endsWith(".ddd"))
    .map((file) => file.replace(/\.ddd$/, ""))
    .sort();
  return notSkipped(names, platformClause).map((name) => ({
    name,
    source: readFileSync(join(SYSTEMS_DIR, `${name}.ddd`), "utf8").replaceAll("__PLATFORM__", platformSource(platformClause)),
    locales: localesBeside(join(SYSTEMS_DIR, `${name}.ddd`)),
  }));
}
