// Skeleton form A (`src/system/skeleton.ts`, served by `loom_skeleton` and
// `ddd generate skeleton`): one bundle per backend deployable, holding no
// generated code.  The bundle renders nothing model-derived of its own, so the
// load-bearing check is that every such file is byte-identical to the file
// `generate system` emits; the rest pins the layout the owner ruled (#6559).

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { skeleton } from "../../src/api/index.js";
import { HARNESS_CONTRACT_VERSION } from "../../src/conformance/harness-contract.js";
import { callTool } from "../../src/tools/index.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const corpus = (name: string) =>
  fs
    .readFileSync(path.join(ROOT, `test/fixtures/corpus/${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", platformSource("node"));
const SOURCE = corpus("tenancy-gated");
const TWO_BACKENDS = corpus("api-call");

/** Where each model-derived bundle file comes from in the generated tree. */
function generatedPathOf(bundlePath: string, slug: string): string | undefined {
  if (bundlePath === "contract/openapi.json") return `contracts/${slug}.openapi.json`;
  if (bundlePath.startsWith("contract/")) return `contracts/${bundlePath.slice(9)}`;
  if (bundlePath.startsWith("briefs/")) return `docs/briefs/${slug}/${bundlePath.slice(7)}`;
  if (bundlePath.startsWith("tests/")) return bundlePath.slice(6);
  if (bundlePath.startsWith("docs/")) return bundlePath;
  // The schema is rendered, not copied: its own test below holds it to node's.
  if (bundlePath.startsWith("schema/")) return "";
  return undefined;
}

const OWN = new Set([
  "README.md",
  "skeleton.json",
  "harness/README.md",
  "harness/harness-contract.json",
  "harness/harness.example.json",
  "model/model.ddd",
]);

describe("skeleton form A on the exit fixture", () => {
  it("carries every model-derived file byte for byte as generate system emits it", async () => {
    const report = await skeleton(SOURCE);
    expect(report.error).toBeUndefined();
    expect(report.deployable).toBe("d");
    const generated = await generateSystemFiles(SOURCE);
    for (const { path: p, content } of report.files) {
      if (OWN.has(p)) continue;
      const from = generatedPathOf(p, "d");
      expect(from, `${p} has no generated source`).toBeDefined();
      if (from === "") continue;
      expect(content, `${p} differs from ${from}`).toBe(generated.get(from!));
    }
  });

  it("holds every ruled part and no target code", async () => {
    const paths = (await skeleton(SOURCE)).files.map((f) => f.path);
    for (const p of [
      "model/model.ddd",
      "contract/openapi.json",
      "contract/asyncapi.yaml",
      "contract/messages.en.json",
      "briefs/README.md",
      "briefs/Invoice.writeOff.md",
      "tests/e2e/package.json",
      "docs/diagrams/domain.mmd",
      "docs/architecture.c4",
      "schema/manifest.json",
      "harness/harness-contract.json",
      "harness/harness.example.json",
      "README.md",
      "skeleton.json",
    ]) {
      expect(paths).toContain(p);
    }
    const roots = new Set(paths.map((p) => p.split("/")[0]));
    expect([...roots].sort()).toEqual([
      "README.md",
      "briefs",
      "contract",
      "docs",
      "harness",
      "model",
      "schema",
      "skeleton.json",
      "tests",
    ]);
  });

  it("lists every file and both versions in its manifest", async () => {
    const { files } = await skeleton(SOURCE);
    const manifest = JSON.parse(files.find((f) => f.path === "skeleton.json")!.content);
    expect(manifest).toMatchObject({
      skeleton: 1,
      harnessContract: HARNESS_CONTRACT_VERSION,
      system: "TenantGated",
      deployable: "d",
    });
    expect(manifest.files).toEqual(files.map((f) => f.path));
  });

  it("names the deployable in the harness example and the e2e base variable in the README", async () => {
    const { files } = await skeleton(SOURCE);
    const get = (p: string) => files.find((f) => f.path === p)!.content;
    expect(JSON.parse(get("harness/harness.example.json")).deployable).toBe("d");
    expect(get("README.md")).toContain("E2E_D_BASE=");
    expect(get("README.md")).toContain("ddd conform model/model.ddd --config harness.json");
  });
});

describe("the schema in the bundle", () => {
  // The schema is the one place the bundle renders model-derived text, so it
  // is held to node's migration files: the same chains in the same order,
  // the same files, the same statements, without the runner's markers.
  it("carries node's chains, files and statements as plain SQL", async () => {
    const { files } = await skeleton(SOURCE);
    const get = (p: string) => files.find((f) => f.path === p)?.content;
    const generated = await generateSystemFiles(SOURCE);
    const manifest = JSON.parse(get("schema/manifest.json")!) as {
      chains: { folder: string; schema: string; files: { file: string; transaction: boolean }[] }[];
    };
    const nodeChains = JSON.parse(generated.get("d/migrations/chains.json")!).chains;
    expect(manifest.chains.map(({ folder, schema }) => ({ folder, schema }))).toEqual(nodeChains);
    const statements = (sql: string) =>
      sql
        .split("\n")
        .filter((l) => !l.startsWith("--"))
        .join("\n")
        .split(/;\s*\n|;\s*$/)
        .map((x) => x.trim())
        .filter((x) => x.length > 0);
    const nodeFiles = [...generated.keys()].filter(
      (p) => p.startsWith("d/migrations/") && p.endsWith(".sql"),
    );
    const listed = manifest.chains.flatMap((c) => c.files);
    expect(listed.map((f) => `d/migrations/${f.file}`).sort()).toEqual(nodeFiles.sort());
    for (const f of listed) {
      const ours = get(`schema/${f.file}`)!;
      expect(ours).not.toContain("statement-breakpoint");
      expect(statements(ours)).toEqual(statements(generated.get(`d/migrations/${f.file}`)!));
      expect(f.transaction).toBe(!f.file.endsWith("_concurrent.sql"));
    }
  });
});

describe("the deployable a skeleton is built for", () => {
  it("must be named when the system has more than one backend", async () => {
    const report = await skeleton(TWO_BACKENDS);
    expect(report.files).toEqual([]);
    expect(report.error).toMatch(/ordersSvc, shippingSvc/);
  });

  it("is the one named", async () => {
    const report = await skeleton(TWO_BACKENDS, { deployable: "shippingSvc" });
    expect(report.error).toBeUndefined();
    const manifest = JSON.parse(report.files.find((f) => f.path === "skeleton.json")!.content);
    expect(manifest.deployable).toBe("shippingSvc");
  });

  it("is refused when it is not a backend of the system", async () => {
    const report = await skeleton(TWO_BACKENDS, { deployable: "nope" });
    expect(report.error).toMatch(/no backend deployable named nope/);
  });
});

describe("the loom_skeleton tool", () => {
  it("answers the same bundle as the toolkit operation", async () => {
    const out = await callTool("loom_skeleton", { source: SOURCE });
    expect(out).toEqual(await skeleton(SOURCE));
  });
});

describe("ddd generate skeleton", () => {
  it("writes the bundle with the sources under model/", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-skeleton-"));
    try {
      const entry = path.join(dir, "src", "shop.ddd");
      fs.mkdirSync(path.dirname(entry));
      fs.writeFileSync(entry, SOURCE);
      const out = path.join(dir, "bundle");
      execFileSync(
        process.execPath,
        [path.join(ROOT, "bin/cli.js"), "generate", "skeleton", entry, "-o", out],
        {
          stdio: "pipe",
        },
      );
      const manifest = JSON.parse(fs.readFileSync(path.join(out, "skeleton.json"), "utf8"));
      expect(manifest.files).toContain("model/shop.ddd");
      for (const f of manifest.files) expect(fs.existsSync(path.join(out, f)), f).toBe(true);
      expect(fs.readFileSync(path.join(out, "model/shop.ddd"), "utf8")).toBe(SOURCE);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("skeleton form C: the reference fill matches the shell", () => {
  // The proof itself (`test/conformance/skeleton-form-c.test.ts`) needs a
  // Postgres and runs on request, so a renamed operation would leave the
  // hand-written fill stale unnoticed.
  it("names only operations the shell's contract declares", async () => {
    const dir = fileURLToPath(new URL("../fixtures/skeleton-form-c/", import.meta.url));
    const report = await skeleton(fs.readFileSync(path.join(dir, "shop.ddd"), "utf8"), {
      form: "c",
    });
    expect(report.error).toBeUndefined();
    const contract = report.files.find((f) => f.path === "src/contract.ts")!.content;
    const declared = [...contract.matchAll(/^ {2}(\w+): \{$/gm)].map((m) => m[1]);
    const fill = fs.readFileSync(path.join(dir, "routes.fill.ts"), "utf8");
    const used = [...new Set([...fill.matchAll(/\boperations\.(\w+)/g)].map((m) => m[1]))];
    // Both directions: an operation the fill misses is one the proof cannot pass.
    expect(used.sort()).toEqual(declared.sort());
  });
});
