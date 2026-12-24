// A design pack's field template shows a field's error through the form's
// catalog lookup (`errorExpr` → `fieldErrorText(errors.<path>)`), which
// localizes it by its `messageCode` — never as react-hook-form's raw
// `fieldState.error.message`, which is zod's untranslated English and differs
// from the server's sentence for the same wire code.
//
// An absence claim over the pack sources: with i18n off the catalog lookup
// falls back to the same English, so a booted English app cannot tell the two
// apart, and the claim is that no template bypasses the lookup.  Every pack
// family under `designs/` is scanned, so a new pack is covered the day it is
// added.  Non-vacuity: the scan reads Controller-rendered field templates.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const RAW_MESSAGE = /fieldState\.error\??\.message/;

function templates(): string[] {
  const out: string[] = [];
  for (const family of readdirSync("designs")) {
    for (const version of readdirSync(join("designs", family))) {
      const dir = join("designs", family, version);
      for (const f of readdirSync(dir)) if (f.endsWith(".hbs")) out.push(join(dir, f));
    }
  }
  return out;
}

describe("pack field templates show a field error through the catalog lookup", () => {
  it("no template renders react-hook-form's raw error message", () => {
    const all = templates();
    const controllerFields = all.filter((p) => readFileSync(p, "utf8").includes("fieldState"));
    expect(controllerFields.length, "Controller-rendered field templates scanned").toBeGreaterThan(
      5,
    );
    const raw = all.filter((p) => RAW_MESSAGE.test(readFileSync(p, "utf8")));
    expect(raw, "templates rendering fieldState.error.message").toEqual([]);
  });
});
