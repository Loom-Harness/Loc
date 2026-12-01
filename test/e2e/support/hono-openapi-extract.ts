// The extraction path the OpenAPI-as-reference-contract work relies on: a
// generated `platform: node` backend is installed, `http/index.ts` is imported
// in-process, `createApp` is called with no database, and the served
// `/openapi.json` is read back.  The result is the document a client sees.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { installGeneratedProject } from "./npm-install.js";

export type OpenApiDoc = {
  openapi: string;
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: Record<string, Record<string, unknown>>;
  security?: unknown;
};

const PROBE = `import { writeFileSync } from "node:fs";
const { createApp } = await import("./http/index.ts");
const app = createApp({} as never);
const res = await app.request("/openapi.json");
writeFileSync("openapi-out.json", await res.text());
`;

/** Generate `source`, install its `api` deployable, and return its served document. */
export async function extractHonoOpenApi(
  source: string,
  env: Record<string, string> = {},
): Promise<{ doc: OpenApiDoc; text: string }> {
  const root = mkdtempSync(join(tmpdir(), "loom-hono-openapi-"));
  try {
    const files = await generateSystemFiles(source);
    for (const [path, content] of files) {
      if (!path.startsWith("api/")) continue;
      const target = join(root, path.slice("api/".length));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    writeFileSync(join(root, "probe.mts"), PROBE);
    installGeneratedProject(root, { timeout: 300_000 });
    execFileSync("npx", ["tsx", "probe.mts"], {
      cwd: root,
      stdio: "pipe",
      timeout: 120_000,
      env: { ...process.env, ...env },
    });
    const text = readFileSync(join(root, "openapi-out.json"), "utf8");
    return { doc: JSON.parse(text) as OpenApiDoc, text };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Every `nullable` keyword in a document (3.0 spelling; absent from 3.1). */
export function nullableKeywordPaths(node: unknown, at = "#"): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => nullableKeywordPaths(n, `${at}/${i}`));
  if (node === null || typeof node !== "object") return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    k === "nullable" && typeof v === "boolean"
      ? [`${at}/nullable`]
      : nullableKeywordPaths(v, `${at}/${k}`),
  );
}
