import { execSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cliInvocation, renderStarter } from "../../src/cli/new-templates.js";
import { factsFor } from "../../src/platform/metadata.js";
import { frameworkFacts } from "../../src/platform/target-facts.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

function runCli(args: string[]): { stdout: string; stderr: string; status: number } {
  try {
    const stdout = execSync(`node ${cli} ${args.join(" ")}`, {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    return { stdout, stderr: "", status: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", status: e.status ?? 1 };
  }
}

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "loom-new-"));
}

const platforms = ["node", "dotnet", "elixir", "java"] as const;
const templates = ["blank", "crud"] as const;
const backendPort: Record<string, number> = { node: 3000, dotnet: 8080, elixir: 4000, java: 8081 };

describe("ddd new — scaffold matrix", () => {
  for (const platform of platforms) {
    // `tenant` is written for the reference pair; see its own case below.
    for (const template of templates) {
      it(`scaffolds + validates ${platform}/${template}`, () => {
        const tmp = tmpdir();
        const out = path.join(tmp, "proj");
        const r = runCli([
          "new",
          "myApp",
          "-o",
          out,
          "--platform",
          platform,
          "--template",
          template,
        ]);
        expect(r.status).toBe(0);

        // The three starter files exist.
        const ddd = path.join(out, "main.ddd");
        expect(fs.existsSync(ddd)).toBe(true);
        expect(fs.existsSync(path.join(out, "README.md"))).toBe(true);
        expect(fs.existsSync(path.join(out, ".loomignore"))).toBe(true);

        // The model wires to the chosen backend + port.
        const src = fs.readFileSync(ddd, "utf8");
        expect(src).toContain(`platform: ${platform}`);
        expect(src).toContain(`port: ${backendPort[platform]}`);

        // Drift guard: the scaffolded model must pass full generation.
        const gen = runCli(["generate", "system", ddd, "--json"]);
        expect(gen.status).toBe(0);
        const report = JSON.parse(gen.stdout) as {
          ok: boolean;
          diagnostics: { severity?: string; code?: string; message?: string }[];
          deployables: { name: string; platform: string; port: number }[];
        };
        expect(report.ok).toBe(true);
        // ...and CLEANLY.  `ok` is true with warnings, so this is the
        // assertion that keeps a fresh `ddd new` from scolding the user on
        // their first `ddd parse`.  A starter is the one model in
        // the repo that must be exemplary.  A frozen backend adds the one warning
        // that says it is experimental.
        expect(
          (report.diagnostics ?? []).map((d) => d.code),
          `${platform}/${template} scaffolds without other diagnostics`,
        ).toEqual(factsFor(platform)?.frozen ? ["loom.target-experimental"] : []);
        expect(report.deployables.some((d) => d.platform === platform)).toBe(true);

        fs.rmSync(tmp, { recursive: true });
      });
    }
  }
});

describe("ddd new --help", () => {
  it("names every file a scaffold writes", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "proj");
    expect(runCli(["new", "myApp", "-o", out]).status).toBe(0);
    const help = runCli(["new", "--help"]).stdout.replace(/\s+/g, " ");
    for (const file of fs.readdirSync(out)) {
      expect(help).toContain(file === "README.md" ? "README" : file);
    }
    fs.rmSync(tmp, { recursive: true });
  });
});

describe("ddd new — the crud starter's named read is on the wire", () => {
  // The starter's list read is a criterion + retrieval pair; `pagedHandler` +
  // `pagedRoute` expose it as a paged GET on every backend.
  for (const platform of ["node", "dotnet", "elixir", "java", "python"] as const) {
    it(`${platform}: serves GET /tasks/projections/tasks_in_project`, async () => {
      const src = renderStarter({
        name: "myApp",
        template: "crud",
        platform,
        design: platform === "elixir" ? "coreComponents" : "shadcn",
        invocation: "ddd",
      });
      expect(src).toContain("pagedHandler(of: TasksInProject)");
      expect(src).toContain("pagedRoute(of: TasksInProject)");
      const files = await generateSystemFiles(withPlurals(src));
      const routed = [...files.values()].some((c) =>
        c.includes("/tasks/projections/tasks_in_project"),
      );
      expect(routed).toBe(true);
    });
  }
});

