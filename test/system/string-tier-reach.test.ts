// ---------------------------------------------------------------------------
// String-tier REACH report (opt-in: LOOM_STRING_REACH=1).
//
// For every string-tier assertion under `test/generator/` (the population
// `string-tier-ratchet.test.ts` counts), this asks one question: does the text
// it pins appear in the emitted project of a corpus cell that a stronger gate
// watches on the same backend?  The gate ledger (`test/_helpers/gate-ledger.ts`)
// says which cells boot against a golden (`behavioural`) or only compile.
//
// REACH IS A CANDIDATE LIST, NOT A DELETION AUTHORITY.  Text appearing in a
// booted cell means the booted leg runs that code; it does not mean a golden
// assertion fails when the text changes.  Every deletion still needs its
// mutation proof (CLAUDE.md → "Mutation-prove a new gate").  The report sizes
// the drain and orders it: the `behavioural` bucket is where proofs are cheap.
//
// Buckets, per assertion:
//   absence     `.not.toContain` / `.not.toMatch` — no booted tier observes
//               absence, so these stay (the string tier's legitimate use).
//   unresolved  the argument is not a literal (a variable, a template with
//               `${}`, a call) — needs a human read.
//   behavioural the text is emitted by a behavioural cell on that backend.
//   compile     emitted only by compile-only cells.
//   unreached   no corpus cell on that backend emits it — the assertion is the
//               only gate on that text; promotion needs a fixture first.
//   no-ledger   a frontend target dir: the ledger has no frontend cells.
//
// Backend of a test: the first dir under `test/generator/` (see TARGET_BACKEND).
// Loose files and shared `_*` dirs are matched against ALL backends.
// ---------------------------------------------------------------------------

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { buildGateLedger } from "../_helpers/gate-ledger.js";
import { BACKENDS, type Backend } from "../fixtures/corpus/backends.js";
import { corpusProjectDirs, generateCorpusCase } from "../fixtures/corpus/harness.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const GEN_TESTS = path.join(REPO, "test/generator");
const OUT = process.env.LOOM_STRING_REACH_OUT ?? path.join(REPO, "string-tier-reach.json");

const TARGET_BACKEND: Record<string, Backend[] | "frontend"> = {
  typescript: ["node"],
  hono: ["node"],
  dotnet: ["dotnet"],
  java: ["java"],
  python: ["python"],
  elixir: ["vanilla"],
  "elixir-vanilla": ["vanilla"],
  react: "frontend",
  vue: "frontend",
  svelte: "frontend",
  angular: "frontend",
  feliz: "frontend",
  flutter: "frontend",
};

type Bucket = "absence" | "unresolved" | "behavioural" | "compile" | "unreached" | "no-ledger";

