import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { githubHeadingSlug } from "../../src/diagnostics/code-docs.js";
import { expectReach } from "../_helpers/census-reach.js";

// `docs/language-reference/` is the one language reference.  A decision that
// changes what a model says, or what it means, names the chapter section that
// describes it, so a ruling cannot land without its page.  Each decision file
// carries one line:
//
//   **Reference:** [ch 03 § Fields](../language-reference/03-domain-modeling.md#fields)
//   **Reference:** none — <why no model author sees a change>

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIR = path.join(ROOT, "docs/decisions");

const LINE = /^\*\*Reference:\*\* (.*)$/gm;
const LINK = /\[[^\]]+\]\(\.\.\/language-reference\/([0-9]{2}-[a-z0-9-]+\.md)#([^)\s]+)\)/g;

const slugCache = new Map<string, Set<string>>();

/** The heading anchors of one chapter; `#` lines inside fences are code. */
function anchorsOf(chapter: string): Set<string> {
  let slugs = slugCache.get(chapter);
  if (slugs) return slugs;
  slugs = new Set();
  const file = path.join(ROOT, "docs/language-reference", chapter);
  if (fs.existsSync(file)) {
    let fenced = false;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (line.startsWith("```")) fenced = !fenced;
      const m = fenced ? null : /^#{1,6} (.+)$/.exec(line);
      if (m?.[1]) slugs.add(githubHeadingSlug(m[1]));
    }
  }
  slugCache.set(chapter, slugs);
  return slugs;
}

function referenceProblems(name: string, text: string): string[] {
  const lines = [...text.matchAll(LINE)].map((m) => m[1] as string);
  if (lines.length !== 1) return [`${name}: needs exactly one \`**Reference:**\` line`];
  const value = lines[0] as string;
  if (value.startsWith("none")) {
    return /^none — \S.{9,}/.test(value) ? [] : [`${name}: \`none\` needs \`— <reason>\``];
  }
  const links = [...value.matchAll(LINK)];
  if (links.length === 0) return [`${name}: names no chapter section`];
  return links
    .filter((m) => !anchorsOf(m[1] as string).has(m[2] as string))
    .map((m) => `${name}: ${m[1]}#${m[2]} is not a heading`);
}

describe("every decision names its place in the language reference", () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".md"));

  it("each decision file names a chapter section, or says why none", () => {
    expectReach("decision files", files.length, 120);
    const problems = files.flatMap((f) =>
      referenceProblems(f, fs.readFileSync(path.join(DIR, f), "utf8")),
    );
    expect(problems).toEqual([]);
  });

  it("refuses a missing line, a bare none and a dead anchor", () => {
    const good = "[x](../language-reference/03-domain-modeling.md#3-domain-modeling)";
    expect(referenceProblems("a", "# D-A\n")).toHaveLength(1);
    expect(referenceProblems("b", "**Reference:** none\n")).toHaveLength(1);
    expect(
      referenceProblems("c", `**Reference:** ${good.replace("#3-", "#gone-")}\n`),
    ).toHaveLength(1);
    expect(referenceProblems("d", "**Reference:** none — changes only the build\n")).toEqual([]);
  });
});
