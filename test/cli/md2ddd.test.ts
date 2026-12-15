// `scripts/md2ddd.mjs` turns a Loom model written in Markdown into `.ddd`.
//
// What it promises, each pinned below:
//   * the output of a Markdown model is a valid Loom model (`ddd parse` is clean);
//   * every Loom token keeps its Markdown line and column, so a diagnostic on the
//     `.ddd` names the same spot in the `.loom.md` — the overlay invariant, and a
//     planted error reported at the Markdown position of the typo;
//   * imports of other Markdown files are followed and respelled to the `.ddd`;
//   * a hand-written `.ddd` is never overwritten;
//   * a heading that looks like code but names no block keyword is reported, not
//     silently dropped.
// The `ddd parse` checks spawn the CLI, which is how a user runs the output.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { convertProject, GENERATED_MARKER, tangle } from "../../scripts/md2ddd.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const cli = path.join(repoRoot, "bin", "cli.js");
const fixtures = path.join(repoRoot, "test", "fixtures", "md2ddd");
const shopMd = path.join(fixtures, "shop.loom.md");

function parse(file: string): { out: string; status: number } {
  const r = spawnSync("node", [cli, "parse", file], { encoding: "utf8" });
  return { out: `${r.stdout ?? ""}${r.stderr ?? ""}`, status: r.status ?? 1 };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "md2ddd-"));

describe("md2ddd", () => {
  it("converts a Markdown model into one `ddd parse` accepts with no diagnostics", () => {
    const dir = tmp();
    const { files, warnings } = convertProject(shopMd, { outDir: dir });
    expect(warnings).toEqual([]);
    const r = parse(files[0].output);
    expect(r.out).toContain("0 error(s), 0 warning(s).");
    expect(r.status).toBe(0);
  });

  it("keeps every Markdown column: an output character is the Markdown's own, or punctuation written over markup", () => {
    const md = fs.readFileSync(shopMd, "utf8").split("\n");
    const out = tangle(fs.readFileSync(shopMd, "utf8")).text.split("\n");
    expect(out.length).toBe(md.length);
    const overwritten: string[] = [];
    // Front matter is rewritten whole (`imports:` items, `system` on the closing `---`).
    const body = md.indexOf("---", 1) + 1;
    out.forEach((line, n) => {
      if (n < body) return;
      for (let c = 0; c < Math.min(line.length, md[n].length); c++) {
        if (line[c] !== " " && line[c] !== md[n][c]) overwritten.push(line[c]);
      }
    });
    expect(new Set(overwritten)).toEqual(new Set(["{", "}", ":", "="]));
  });

  it("reports an error in a table cell at that cell's Markdown line and column", () => {
    const dir = tmp();
    const md = fs.readFileSync(shopMd, "utf8").replace("`datetime` |", "`datetim` |");
    const src = path.join(dir, "bad.loom.md");
    fs.writeFileSync(src, md);
    const { files } = convertProject(src);
    const lines = md.split("\n");
    const line = lines.findIndex((l) => l.includes("`datetim`"));
    const column = lines[line].indexOf("`datetim`") + 2;
    const r = parse(files[0].output);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain(`bad.ddd:${line + 1}:${column} error: Unknown type 'datetim'`);
  });

  it("follows Markdown imports and respells them to the converted `.ddd`", () => {
    const dir = tmp();
    const { files } = convertProject(path.join(fixtures, "split", "main.loom.md"), { outDir: dir });
    expect(files.map((f) => path.relative(dir, f.output)).sort()).toEqual(
      ["main.ddd", path.join("sales", "sales.ddd")].sort(),
    );
    expect(files[0].text).toContain('import "./sales/sales.ddd"');
    const r = parse(path.join(dir, "main.ddd"));
    expect(r.out).toContain("0 error(s), 0 warning(s).");
  });

  it("refuses to overwrite a `.ddd` it did not write, and rewrites its own", () => {
    const dir = tmp();
    const src = path.join(dir, "m.loom.md");
    fs.copyFileSync(shopMd, src);
    fs.writeFileSync(path.join(dir, "m.ddd"), "system Hand { }\n");
    expect(() => convertProject(src)).toThrow(/not written by md2ddd/);
    fs.writeFileSync(path.join(dir, "m.ddd"), `${GENERATED_MARKER}m.loom.md\n`);
    expect(() => convertProject(src)).not.toThrow();
  });

  it("warns about a code heading that names no block keyword instead of dropping it silently", () => {
    const { warnings } = tangle(
      "## `subdomain S`\n\n### `criterion ByCode(c: string) of Order = code == c`\n",
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ line: 3, column: 5 });
    expect(warnings[0].message).toContain("read as prose");
  });

  it("reads only ```loom fences as code; other fences and prose are blanked", () => {
    const md = "Prose.\n\n```ddd\nsystem Snippet { }\n```\n\n```loom\nsystem Real { }\n```\n";
    expect(tangle(md).text.trim()).toBe("system Real { }");
  });
});
