// Field-shape coverage of the React build gate.
//
// Every scaffolded create/update form renders one input per FIELD SHAPE (a
// scalar `T[]` is a tag editor, an optional `X id?` a nullable picker), so a
// defect lives in the handling of ONE shape, and only a build gate whose corpus
// CONTAINS the shape finds it.  This gate reads the corpus that build gate
// builds and asserts it covers every shape.  The frozen frontends render no
// forms.  It is a fast-tier TEXT scan: it decides whether the expensive gate is
// pointed at the right models.
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { reactBuildExamples } from "../e2e/react-build-cases.js";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");

/** The shapes a scaffolded form must be able to render.  Each is matched
 *  against a DECLARED FIELD of an aggregate or value object — never against a
 *  `store`/`state` block, which is the position that made the Angular gate look
 *  covered while `controlInit` stayed unreached. */
const SHAPES: ReadonlyArray<{ id: string; re: RegExp; why: string }> = [
  { id: "string", re: /^\s*\w+:\s*string\s*$/m, why: "text input" },
  { id: "int", re: /^\s*\w+:\s*(?:int|long)\s*$/m, why: "number input" },
  { id: "decimal", re: /^\s*\w+:\s*decimal\s*$/m, why: "decimal input" },
  { id: "money", re: /^\s*\w+:\s*money\s*$/m, why: "money input (scale-4 wire string)" },
  { id: "bool", re: /^\s*\w+:\s*bool\s*$/m, why: "checkbox" },
  { id: "datetime", re: /^\s*\w+:\s*datetime\s*$/m, why: "date/time picker" },
  {
    id: "optional-scalar",
    re: /^\s*\w+:\s*(?:string|int|decimal|money|bool|datetime)\?\s*$/m,
    why: "a nullable input",
  },
  { id: "enum", re: /^\s*\w+:\s*[A-Z]\w*\s*$/m, why: "select — an enum-typed field" },
  { id: "id-ref", re: /^\s*\w+:\s*[A-Z]\w*\s+id\s*$/m, why: "FK picker" },
  // F-032: the vue `IdLink` crash.  #2885 fixed it by adding exactly this.
  { id: "id-ref-optional", re: /^\s*\w+:\s*[A-Z]\w*\s+id\?\s*$/m, why: "NULLABLE FK picker" },
  // F-033: `FormControl(null)` against `string[]` — `ng build` failure.
  {
    id: "scalar-array",
    re: /^\s*\w+:\s*(?:string|int|decimal|money|bool|datetime)\[\]\s*$/m,
    why: "SCALAR array editor",
  },
  { id: "vo", re: /^\s*\w+:\s*[A-Z]\w*\s*$/m, why: "nested value-object fieldset" },
  { id: "vo-array", re: /^\s*\w+:\s*[A-Z]\w*\[\]\s*$/m, why: "repeating value-object rows" },
  { id: "file", re: /^\s*\w+:\s*File\s*$/m, why: "file upload" },
];

/** The `.ddd` text the framework's build gate builds. */
function corpusFor(_framework: "react"): string {
  return reactBuildExamples
    .map((e) => path.join(repoRoot, e.ddd))
    .map((p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : ""))
    .join("\n");
}

/** Strip `store { … }` / `state { … }` blocks before matching.  A field there
 *  never reaches a scaffolded form's control initialiser, so counting it is
 *  exactly the false sense of coverage that let F-033 ship. */
function formReachable(src: string): string {
  return src.replace(/\b(?:store|state)\s*\{[\s\S]*?\n\s*\}/g, "");
}

const FRAMEWORKS = ["react"] as const;

/** Shapes a framework's corpus does not yet carry.  Each entry is DEBT: it
 *  names a shape that framework's build gate cannot fail on, so a defect in it
 *  ships silently.  Deleting an entry is the fix; a stale entry fails below, so
 *  a corpus addition cannot leave its waiver behind. */
const MISSING: Record<string, readonly string[]> = {
  react: [],
};

describe("frontend build corpora cover every form field shape", () => {
  const covered = new Map<string, Set<string>>();
  for (const fw of FRAMEWORKS) {
    const src = formReachable(corpusFor(fw));
    covered.set(fw, new Set(SHAPES.filter((s) => s.re.test(src)).map((s) => s.id)));
  }

  it("reads a real corpus for every framework (guards the scan)", () => {
    for (const fw of FRAMEWORKS) {
      const src = corpusFor(fw);
      expect(src.length, `${fw}: empty corpus — the scan found nothing to read`).toBeGreaterThan(
        500,
      );
      expect(src, `${fw}: corpus carries no aggregate`).toMatch(/aggregate\s+\w+/);
    }
  });

  it.each(FRAMEWORKS)("%s", (fw) => {
    const have = covered.get(fw) as Set<string>;
    const gaps = SHAPES.filter((s) => !have.has(s.id)).map((s) => `${s.id} (${s.why})`);
    const waived = MISSING[fw] ?? [];
    const unwaived = gaps.filter((g) => !waived.includes(g.split(" ")[0] as string));
    expect(
      unwaived,
      `${fw}: MISSING SHAPES -> ${unwaived.join(" | ")}\n` +
        `${fw}'s build corpus carries no field of these shapes, so its build gate ` +
        `cannot fail on them — a defect in one ships silently (that is exactly how ` +
        `F-033's \`string[]\` reached a release with a dedicated angular gate in place). ` +
        `Add a field of each shape to a scaffolded aggregate in that gate's corpus.`,
    ).toEqual([]);
    // Ratchet: a waiver that no longer matches a real gap is stale.
    const stale = waived.filter((w) => have.has(w));
    expect(
      stale,
      `${fw}: MISSING lists ${stale.join(", ")}, but the corpus now covers it — ` +
        `delete the entry in the same PR that closed the gap.`,
    ).toEqual([]);
  });

  it("the shape list itself is reachable (non-vacuity)", () => {
    // A regex that matches nothing would make every framework trivially
    // "covered" once waived.  Every shape must be found in at least one corpus.
    const all = FRAMEWORKS.map((fw) => formReachable(corpusFor(fw))).join("\n");
    const unreachable = SHAPES.filter((s) => !s.re.test(all)).map((s) => s.id);
    expect(
      unreachable,
      `these shape patterns match nothing in ANY frontend corpus — either the ` +
        `regex is wrong or no gate has ever built the shape:\n${unreachable.join("\n")}`,
    ).toEqual([]);
  });
});
