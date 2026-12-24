// Census: a frontend's form code renders the shared form model, it does not
// re-classify the field's type.
//
// `src/generator/_frontend/form-spec.ts` decides, once, every scaffolded form
// field's kind (scalar / money / date / enum / reference / value object /
// collection), its absence (required / null / empty array), its enum values,
// its picker and its value-object children.  A frontend that re-reads the
// `TypeIR` to decide the same things drifts from the other frontends the next
// time the classifier changes — the defect class the shared model exists to
// close.
//
// Every source file under `src/generator/` that imports the form model is
// scanned for the shapes of a type classification: a `.kind` comparison or a
// `case` over a `TypeIR`-only kind, a primitive-name comparison, and an
// `optional === true` read.  Feliz and Flutter carry none and may carry none.
// Other files are ratcheted at their current count (`CEILINGS`): a new site
// fails, and a removed one fails until its ceiling is lowered.
//
// A field's starting value is decided once too: `FormFieldSpec.zero` (the value
// an untouched field submits — `""`, `0`, `"0"`, `false`, an enum's first
// value).  A form file that picks an enum's first member itself
// (`enumValues[0]`, `.values[0]`) re-derives it; the sites left are ratcheted in
// `ZERO_CEILINGS`.
//
// Which blank inputs hold the submit is decided once too: `formBlankBlocks` (a
// required file or reference), rendered per target as a request schema that
// refuses the blank (`typeBlankBlocks`), a submit guard or a picker validator.
// Every live renderer must call it, and none may decide it from a kind and an
// optionality of its own (`kind === "ref" && !optional`), or emit the uuid
// pattern a blank fails outside the decision.
//
// Which create fields a form computes when it opens is decided once too
// (D-FORM-PREFILL): `formFieldSpec` records a create-request field whose
// default the server would otherwise fill as `FormPrefill.client`, and only it
// calls the server-default classifier for a form.  Every create-form renderer
// reads that decision (`clientPrefilled`, or `clientPrefillDefault` where a
// target renders off the declared fields), and no frontend or LiveView form
// file calls `isServerSourcedDefault` itself.
//
// What this asserts is the ABSENCE of a classification in emitter source,
// which no compile or booted tier observes; the forms' booted behaviour runs
// in the behavioural UI legs over `test/behavioral/form-spec-ui.ddd`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { liveSourceFiles } from "../../_helpers/live-sources.js";

/** `TypeIR` kinds no form-model or widget kind shares (so `"enum"` is left out:
 *  it is a `FormFieldKind` and a widget kind too). */
const TYPE_ONLY_KINDS = "optional|array|primitive|id|valueobject|entity|genericInstance|union";
const PRIMITIVE_NAMES = "money|date|datetime|File|int|long|decimal|bool|string";

const CLASSIFICATION = new RegExp(
  [
    `\\.kind (?:===|!==) "(?:${TYPE_ONLY_KINDS})"`,
    `case "(?:${TYPE_ONLY_KINDS})":`,
    `\\.name (?:===|!==) "(?:${PRIMITIVE_NAMES})"`,
    `\\.optional === true`,
  ].join("|"),
  "g",
);

/** Files allowed some classification sites, each at exactly its count.  Every
 *  entry is tracked work: the JS frontends' remaining sites are #5601. */
const CEILINGS: Record<string, number> = {
  "src/generator/_frontend/form-helpers.ts": 23,
  // The request-schema emitters read the model only for `typeBlankBlocks`;
  // their sites are the wire type dispatch of a zod schema.
  "src/generator/_frontend/workflows-module.ts": 11,
  "src/generator/_frontend/zod-schemas.ts": 7,
  "src/generator/_walker/primitives/forms.ts": 3,
};

/** An enum's first member picked by hand — the start value `zero` carries. */
const ZERO_REDERIVATION = /enumValues(?:\?\.)?\[0\]|\.values(?:\?\.)?\[0\]/g;

/** Files allowed some hand-picked start values, each at exactly its count. */
const ZERO_CEILINGS: Record<string, number> = {
  "src/generator/_frontend/form-helpers.ts": 1,
};

/** A blank-block decided locally: a reference / file kind tested together with
 *  an optionality. */
