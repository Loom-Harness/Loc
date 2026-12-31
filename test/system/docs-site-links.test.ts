// The published docs site has no dead links.
//
// `docs/build.mjs` renders the docs into the GitHub Pages site and, as its
// last step, resolves every relative href and `#anchor` on the built pages
// (a link to a repository file the site does not publish is rewritten to its
// GitHub URL first).  This runs that build into a scratch directory and
// requires it to report nothing — the same check pages.yml runs before it
// deploys, here in the fast tier.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { strayTabMarkers } from "../../docs/tab-blocks.mjs";

const ROOT = join(import.meta.dirname, "..", "..");

describe("docs site", () => {
  it("builds with every relative link and anchor resolving", () => {
    const out = mkdtempSync(join(tmpdir(), "loom-docs-site-"));
    const r = spawnSync("node", [join(ROOT, "docs", "build.mjs")], {
      encoding: "utf8",
      env: { ...process.env, LOOM_DOCS_OUT: out },
    });
    const broken = (r.stderr ?? "").split("\n").filter((l) => l.startsWith("  "));
    expect(broken, r.stderr).toEqual([]);
    expect(r.status).toBe(0);
    // Vacuity guard: the check ran over a real site.
    expect(r.stdout).toContain("checked   every relative link and anchor resolves");
    expect(r.stdout).toMatch(/rendered {2}architecture\/request-context\.md/);

    // A repeated heading is numbered as GitHub numbers it (`x`, `x-1`), so no
    // page carries one anchor twice.
    const pages = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) =>
      f.endsWith(".html"),
    );
    const duplicated: string[] = [];
    let numbered = 0;
    for (const page of pages) {
      const seen = new Set<string>();
      const html = readFileSync(join(out, page), "utf8");
      for (const [, id] of html.matchAll(/<h[1-6] id="([^"]*)"/g)) {
        if (seen.has(id!)) duplicated.push(`${page}#${id}`);
        else if (seen.has(id!.replace(/-\d+$/, ""))) numbered++;
        seen.add(id!);
      }
    }
    expect(duplicated).toEqual([]);
    expect(numbered).toBeGreaterThan(0);
  }, 120_000);

  it("refuses a tab block closed by anything but `::: end`", () => {
    const block = (close: string) => `::: tabs backend\n== node\ntext\n${close}\nafter`;
    expect(strayTabMarkers(block("::: end"))).toEqual([]);
    expect(strayTabMarkers(`\`\`\`text\n${block(":::")}\n\`\`\``)).toEqual([]);
    expect(strayTabMarkers(block(":::"))).toEqual([
      "4: ':::' is no tab marker; a tab block closes with '::: end'",
      "1: '::: tabs' has no '::: end'",
    ]);
    expect(strayTabMarkers(`${block(":::")}\n${block("::: end")}`)).toEqual([
      "4: ':::' is no tab marker; a tab block closes with '::: end'",
      "1: '::: tabs' has no '::: end' before the next '::: tabs'",
    ]);
    expect(strayTabMarkers("text\n::: end")).toEqual(["2: '::: end' closes no '::: tabs'"]);
  });
});