describe("ddd new — platform/frontend wiring", () => {
  it("node scaffolds a separate React frontend (default shadcn)", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    runCli(["new", "app", "-o", out]); // node is the default platform
    const src = fs.readFileSync(path.join(out, "main.ddd"), "utf8");
    expect(src).toContain("platform: web");
    expect(src).toContain("design: shadcn");
    fs.rmSync(tmp, { recursive: true });
  });

  it("elixir defaults to a LiveView fullstack (coreComponents, no web deployable)", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    runCli(["new", "app", "-o", out, "--platform", "elixir"]);
    const src = fs.readFileSync(path.join(out, "main.ddd"), "utf8");
    expect(src).toContain("design: coreComponents");
    expect(src).not.toContain("platform: web");
    fs.rmSync(tmp, { recursive: true });
  });

  it("elixir + a React pack scaffolds backend + React frontend", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    runCli(["new", "app", "-o", out, "--platform", "elixir", "--design", "shadcn"]);
    const src = fs.readFileSync(path.join(out, "main.ddd"), "utf8");
    expect(src).toContain("platform: elixir");
    expect(src).toContain("platform: web");
    expect(src).toContain("design: shadcn");
    fs.rmSync(tmp, { recursive: true });
  });

  it("a vue pack scaffolds a `platform: web` frontend (design implies platform)", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    runCli(["new", "app", "-o", out, "--design", "vuetify"]);
    const src = fs.readFileSync(path.join(out, "main.ddd"), "utf8");
    expect(src).toContain("platform: web");
    expect(src).toContain("design: vuetify");
    expect(src).toContain("port: 3003");
    expect(src).toContain("framework: vue");
    fs.rmSync(tmp, { recursive: true });
  });

  it("a svelte pack scaffolds the frontend on Svelte's web default port, in main.ddd and the README", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    runCli(["new", "p", "-o", out, "--platform", "node", "--design", "shadcnSvelte"]);
    const src = fs.readFileSync(path.join(out, "main.ddd"), "utf8");
    const readme = fs.readFileSync(path.join(out, "README.md"), "utf8");
    const port = frameworkFacts("svelte")?.webDefaultPort;
    expect(port).toBe(3002);
    expect(src).toContain("framework: svelte");
    expect(src).toContain(`port: ${port}`);
    expect(readme).toContain(`- Frontend (Svelte): http://localhost:${port}`);
    fs.rmSync(tmp, { recursive: true });
  });

  it("shadcnVue scaffolds a vue frontend on a dotnet backend", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    runCli(["new", "app", "-o", out, "--platform", "dotnet", "--design", "shadcnVue"]);
    const src = fs.readFileSync(path.join(out, "main.ddd"), "utf8");
    expect(src).toContain("platform: dotnet");
    expect(src).toContain("platform: web");
    expect(src).toContain("design: shadcnVue");
    fs.rmSync(tmp, { recursive: true });
  });
});

