// A `component … extern from "<p>"` stub is the single file `<p>.tsx`.  A
// hand-written module of another form is named beside the expected path, and no
// stub is written where it would take that module's place.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");

const SOURCE = `
system S {
  subdomain Notes {
    context NotesCtx has handlers { aggregate Note has crud { title: string } }
  }
  api NotesApi has routes(of: Notes)
  storage db { type: postgres }
  resource st { for: NotesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [st], serves: NotesApi, port: 3000 }
  ui Web {
    framework: react
    component RiskChip(score: int) extern from "widgets/chip"
    page Home { route: "/" body: RiskChip { score: 1 } }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
language Domain { term Note { plural: Notes } }
`;

function run(args: string[]): { out: string; status: number } {
  try {
    const out = execFileSync("node", [cli, ...args], { encoding: "utf8", stdio: "pipe" });
    return { out, status: 0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; status?: number };
    return { out: `${e.stdout ?? ""}${e.stderr ?? ""}`, status: e.status ?? 1 };
  }
}

const EXPECTED = "web/src/widgets/chip.tsx";

describe("a component module in another form", () => {
  it.each([
    "web/src/widgets/chip/index.tsx",
    "web/src/widgets/chip.ts",
    "web/src/widgets/chip.jsx",
  ])("%s is named, and no stub replaces it", (former) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-former-module-"));
    try {
      const ddd = path.join(dir, "s.ddd");
      fs.writeFileSync(ddd, asRoot(SOURCE));
      const out = path.join(dir, "out");
      fs.mkdirSync(path.dirname(path.join(out, former)), { recursive: true });
      fs.writeFileSync(path.join(out, former), "export default function Chip() { return null; }\n");

      const refused = run(["generate", "system", ddd, "-o", out]);
      expect(refused.status).toBe(1);
      expect(refused.out).toContain(`  ${EXPECTED}\n`);
      expect(refused.out).toContain(`found ${former} instead: move it to ${EXPECTED}`);
      expect(refused.out).not.toContain("ddd scaffold");

      const scaffolded = run(["scaffold", ddd, "-o", out]);
      expect(scaffolded.status).toBe(0);
      expect(scaffolded.out).toContain(`found ${former} instead`);
      expect(fs.existsSync(path.join(out, EXPECTED))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("`generate --merge` merges no stub beside it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-former-module-merge-"));
    try {
      const ddd = path.join(dir, "s.ddd");
      fs.writeFileSync(ddd, asRoot(SOURCE));
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
          {
            stdio: "pipe",
          },
        );
      const former = "web/src/widgets/chip/index.tsx";
      const out = path.join(dir, "out");
      fs.mkdirSync(path.dirname(path.join(out, former)), { recursive: true });
      fs.writeFileSync(path.join(out, former), "export default function Chip() { return null; }\n");
      git("init", "-q");
      git("add", "-A");
      git("commit", "-qm", "model and module");

      const refused = run(["generate", "system", ddd, "-o", out, "--merge"]);
      expect(refused.status).toBe(1);
      expect(refused.out).toContain(`found ${former} instead: move it to ${EXPECTED}`);
      expect(fs.existsSync(path.join(out, EXPECTED))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
