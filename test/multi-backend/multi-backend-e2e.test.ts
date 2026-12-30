// The same model on every backend, booted: the multi-backend harness.
//
// A context belongs to exactly one backend deployable and every deployable owns
// its database, so backends never share a store.  The harness instead boots the
// SAME MODEL once per backend: every corpus fixture whose sidecar carries a
// `multiBackend` block has its one `platform: __PLATFORM__` deployable
// re-targeted at each member (`topology.mjs variantFor`), and each variant
// boots as its own GENERATED docker-compose stack — its own compose project,
// database and redis.  The same request script runs against each
// (`harness.mjs runScript`), and three checks are judged:
//
//   * wire     — every member's recording (status, `x-cache-status`,
//                normalised body per step, and the stored cache entry's key and
//                fingerprint) equals the golden: the recording of the first
//                member in golden order that booted (node, unless narrowed
//                away or refused).  The fixture's committed wire golden
//                (`test/behavioral/wire-golden/<id>.json`) is the behavioural
//                tier's recording of its `test e2e` block, already held per
//                backend on the behavioural legs; this script is a different
//                request sequence, so its golden is the reference member's.
//   * database — on each member's own database: the null-consistency CHECK
//                refuses a half-absent optional value object, and rows written
//                straight to the table read back with the absence rule.
//   * cache    — on each member's own redis: a read after a flush is a miss and
//                the next a hit; a stored entry answers its stored body after
//                the row changed under it and replays its etag; each of the six
//                unreadable entry shapes is a miss and then a hit.
//
// A member the generator refuses (or whose stack does not build or boot), and a
// check with a known disagreement, is a row in the fixture's sidecar
// (`multiBackend.xfail`), settled by the behavioural tier's rule: the recorded
// failure keeps the leg green, a pass or any other failure turns it red.  A
// check's failures are named `<member>: <step>`, so a row's `tests` pins the
// member it concerns.
//
// Opt-in: LOOM_MULTI_BACKEND_E2E=1 (npm run test:multi-backend).  Needs docker.
//   LOOM_MB_MEMBERS=node,python   members to boot (default: all; the golden is
//                                 the first in golden order)
//   LOOM_E2E_CA_DIR=<dir>         *.crt a TLS-intercepting proxy needs in each image
//   LOOM_MB_REPORT_DIR=<dir>      where the report and each member's recording go

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";
import { settle } from "../behavioral/case-loop.mjs";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import {
  compareWire,
  type Failure,
  makeStack,
  type Observation,
  runScript,
  waitUp,
} from "./harness.mjs";
import { CHECKS, projectOf, selectMembers, variantFor } from "./topology.mjs";

const ENABLED = process.env.LOOM_MULTI_BACKEND_E2E === "1";
const CORPUS_DIR = join(process.cwd(), "test", "fixtures", "corpus");
const CLI = join(process.cwd(), "bin", "cli.js");

if (ENABLED && process.env.LOOM_MB_OWNERS !== undefined)
  throw new Error(
    "LOOM_MB_OWNERS is gone: every member boots its own stack and migrates its own database, so there is no owner to rotate — narrow the run with LOOM_MB_MEMBERS",
  );

type Row = Parameters<typeof settle>[0];
type Observed = Parameters<typeof settle>[1];