const BLANK_BLOCK_REDERIVATION =
  /\.kind\s*===\s*"(?:ref|file)"\s*&&[^;\n]*(?:optional|required|absence)|(?:optional|required|absence)[^;\n]*&&\s*[\w.]+\.kind\s*===\s*"(?:ref|file)"/g;

/** Each target's renderer of the blank-block decision, and the call it makes. */
const BLANK_BLOCK_READERS: Record<string, RegExp> = {
  "src/generator/_frontend/zod-schemas.ts": /typeBlankBlocks\(/,
  "src/generator/_frontend/workflows-module.ts": /typeBlankBlocks\(/,
};

/** Each create-form renderer and the client-prefill decision it reads. */
const CLIENT_PREFILL_READERS: Record<string, RegExp> = {
  "src/generator/_walker/primitives/forms.ts": /clientPrefilled\(/,
};

/** The live form code that may not decide a server default itself. */
const PREFILL_SCOPE = ["src/generator/_frontend", "src/generator/_walker", "src/generator/react"];

/** The only files that call the classifier for a form: the client-prefill
 *  decision (`clientPrefillDefault`, which the model records), and the
 *  classifier's own module. */
const CLASSIFIER_HOMES = new Set([
  "src/generator/_frontend/client-prefill.ts",
  "src/generator/_frontend/server-default.ts",
]);

/** Every generator source that imports the form model (the model itself aside). */
function formFiles(): string[] {
  return liveSourceFiles("src/generator")
    .filter((p) => p !== "src/generator/_frontend/form-spec.ts")
    .filter((p) => /from "[./]*(?:_frontend\/)?form-spec\.js"/.test(readFileSync(p, "utf8")))
    .sort();
}

function sites(path: string): number {
  return readFileSync(path, "utf8").match(CLASSIFICATION)?.length ?? 0;
}

describe("form-spec re-derivation census", () => {
  it("every form file sits exactly at its ceiling", () => {
    const actual: Record<string, number> = {};
    for (const p of formFiles()) {
      const n = sites(p);
      if (n > 0 || p in CEILINGS) actual[p] = n;
    }
    expect(actual).toEqual(CEILINGS);
  });

  it("a field's starting value is its zero, never a hand-picked enum member", () => {
    const actual: Record<string, number> = {};
    for (const p of formFiles()) {
      const n = readFileSync(p, "utf8").match(ZERO_REDERIVATION)?.length ?? 0;
      if (n > 0 || p in ZERO_CEILINGS) actual[p] = n;
    }
    expect(actual).toEqual(ZERO_CEILINGS);
  });

  it("a blank input holds the submit only through formBlankBlocks", () => {
    const files = formFiles();
    const unread = Object.entries(BLANK_BLOCK_READERS)
      .filter(([p, call]) => !files.includes(p) || !call.test(readFileSync(p, "utf8")))
      .map(([p]) => p);
    expect(unread, "renderers that must call formBlankBlocks / typeBlankBlocks").toEqual([]);
    for (const p of files) {
      const src = readFileSync(p, "utf8");
      expect(src.match(BLANK_BLOCK_REDERIVATION) ?? [], p).toEqual([]);
      // The uuid pattern (which a blank fails) only behind the decision.
      const ungated = src
        .split("\n")
        .filter((l) => l.includes("${UUID_WIRE_REGEX_LITERAL}") && !l.includes("typeBlankBlocks("));
      expect(ungated, p).toEqual([]);
    }
  });

  it("a create field computed when the form opens is decided only by the form model", () => {
    const unread = Object.entries(CLIENT_PREFILL_READERS)
      .filter(([p, call]) => !call.test(readFileSync(p, "utf8")))
      .map(([p]) => p);
    expect(unread, "create-form renderers that must read the client-prefill decision").toEqual([]);
    const files = PREFILL_SCOPE.flatMap(liveSourceFiles);
    // The scan must reach every renderer, or it proves nothing.
    expect(files).toEqual(expect.arrayContaining(Object.keys(CLIENT_PREFILL_READERS)));
    const offenders = files.filter(
      (p) => !CLASSIFIER_HOMES.has(p) && /isServerSourcedDefault\(/.test(readFileSync(p, "utf8")),
    );
    expect(offenders, "form files that classify a server default themselves").toEqual([]);
  });
});
