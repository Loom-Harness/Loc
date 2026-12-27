// Skeleton form C (`ddd generate skeleton --form c`): the form A bundle plus a
// typed node shell (ruling 909).  What the shell DOES — boots, creates the
// tables, signs the caller in, refuses a malformed request, answers 501 from
// every stub and lets a correct body pass the gate — is proved by booting it
// under `ddd conform --suite` (`test/conformance/skeleton-form-c.test.ts`).
// This file holds what no boot can observe cheaply on every PR: the shell is
// form A plus its own files and nothing else, every operation of the contract
// is mounted exactly once with its brief above it, the agent's file is written
// once, and a platform with no shell is refused.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { skeleton } from "../../src/api/index.js";
import { SHELL_FILES } from "../../src/platform/hono/shared/skeleton-shell/index.js";
import {
  ShellSchemaError,
  zodOf,
} from "../../src/platform/hono/shared/skeleton-shell/zod-schema.js";
import { asRoot } from "../_helpers/versioned.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const corpus = (name: string, platform: "node" | "dotnet" = "node") =>
  fs
    .readFileSync(path.join(ROOT, `test/fixtures/corpus/${name}.ddd`), "utf8")
    .replaceAll("__PLATFORM__", platformSource(platform));
const SOURCE = corpus("tenancy-gated");

/** The bundle files form C writes differently from form A: they describe the shell. */
const DESCRIBES_THE_SHELL = new Set(["README.md", "skeleton.json", "harness/harness.example.json"]);

const filesOf = async (src: string, form: "a" | "c") => {
  const r = await skeleton(src, { form });
  expect(r.error).toBeUndefined();
  return new Map(r.files.map((f) => [f.path, f.content]));
};

type Op = { operationId: string };
const operationsOf = (openapi: string): { method: string; path: string; id: string }[] =>
  Object.entries(JSON.parse(openapi).paths as Record<string, Record<string, Op>>).flatMap(
    ([p, item]) =>
      Object.entries(item).map(([m, op]) => ({ method: m, path: p, id: op.operationId })),
  );

describe("skeleton form C", () => {
  it("is form A plus the shell's own files", async () => {
    const a = await filesOf(SOURCE, "a");
    const c = await filesOf(SOURCE, "c");
    for (const [p, content] of a) {
      expect(c.has(p), `${p} is missing from form C`).toBe(true);
      if (!DESCRIBES_THE_SHELL.has(p)) expect(c.get(p), `${p} differs`).toBe(content);
    }
    const extra = [...c.keys()].filter((p) => !a.has(p)).sort();
    expect(extra).toEqual(Object.values(SHELL_FILES).sort());
    const manifest = JSON.parse(c.get("skeleton.json")!);
    expect(manifest.form).toBe("c");
    expect(manifest.agentFiles).toEqual([SHELL_FILES.routes]);
  });

  it("mounts every operation of the contract once, each body answering 501", async () => {
    const c = await filesOf(SOURCE, "c");
    const ops = operationsOf(c.get("contract/openapi.json")!);
    expect(ops.length).toBeGreaterThan(5);
    const routes = c.get(SHELL_FILES.routes)!;
    const mounts = [...routes.matchAll(/mount\(app, operations\.(\w+),/g)].map((m) => m[1]);
    expect(mounts.sort()).toEqual(ops.map((o) => o.id).sort());
    expect(routes.match(/return notImplemented\(c\);/g)?.length).toBe(ops.length);
    const contract = c.get(SHELL_FILES.contract)!;
    for (const o of ops) {
      const decl = new RegExp(
        `\\n  ${o.id}: \\{\\n    method: "${o.method}",\\n    path: "${o.path.replace(/\{([^}]+)\}/g, ":$1")}",`,
      );
      expect(contract, o.id).toMatch(decl);
    }
  });

  it("puts each brief above the route it describes", async () => {
    const c = await filesOf(SOURCE, "c");
    const ops = operationsOf(c.get("contract/openapi.json")!);
    const routes = c.get(SHELL_FILES.routes)!.split("\n");
    const briefs = [...c.keys()].filter((p) => /^briefs\/(?!README).*\.md$/.test(p));
    expect(briefs.length).toBeGreaterThan(3);
    for (const b of briefs) {
      const [, method, route] = /— (\w+) (\S+)$/m.exec(c.get(b)!.split("\n")[0]!)!;
      const at = routes.findIndex((l) => l.trim() === `// brief: ${b}`);
      expect(at, `${b} has no stub`).toBeGreaterThanOrEqual(0);
      const mount = routes.slice(at).find((l) => l.includes("mount(app"))!;
      const op = ops.find((o) => o.method === method!.toLowerCase() && o.path === route)!;
      expect(mount, b).toContain(`operations.${op.id},`);
    }
  });

  it("writes the agent's file once, keeping an existing one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "form-c-"));
    try {
      const model = path.join(dir, "model.ddd");
      fs.writeFileSync(model, asRoot(SOURCE));
      const out = path.join(dir, "out");
      const run = () =>
        execFileSync(
          "node",
          [path.join(ROOT, "bin/cli.js"), "generate", "skeleton", model, "-o", out, "--form", "c"],
          {
            encoding: "utf8",
          },
        );
      run();
      const routes = path.join(out, SHELL_FILES.routes);
      fs.writeFileSync(routes, "// mine\n");
      expect(run()).toMatch(/kept \(yours\): 1/);
      expect(fs.readFileSync(routes, "utf8")).toBe("// mine\n");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a deployable whose platform builds no shell", async () => {
    const r = await skeleton(corpus("tenancy-gated", "dotnet"), { form: "c" });
    expect(r.files).toEqual([]);
    expect(r.error).toMatch(/form C builds a node shell; deployable d is platform dotnet/);
  });
});

describe("skeleton form C: the contract's schemas as zod", () => {
  it("renders the keywords the contract uses", () => {
    expect(
      zodOf(
        {
          type: "object",
          properties: {
            a: { type: ["string", "null"] },
            b: { type: "integer", minimum: 1, default: 1 },
            c: { $ref: "#/components/schemas/C" },
          },
          required: ["a"],
        },
        "json",
        "X",
      ),
    ).toBe(
      'z.object({ "a": z.string().nullable(), "b": z.number().int().min(1).default(1), "c": z.lazy(() => C).optional() })',
    );
    expect(zodOf({ type: "boolean" }, "text", "q")).toBe(
      'z.enum(["true", "false"]).transform((v) => v === "true")',
    );
    expect(
      zodOf(
        { oneOf: [{ allOf: [{ $ref: "#/components/schemas/A" }, { type: "object" }] }] },
        "json",
        "U",
      ),
    ).toBe("z.intersection(z.lazy(() => A), z.object({}))");
  });

  it("refuses a keyword it does not know, rather than accepting more than the contract", () => {
    expect(() => zodOf({ type: "string", contentEncoding: "base64" }, "json", "X.f")).toThrow(
      ShellSchemaError,
    );
  });
});