/** Generate `source` into `<dir>/out`; the CLI's diagnostics when it refuses. */
function generate(dir: string, source: string): { ok: true } | { ok: false; message: string } {
  writeFileSync(join(dir, "sys.ddd"), asRoot(source));
  try {
    execFileSync("node", [CLI, "generate", "system", "sys.ddd", "-o", "out"], {
      cwd: dir,
      stdio: "pipe",
    });
    return { ok: true };
  } catch (e) {
    const err = e as { stdout?: Buffer; stderr?: Buffer };
    return { ok: false, message: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

const fixtures = CORPUS.filter((f) => f.multiBackend);

describe.skipIf(!ENABLED)("the same model on every backend", () => {
  for (const f of fixtures) {
    it(f.id, async () => {
      const source = readFileSync(join(CORPUS_DIR, `${f.id}.ddd`), "utf8");
      const xfail = (f.multiBackend?.xfail ?? {}) as Record<string, Row>;
      const members = selectMembers(process.env.LOOM_MB_MEMBERS);
      const reportDir = process.env.LOOM_MB_REPORT_DIR ?? tmpdir();
      const verdicts: string[] = [];
      const judge = (name: string, observed: Observed): void => {
        const v = settle(xfail[name] ?? null, observed);
        const line =
          v.verdict === "ok"
            ? observed.kind === "pass"
              ? `✓ ${name}`
              : `✗ ${name}: ${observed.message ?? observed.failures?.map((x) => `\n    ${x.name}: ${x.error}`).join("")}`
            : `${v.verdict === "xfail" ? "≈" : "✗"} ${name} [${v.verdict}] ${v.detail ?? ""}`;
        verdicts.push(line);
      };

      const failures: Record<(typeof CHECKS)[number], Failure[]> = {
        wire: [],
        database: [],
        cache: [],
      };
      const recordings: { key: string; wire: Observation[] }[] = [];
      const lines: string[] = [];
      for (const key of members) {
        const dir = mkdtempSync(join(tmpdir(), `loom-mb-${key}-`));
        try {
          const variant = variantFor(source, key);
          const gen = generate(dir, variant.source);
          if (!gen.ok) {
            judge(key, { kind: "error", message: gen.message });
            continue;
          }
          const stack = makeStack({
            project: projectOf(key),
            out: join(dir, "out"),
            service: variant.deployable,
          });
          try {
            const buildSeconds = stack.build();
            const t1 = Date.now();
            stack.down();
            await stack.up();
            await waitUp(stack, 420_000);
            const t2 = Date.now();
            const r = await runScript(stack, { expectEtag: key === "node" });
            failures.database.push(
              ...r.failures.database.map((x) => ({ ...x, name: `${key}: ${x.name}` })),
            );
            failures.cache.push(
              ...r.failures.cache.map((x) => ({ ...x, name: `${key}: ${x.name}` })),
            );
            recordings.push({ key, wire: r.wire });
            writeFileSync(
              join(reportDir, `multi-backend-${f.id}-${key}.json`),
              `${JSON.stringify(r.wire, null, 2)}\n`,
            );
            lines.push(
              `${key}: ${r.wire.length} wire steps, database ${r.cells.database} cells / ${r.failures.database.length} failing, cache ${r.cells.cache} cells / ${r.failures.cache.length} failing; build ${buildSeconds}s, boot ${Math.round((t2 - t1) / 1000)}s, script ${Math.round((Date.now() - t2) / 1000)}s`,
            );
            judge(key, { kind: "pass" });
          } catch (e) {
            const message = `${(e as Error).message ?? e}\n${stack.diagnostics()}`;
            judge(key, { kind: "error", message });
          } finally {
            stack.down();
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }

      // Every member's recording is held to the reference's.
      const [reference, ...others] = recordings;
      if (reference) {
        lines.push(`golden: ${reference.key}'s recording (${reference.wire.length} steps)`);
        for (const o of others) failures.wire.push(...compareWire(o.key, reference.wire, o.wire));
      }
      for (const check of CHECKS) {
        // With fewer than two recordings there is nothing to compare; with
        // none, nothing booted, and each member's own verdict already says why.
        if (check === "wire" && others.length === 0) continue;
        if (check !== "wire" && !reference) continue;
        const fs = failures[check];
        judge(check, fs.length === 0 ? { kind: "pass" } : { kind: "fail", failures: fs });
      }

      // The suite's config keeps a passing test's console quiet, so the report
      // goes to a file a run can be read back from as well.
      const report = [
        `multi-backend ${f.id} — members ${members.join(", ")}; booted ${recordings.map((r) => r.key).join(", ") || "none"}`,
        ...lines,
        ...verdicts,
      ].join("\n");
      writeFileSync(join(reportDir, `multi-backend-${f.id}.txt`), `${report}\n`);
      process.stderr.write(`${report}\n`);
      expect(verdicts.filter((l) => l.startsWith("✗"))).toEqual([]);
    }, 14_400_000);
  }
});
