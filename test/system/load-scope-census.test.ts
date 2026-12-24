// Load-scope census: the row scope a body's by-id load reads through is ONE
// plan fact, `byIdLoadScope` (`src/ir/plan/load-scope.ts`).
//
// A `let o = Repo.get(id)` whose row the body only reads goes through the read
// scope, as the derived by-id route does; one whose row the body changes goes
// through the write scope.  The Hono workflow-statement target renders every handler, workflow
// and reaction body, so each of its construction sites hands it the scope the
// plan answers for that body — never a literal, which is a body choosing its
// own scope.  A site that passes `"write"` for a row the body reads answers 404 for
// a row the derived route serves (`policy-row-rules-scaffolded`).

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const ROOT = path.resolve(__dirname, "../..");
const SCANNED = ["src/generator", "src/platform"];
const TARGET = "honoWorkflowStmtTarget";
/** The target's load-scope parameter, counted from zero. */
const LOAD_SCOPE_ARG = 3;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

/** The file's text with line and block comments blanked, so prose naming the
 *  target is not a call of it. */
function code(rel: string): string {
  return fs
    .readFileSync(path.join(ROOT, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

/** The top-level arguments of the call whose `(` is at `open`. */
function callArgs(src: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        args.push(src.slice(start, i).trim());
        return args.filter((a) => a !== "");
      }
    } else if (c === "," && depth === 1) {
      args.push(src.slice(start, i).trim());
      start = i + 1;
    }
  }
  throw new Error(`unbalanced call at offset ${open}`);
}

interface Site {
  readonly file: string;
  readonly loadScope: string | undefined;
}

const SITES: Site[] = SCANNED.flatMap(sourceFiles).flatMap((file) => {
  const src = code(file);
  const out: Site[] = [];
  const call = new RegExp(`(?<!function )\\b${TARGET}\\s*\\(`, "g");
  for (const m of src.matchAll(call)) {
    const open = m.index + m[0].length - 1;
    out.push({ file, loadScope: callArgs(src, open)[LOAD_SCOPE_ARG] });
  }
  return out;
});

describe("load-scope census: a body's by-id load scope comes from byIdLoadScope", () => {
  it("reaches every construction site of the Hono workflow-statement target", () => {
    expectReach(`${TARGET} call sites`, SITES.length, 7);
  });

  it("every site passes the plan's answer, never a literal", () => {
    const offenders = SITES.filter((s) => !/\bbyIdLoadScope\s*\(/.test(s.loadScope ?? "")).map(
      (s) => `${s.file}: ${s.loadScope ?? "(no load-scope argument)"}`,
    );
    expect(
      offenders,
      "pass `byIdLoadScope(<body>, ctx)` (src/ir/plan/load-scope.ts) as the target's load scope",
    ).toEqual([]);
  });
});