interface Assertion {
  file: string;
  line: number;
  target: string;
  negated: boolean;
  kind: "contain" | "match";
  literal?: string;
  regex?: RegExp;
}

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listTs(full));
    else if (e.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function extract(file: string): Assertion[] {
  const text = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const rel = path.relative(GEN_TESTS, file).split(path.sep);
  const target = rel.length > 1 ? (rel[0] as string) : "(cross-target)";
  const found: Assertion[] = [];
  const visit = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      (n.expression.name.text === "toContain" || n.expression.name.text === "toMatch")
    ) {
      const recv = n.expression.expression;
      const negated = ts.isPropertyAccessExpression(recv) && recv.name.text === "not";
      const arg = n.arguments[0];
      const a: Assertion = {
        file: path.relative(REPO, file),
        line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1,
        target,
        negated,
        kind: n.expression.name.text === "toContain" ? "contain" : "match",
      };
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        if (a.kind === "contain") a.literal = arg.text;
        else a.regex = new RegExp(arg.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      } else if (arg && ts.isRegularExpressionLiteral(arg)) {
        const m = /^\/(.*)\/([a-z]*)$/s.exec(arg.text);
        try {
          if (m) a.regex = new RegExp(m[1] as string, (m[2] as string).replace("g", ""));
        } catch {
          /* unparseable in JS → unresolved */
        }
      }
      found.push(a);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

describe.skipIf(process.env.LOOM_STRING_REACH !== "1")("string-tier reach report", () => {
  it("joins every string assertion against the corpus cells' emitted text", {
    timeout: 3_600_000,
  }, async () => {
    const ledger = buildGateLedger();
    const tier = new Map(ledger.cells.map((c) => [`${c.feature}:${c.backend}`, c]));

    // backend → { behavioural: emitted text[], compile: emitted text[] }
    const corpusText: Record<Backend, { behavioural: string[]; compile: string[] }> =
      Object.fromEntries(
        BACKENDS.map((b) => [b, { behavioural: [] as string[], compile: [] as string[] }]),
      ) as never;
    const cellFeature: Record<Backend, { behavioural: string[]; compile: string[] }> =
      Object.fromEntries(
        BACKENDS.map((b) => [b, { behavioural: [] as string[], compile: [] as string[] }]),
      ) as never;
    let generated = 0;
    for (const f of CORPUS) {
      const dirs = corpusProjectDirs(f.id);
      for (const b of f.backends) {
        const cell = tier.get(`${f.id}:${b}`);
        if (!cell) continue;
        const bucket = cell.behavioural ? "behavioural" : cell.compiles ? "compile" : null;
        if (!bucket) continue;
        let files: Map<string, string>;
        try {
          files = await generateCorpusCase(f.id, b);
        } catch {
          continue;
        }
        generated++;
        const chunks: string[] = [];
        for (const [p, content] of files) {
          if (dirs.some((d) => p.startsWith(`${d}/`))) chunks.push(content);
        }
        corpusText[b][bucket].push(chunks.join("\n\u0000\n"));
        cellFeature[b][bucket].push(f.id);
      }
    }

    const all = listTs(GEN_TESTS).flatMap(extract);
    const hit = (a: Assertion, texts: string[]): number => {
      if (a.literal !== undefined) return texts.findIndex((t) => t.includes(a.literal as string));
      if (a.regex) return texts.findIndex((t) => (a.regex as RegExp).test(t));
      return -1;
    };

    const rows = all.map((a) => {
      let bucket: Bucket;
      let carrier: string | undefined;
      const mapping = TARGET_BACKEND[a.target];
      const backends: Backend[] =
        mapping === undefined ? [...BACKENDS] : mapping === "frontend" ? [] : mapping;
      if (a.negated) bucket = "absence";
      else if (mapping === "frontend") bucket = "no-ledger";
      else if (a.literal === undefined && !a.regex) bucket = "unresolved";
      else {
        bucket = "unreached";
        for (const b of backends) {
          const i = hit(a, corpusText[b].behavioural);
          if (i >= 0) {
            bucket = "behavioural";
            carrier = `${cellFeature[b].behavioural[i]}:${b}`;
            break;
          }
        }
        if (bucket === "unreached") {
          for (const b of backends) {
            const i = hit(a, corpusText[b].compile);
            if (i >= 0) {
              bucket = "compile";
              carrier = `${cellFeature[b].compile[i]}:${b}`;
              break;
            }
          }
        }
      }
      return { file: a.file, line: a.line, target: a.target, bucket, carrier };
    });

    const byTarget: Record<string, Record<Bucket, number>> = {};
    for (const r of rows) {
      byTarget[r.target] ??= {
        absence: 0,
        unresolved: 0,
        behavioural: 0,
        compile: 0,
        unreached: 0,
        "no-ledger": 0,
      };
      (byTarget[r.target] as Record<Bucket, number>)[r.bucket]++;
    }
    // A file whose every non-absence assertion is behavioural-reached is a
    // whole-file deletion candidate.
    const byFile = new Map<string, typeof rows>();
    for (const r of rows) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
    const wholeFile = [...byFile.entries()]
      .filter(([, rs]) => rs.every((r) => r.bucket === "behavioural"))
      .map(([f, rs]) => ({ file: f, asserts: rs.length }));

    // DENOMINATOR FLOOR — a report that generated nothing reads as an empty drain.
    expectReach("corpus cells generated", generated, 1000);
    expectReach("string assertions classified", rows.length, 5000);
    fs.writeFileSync(
      OUT,
      JSON.stringify({ generated, total: rows.length, byTarget, wholeFile, rows }, null, 1),
    );
    console.log(`cells generated: ${generated}; assertions: ${rows.length}`);
    console.table(byTarget);
    console.log(
      `whole-file candidates: ${wholeFile.length} files, ${wholeFile.reduce((s, x) => s + x.asserts, 0)} asserts`,
    );
  });
});
