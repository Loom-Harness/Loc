// Census: a frontend's form turns typed text into a number or an amount ONLY
// through the form text rule (`src/ir/plan/form-text.ts`).
//
// The rule is decided once and rendered per language; the forms of a generated
// app read it through `src/lib/form-text.ts`.  A pack template or a form emitter
// that coerces the text itself (`Number(v) || 0`, `parseInt`,
// `new Decimal(text || "0")`, a `type="number"` input that hands `abc` over as
// blank) re-decides what a typed value means and is the defect class this census
// closes: `abc` saved as `0` instead of refused in its field.
//
// The census runs over GENERATED output, not emitter source, for every design
// pack that is not frozen (`PACK_FAMILY_FACTS`): a frozen pack's pages hold no
// form.  Per pack it asserts:
//
//   1. the rule's module is emitted;
//   2. the forms render, and no form input line (a `-input-` test id) coerces
//      text itself.
//
// What this asserts is the ABSENCE of a coercion in emitted source, which no
// compile or booted tier observes; the rule's VALUES are executed by
// `form-text-conformance.test.ts`, and the booted forms are driven by the
// behavioural UI leg over `test/behavioral/form-spec-ui.ddd` (`judgeTypedText`).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PACK_FAMILY_FACTS } from "../../../src/platform/target-facts.js";
import { packFormatForBuiltin } from "../../../src/util/builtin-formats.js";
import { forReferencePair } from "../../_helpers/api-reads.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { applyFrontend } from "../../behavioral/frontend-fixture.mjs";

const FIXTURE = readFileSync("test/behavioral/form-spec-ui.ddd", "utf8");

/** The packs whose pages hold forms. */
const PACKS = Object.entries(PACK_FAMILY_FACTS)
  .filter(([, facts]) => !facts.frozen)
  .map(([family]) => family);

/** Text coerced to a number, outside the rule. */
const JS_COERCION =
  /\bNumber\(|parseInt\(|parseFloat\(|valueAsNumber|new Decimal\(|\|\| 0\b|\?\? 0\b|=== "" \? 0|type="number"|p-inputnumber|<NumberInput/;

describe("form text census", () => {
  it("covers a pack, and each renders React", () => {
    expect(PACKS).toContain("shadcn");
    for (const pack of PACKS) expect(packFormatForBuiltin(pack), pack).toBe("tsx");
  });

  it.each(PACKS)("%s renders typed text only through the rule", async (pack) => {
    const files = await generateSystemFiles(
      forReferencePair(applyFrontend(FIXTURE, "react", pack)),
    );
    const web = [...files].filter(([p]) => p.startsWith("web_app/"));
    expect(
      web.some(([p]) => p.endsWith("src/lib/form-text.ts")),
      `${pack}: the form text rule's module is not emitted`,
    ).toBe(true);
    const inputs = web
      .filter(([p]) => !p.endsWith("lib/form-text.ts"))
      .flatMap(([p, content]) =>
        content
          .split("\n")
          .filter((line) => line.includes("-input-"))
          .map((line) => `${p}: ${line.trim()}`),
      );
    expect(inputs.length, `${pack}: no form input rendered`).toBeGreaterThan(0);
    expect(
      inputs.filter((line) => JS_COERCION.test(line)),
      `${pack}: form text coerced outside the rule`,
    ).toEqual([]);
  }, 120_000);
});
