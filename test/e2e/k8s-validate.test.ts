import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { declareRunPrecondition } from "./support/run-precondition.js";

// ---------------------------------------------------------------------------
// Kubernetes/Helm validation e2e (docs/kubernetes.md).
//
// For each fixture: `ddd generate system --k8s`, then statically validate the
// emitted deployment artifacts WITHOUT a cluster —
//   1. `helm lint`            — chart well-formedness.
//   2. `helm template` → `kubeconform -strict` — the RENDERED manifests
//      validate against the real Kubernetes API JSON schemas.
//   3. `kubeconform -strict`  — the raw `k8s/` manifests (default-values
//      render) validate too.
//
// This is the cheap, deterministic tier: it catches schema-level breakage
// (bad apiVersion, wrong field types, malformed probes/secretRefs) that the
// unit tests (which only assert substrings) can't.  A real kind-cluster
// smoke (install the chart, wait for rollout, curl /ready) is a heavier
// follow-up tier — see docs/kubernetes.md.
//
// Opt-in via LOOM_K8S=1; requires `helm` + `kubeconform` on PATH (the
// k8s-build.yml workflow installs both).  Skips cleanly when either is
// absent so a local `LOOM_K8S=1` without the tools doesn't hard-fail.
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const ENABLED = process.env.LOOM_K8S === "1";

function hasTool(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const TOOLS = declareRunPrecondition({
  suite: "generated Helm chart + k8s manifests validate",
  gate: "LOOM_K8S=1",
  enabled: ENABLED,
  requirements: [
    { name: "helm on PATH", ok: hasTool("helm", ["version"]) },
    { name: "kubeconform on PATH", ok: hasTool("kubeconform", ["-v"]) },
  ],
});

// Representative fixtures spanning the seams the emitter has to get right:
// multi-backend + frontend ingress (hono + react), the Phoenix SECRET_KEY_BASE
// secret, and a Java SPRING_DATASOURCE_PASSWORD secret.
const FIXTURES: string[] = [
  "web/src/examples/inheritance-system.ddd", // hono backend + react frontend (ingress, DB secret)
  "web/src/examples/storefront-elixir.ddd", // phoenix (SECRET_KEY_BASE → Secret)
  "examples/acme.ddd", // multi-deployable showcase
  "web/src/examples/broker-channels-system.ddd", // broker credentials
];

/** The values keys `helm install` needs: every empty one a workload or a
 *  broker lists, apart from the optional blocks. */
function requiredKeys(helmDir: string): string[] {
  const keys: string[] = [];
  let workload = "";
  let block = "";
  for (const line of fs.readFileSync(path.join(helmDir, "values.yaml"), "utf8").split("\n")) {
    const key = /^( *)([A-Za-z_][\w-]*):(?: ("")?)?/.exec(line);
    if (!key) continue;
    if (key[1] === "") workload = key[2]!;
    else if (key[1] === "  ") block = key[2]!;
    else if (key[1] === "    " && key[3] && workload !== "global") {
      if (!["ingress", "channels", "wiring"].includes(block)) {
        keys.push(`${workload}.${block}.${key[2]}`);
      }
    }
  }
  return keys;
}

const setAll = (keys: string[]): string[] => keys.flatMap((k) => ["--set", `${k}=set-by-test`]);

/** `helm template`, answering its output or the text it failed with. */
function render(release: string, helmDir: string, flags: string[]): string {
  try {
    return execFileSync("helm", ["template", release, helmDir, ...flags], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    return String((e as { stderr?: unknown }).stderr);
  }
}

/** Each Service's name with the pods its selector picks among `docs`. */
function routes(docs: string[]): Map<string, string[]> {
  const labels = (text: string): string[] =>
    text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.startsWith("app.kubernetes.io/"));
  const name = (doc: string): string => /^metadata:\n {2}name: (\S+)/m.exec(doc)![1]!;
  const pods = docs
    .filter((d) => /^kind: Deployment$/m.test(d))
    .map((d) => ({
      name: name(d),
      labels: labels(/ {2}template:\n {4}metadata:\n {6}labels:\n((?: {8}app.*\n)+)/.exec(d)![1]!),
    }));
  return new Map(
    docs
      .filter((d) => /^kind: Service$/m.test(d))
      .map((d) => {
        const selector = labels(/ {2}selector:\n((?: {4}app.*\n)+)/.exec(d)![1]!);
        return [
          name(d),
          pods.filter((p) => selector.every((l) => p.labels.includes(l))).map((p) => p.name),
        ];
      }),
  );
}

describe.skipIf(!TOOLS)("generated Helm chart + k8s manifests validate (LOOM_K8S=1)", () => {
  it.each(FIXTURES)("%s — helm lint + kubeconform", (fixture) => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-k8s-"));
    try {
      execFileSync("node", [cli, "generate", "system", fixture, "-o", outDir, "--k8s"], {
        stdio: "inherit",
        cwd: repoRoot,
      });
      const helmDir = path.join(outDir, "helm");
      const k8sDir = path.join(outDir, "k8s");
      if (!fs.existsSync(path.join(helmDir, "Chart.yaml"))) {
        throw new Error(`${fixture}: no helm/Chart.yaml emitted (does it declare a system?)`);
      }

      // 1. Chart well-formedness.
      execFileSync("helm", ["lint", helmDir], { stdio: "inherit", cwd: repoRoot });

      // 2. Rendered manifests validate against the k8s API schemas.
      const rendered = execFileSync(
        "helm",
        ["template", "rel", helmDir, ...setAll(requiredKeys(helmDir))],
        {
          cwd: repoRoot,
          maxBuffer: 32 * 1024 * 1024,
        },
      );
      const renderedFile = path.join(outDir, "_rendered.yaml");
      fs.writeFileSync(renderedFile, rendered);
      execFileSync(
        "kubeconform",
        ["-strict", "-summary", "-schema-location", "default", renderedFile],
        { stdio: "inherit", cwd: repoRoot },
      );

      // The chart refuses each secret it is not given, and names it.
      const keys = requiredKeys(helmDir);
      expect(keys.length).toBeGreaterThan(0);
      for (const missing of keys) {
        const flags = setAll(keys.filter((k) => k !== missing));
        expect(render("rel", helmDir, flags), missing).toContain(`set ${missing}`);
      }

      // The password in each channel URL is one its broker knows.
      const full = render("rel", helmDir, setAll(keys));
      for (const [, password] of full.matchAll(/-channel-[\w-]+: "\w+:\/\/\w*:(\w+)@/g)) {
        expect(full.split(password!).length, "uses of a broker password").toBeGreaterThan(2);
      }

      // Two releases in one namespace: a Service routes to its own release's
      // pods and to no others.
      const docs = ["one", "two"].flatMap((r) => render(r, helmDir, setAll(keys)).split(/^---$/m));
      const targets = routes(docs);
      expect(targets.size).toBeGreaterThan(0);
      for (const [service, pods] of targets) expect(pods, service).toEqual([service]);

      // 3. Raw default-values manifests validate too.
      execFileSync("kubeconform", ["-strict", "-summary", "-schema-location", "default", k8sDir], {
        stdio: "inherit",
        cwd: repoRoot,
      });
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
