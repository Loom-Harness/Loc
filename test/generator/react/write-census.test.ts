// D-WRITE-DRAFT: every write of a generated page goes out through a draft: one hook
// (`src/lib/write.ts`) holds the query library's mutation, and nothing else in
// the app may.  Absence, which no booted tier can observe: a write that goes
// around the draft works until its answer is lost.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WRITE_PATH } from "../../../src/generator/react/write-runtime.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

const ROOT = join(__dirname, "../../..");
/** Between them: create, operation, workflow and delete forms, `Action` on a
 *  record and on a row, awaited operations, routes, creates and store actions. */
const MODELS = [
  "test/behavioral/write-draft-ui.ddd",
  "test/behavioral/action-ui.ddd",
  "test/behavioral/react-compile-ui/main.ddd",
  "test/behavioral/route-read-ui.ddd",
  "examples/acme.ddd",
];

/** How each kind of caller reads in a generated page. */
const CALLERS: Readonly<Record<string, RegExp>> = {
  "a create form": /\bawait create\.send\(/,
  "a workflow form": /\bawait run\.send\(/,
  "an operation dialog": /\bawait draft\.send\(/,
  "a delete button": /window\.confirm\(.*\bdelete\w+\.click\(/,
  "an Action button": /onClick=\{\(\) => \w+\.click\(\{ id: \w+\.data/,
  "an Action button of a row": /^function \w+RowAction\([\s\S]*?\.click\(\{ id \}/m,
  "an awaited write": /\.press\(.*\)\.send\(/,
};

describe("a generated page's writes", () => {
  it("reaches every kind of caller", async () => {
    const pages: string[] = [];
    for (const model of MODELS) {
      const files = await generateSystemFiles(readFileSync(join(ROOT, model), "utf8"));
      for (const [p, text] of files) if (/\/src\/(?:pages|components)\//.test(p)) pages.push(text);
    }
    const missing = Object.entries(CALLERS)
      .filter(([, shape]) => !pages.some((text) => shape.test(text)))
      .map(([caller]) => caller);
    expect(missing, "no model of this census has one: add a model that does").toEqual([]);
  });

  it.each(MODELS)("%s: only the write hook holds a mutation", async (model) => {
    const files = await generateSystemFiles(readFileSync(join(ROOT, model), "utf8"));
    const app = [...files].filter(([p]) => /\/src\/.*\.tsx?$/.test(p) && files.has(webOf(p)));
    expect(app.length).toBeGreaterThan(0);
    const around = app
      .filter(([p]) => !p.endsWith(`/${WRITE_PATH}`))
      .filter(([, text]) => /\buseMutation\b|\bmutateAsync\b|\.mutate\(/.test(text))
      .map(([p]) => p);
    expect(around).toEqual([]);
    // An api module sends with the draft's headers, or the server cannot tell a repeat.
    const bare = app
      .filter(([p]) => /\/src\/api\/(?!client)/.test(p))
      .flatMap(([p, text]) =>
        [...text.matchAll(/\bapi\.(?:post|delete|send)\([^\n]*\)/g)]
          .map((m) => m[0])
          .filter((call) => !/, headers\)/.test(call))
          .map((call) => `${p}: ${call}`),
      );
    expect(bare).toEqual([]);
  });
});

/** The write hook of the app that holds `path`. */
function webOf(path: string): string {
  return `${path.slice(0, path.indexOf("/src/"))}/${WRITE_PATH}`;
}
