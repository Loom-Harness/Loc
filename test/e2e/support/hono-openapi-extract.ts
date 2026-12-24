// The extraction path the OpenAPI-as-reference-contract work relies on: a
// generated `platform: node` backend is installed, `host/app.ts` is imported
// in-process, `createApp` is called with no database, and the served
// `/openapi.json` is read back.  The result is the document a client sees.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { withPlurals } from "../../_helpers/plurals.js";
import { installGeneratedProject } from "./npm-install.js";

export type OpenApiDoc = {
  openapi: string;
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: Record<string, Record<string, unknown>>;
  security?: unknown;
};

const PROBE = `import { writeFileSync } from "node:fs";
const { createApp } = await import("./host/app.ts");
const app = createApp({} as never);
const res = await app.request("/openapi.json", { headers: { authorization: "Bearer probe-scrape-token" } });
writeFileSync("openapi-out.json", await res.text());
`;

/** Generate `source`, install its `api` deployable and run `use` in its directory. */
export async function withHonoProject<T>(
  source: string,
  use: (dir: string) => T | Promise<T>,
): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "loom-hono-openapi-"));
  try {
    const files = await generateSystemFiles(withPlurals(source));
    // The node deployable is the directory that carries the generated `host/app.ts`.
    const prefix = [...files.keys()]
      .find((p) => p.endsWith("/host/app.ts"))
      ?.replace(/host\/app\.ts$/, "");
    if (!prefix) throw new Error("no node deployable emitted");
    for (const [path, content] of files) {
      if (!path.startsWith(prefix)) continue;
      const target = join(root, path.slice(prefix.length));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    writeFileSync(join(root, "probe.mts"), PROBE);
    installGeneratedProject(root, { timeout: 300_000 });
    return await use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The environment a probe runs in: the host's, minus the OIDC variables. */
function cleanEnv(env: Record<string, string>): NodeJS.ProcessEnv {
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith("OIDC_")) delete base[k];
  return { ...base, SCRAPE_TOKEN: "probe-scrape-token", ...env };
}

/** Read the document a project's `createApp({})` serves, with no env but `env`. */
export function readServedDocument(
  dir: string,
  env: Record<string, string> = {},
): { doc: OpenApiDoc; text: string } {
  execFileSync("npx", ["tsx", "probe.mts"], {
    cwd: dir,
    stdio: "pipe",
    timeout: 120_000,
    env: cleanEnv(env),
  });
  const text = readFileSync(join(dir, "openapi-out.json"), "utf8");
  return { doc: JSON.parse(text) as OpenApiDoc, text };
}

/** Run a `.mts` script in the project; return its exit status and output. */
export function runScript(
  dir: string,
  code: string,
  env: Record<string, string> = {},
): { status: number; output: string } {
  writeFileSync(join(dir, "script.mts"), code);
  const r = spawnSync("npx", ["tsx", "script.mts"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120_000,
    env: cleanEnv(env),
  });
  return { status: r.status ?? -1, output: `${r.stdout}${r.stderr}` };
}

/** Generate `source`, install it, and return its served document. */
export function extractHonoOpenApi(
  source: string,
  env: Record<string, string> = {},
): Promise<{ doc: OpenApiDoc; text: string }> {
  return withHonoProject(source, (dir) => readServedDocument(dir, env));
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

/** A model with OIDC sign-in, a `requires` gate and `auth: required`. */
export const OIDC_SYSTEM = `
system Helpdesk {
  roles { agent }
  user { id: string role: string email: string permissions: string[] }
  auth {
    enforcement: opt
    provider: keycloak
    oidc {
      issuer: env("OIDC_ISSUER")
      clientId: env("OIDC_CLIENT_ID")
    }
    sessions: cookie
    claims: { role: "realm_access.roles" }
  }
  subdomain S {
    context C has handlers {
      aggregate Ticket is optimisticallyConcurrent, has crud {
        subject: string
        operation close() requires currentUser.role == agent {
        }
      }
    }
  }
  api SApi has routes(of: S)
  storage loomDb { type: postgres }
  resource cState { for: C, kind: state, use: loomDb }
  deployable api { platform: node contexts: [C] dataSources: [cState] serves: SApi port: 3000 auth: required }
}
`;