describe("ddd new — guards and ergonomics", () => {
  it("prints the platform hint when --platform is defaulted", () => {
    const tmp = tmpdir();
    const r = runCli(["new", "app", "-o", path.join(tmp, "p")]);
    expect(r.stdout).toContain("platform: node (default)");
    fs.rmSync(tmp, { recursive: true });
  });

  // Item 37 / ruling D11: `npx ddd` outside the clone resolves the unrelated
  // public npm package `ddd`, so every regenerate hint `ddd new` writes names
  // the invocation that actually ran (`node /abs/bin/cli.js`).
  it("prints the invocation that ran, never `npx ddd`, in the hint, README and main.ddd", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    const r = runCli(["new", "app", "-o", out]);
    expect(r.status).toBe(0);
    const ran = `node ${cli}`;
    const readme = fs.readFileSync(path.join(out, "README.md"), "utf8");
    const header = fs.readFileSync(path.join(out, "main.ddd"), "utf8");
    expect(r.stdout).toContain(`next: cd ${out} && ${ran} generate system main.ddd -o .`);
    expect(readme).toContain(`${ran} generate system main.ddd -o .`);
    expect(header).toContain(`//   ${ran} generate system main.ddd -o .`);
    for (const text of [r.stdout, readme, header]) {
      expect(text).not.toMatch(/npx ddd generate/);
    }
    fs.rmSync(tmp, { recursive: true });
  });

  it("cliInvocation derives the command from argv and quotes a path with spaces", () => {
    expect(cliInvocation(["/usr/bin/node", "/opt/loom/bin/cli.js", "new"])).toBe(
      "node /opt/loom/bin/cli.js",
    );
    expect(cliInvocation(["/usr/bin/node", "/my loom/bin/cli.js"])).toBe(
      "node '/my loom/bin/cli.js'",
    );
    expect(cliInvocation(["/usr/bin/node"])).toBe("ddd");
  });

  it("rejects --design coreComponents with a non-elixir platform", () => {
    const tmp = tmpdir();
    const r = runCli([
      "new",
      "app",
      "-o",
      path.join(tmp, "p"),
      "--platform",
      "node",
      "--design",
      "coreComponents",
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("coreComponents requires --platform elixir");
    expect(fs.existsSync(path.join(tmp, "p"))).toBe(false);
    fs.rmSync(tmp, { recursive: true });
  });

  it("rejects an unknown platform", () => {
    const tmp = tmpdir();
    const r = runCli(["new", "app", "-o", path.join(tmp, "p"), "--platform", "rust"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('unknown --platform "rust"');
    fs.rmSync(tmp, { recursive: true });
  });

  it("refuses a non-empty directory without --force, then accepts it with --force", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "p");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "keep.txt"), "x", "utf8");

    const refused = runCli(["new", "app", "-o", out]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("directory not empty");
    expect(fs.existsSync(path.join(out, "main.ddd"))).toBe(false);

    const forced = runCli(["new", "app", "-o", out, "--force"]);
    expect(forced.status).toBe(0);
    expect(fs.existsSync(path.join(out, "main.ddd"))).toBe(true);
    expect(fs.existsSync(path.join(out, "keep.txt"))).toBe(true); // pre-existing file untouched
    fs.rmSync(tmp, { recursive: true });
  });
});

describe("ddd new — the signed-in, multi-tenant starter", () => {
  it("scaffolds + validates cleanly, and compose carries Keycloak and the sign-in", () => {
    const tmp = tmpdir();
    const out = path.join(tmp, "proj");
    expect(runCli(["new", "myApp", "-o", out, "--template", "tenant"]).status).toBe(0);
    const ddd = path.join(out, "main.ddd");
    const gen = runCli(["generate", "system", ddd, "--json"]);
    expect(gen.status).toBe(0);
    const report = JSON.parse(gen.stdout) as { ok: boolean; diagnostics?: unknown[] };
    expect(report.ok).toBe(true);
    expect(report.diagnostics ?? []).toEqual([]);

    expect(runCli(["generate", "system", ddd, "-o", path.join(tmp, "gen")]).status).toBe(0);
    const compose = fs.readFileSync(path.join(tmp, "gen", "docker-compose.yml"), "utf8");
    expect(compose).toContain("keycloak:");
    expect(fs.readFileSync(path.join(out, "README.md"), "utf8")).toContain("demo-admin");
    fs.rmSync(tmp, { recursive: true });
  });

  it("is refused outside node + shadcn, which it is written for", () => {
    const tmp = tmpdir();
    const r = runCli([
      "new",
      "x",
      "-o",
      path.join(tmp, "p"),
      "--template",
      "tenant",
      "--platform",
      "java",
    ]);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("--platform node");
    fs.rmSync(tmp, { recursive: true });
  });
});

// A missing term raises no diagnostic: the name is exposed as written
// (`/api/project`), while the starter's README says `/api/projects`.
describe("ddd new — every starter aggregate declares its plural", () => {
  it.each(["blank", "crud", "tenant"] as const)("%s", (template) => {
    const src = renderStarter({
      name: "app",
      template,
      platform: "node",
      design: "shadcn",
      invocation: "ddd",
    });
    const aggregates = [...src.matchAll(/^\s*aggregate (\w+)/gm)].map((m) => m[1]);
    expect(aggregates.length).toBeGreaterThan(0);
    for (const name of aggregates) expect(src).toContain(`term ${name} { plural: ${name}s }`);
  });
});
