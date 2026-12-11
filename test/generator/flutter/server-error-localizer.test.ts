// The Flutter app localizes by catalog code (#4473).  Dart cannot be run under
// vitest, so these pin the emitted wiring (the generated app is analyzed by
// `flutter analyze` in the heavy gates): `ServerErrors.fromResponse` keeps each
// entry's `code` / `params` in a `ServerIssue`, the form renders
// `issue.text` — `t(code, message, params)` — when it BUILDS, and a validator
// message is a `t('<code>', '<english>')` call evaluated whenever the
// validator runs.

import { describe, expect, it } from "vitest";
import { fileOf, generateFor } from "../_frontend/error-codes-fixture.js";

const formsDart = async (scaffold = true) =>
  fileOf(await generateFor("flutter", scaffold), "lib/forms.dart");

describe("Flutter — server errors and client rules localize by catalog code", () => {
  it("translates validator messages by their code each time the validator runs", async () => {
    const dart = await formsDart();
    // A blank required text or number is a value the form submits: no
    // validator returns `Required` for it.
    expect(dart).not.toContain("return t('field.missing', 'Required');");
    // A number's refusal is the form text rule's, localized by its code.
    expect(dart).toContain("if (r != null) { return t(r.code, r.message, r.params); }");
    expect(dart).toMatch(/return t\('Sales\.Order\.rule\.qtyPositive', '[^']*'\);/);
    expect(dart).toMatch(/return t\('Sales\.Order\.rule\.skuShape', '[^']*'\);/);
  });
});
