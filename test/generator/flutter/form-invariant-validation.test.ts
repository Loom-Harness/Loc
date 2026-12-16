// Flutter client-side invariant validation (M-T1.16, ledger row
// `M-T1.16-invariant-validation-feliz-flutter`).
//
// Before this, every `TextFormField` on a generated Loom form validated
// emptiness and number-parseability and NOTHING else: a `priority >= 1`
// violation reached the user only as a 422 from the server, while react / vue /
// svelte folded the same rule into the zod schema and Angular into
// `Validators.*`.  Silent — no `loom.*` code marked the divergence.
//
// The rules are derived through the SAME `takeSingleFieldChain` gate the zod
// and Angular paths use, and denied with the SAME `singleFieldMessage`
// sentence, so the assertions below pin cross-frontend wording rather than a
// Flutter-local invention.
//
// Compiled + RUNTIME proof (not reproducible in vitest, recorded in the packet
// hand-off): `flutter analyze` clean on this exact shape, and four
// hand-written `flutter test` widget cases driving the real `Form` — a
// too-short title denied, an out-of-range `Priority` + sub-bound `Weight` +
// bad `Email` all denied at once, a fully valid form denied by nothing, and
// six emoji accepted against a `length == 6` rule (the code-point case
// `s.length` would have failed).

import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

const SRC = `
system Inv {
  api A with scaffoldApi(of: D)
  subdomain D { context C with scaffoldHandlers {
    aggregate Ticket with crudish {
      title: string
      code: string
      priority: int
      weight: decimal
      email: string
      plain: string
      invariant title.length >= 3 && title.length <= 40
      invariant priority >= 1
      invariant priority <= 5
      invariant code.length == 6
      invariant weight > 0.5
      invariant emailAddress: email.matches("^[^@]+@[^@]+$")
      operation reprioritize(newPriority: int) {
        precondition newPriority >= 1
        priority := newPriority
      }
    }
    repository Tickets for Ticket {}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ui App {
    framework: flutter
    api Shop: A
    page Home { route: "/"  body: Stack { Heading { "H", level: 1 }, CreateForm { of: Ticket } } }
    page Admin { route: "/tickets/:id"  body: Stack { Heading { "A", level: 1 }, OperationForm { of: Ticket, op: reprioritize } } }
  }
  deployable api1 { platform: node contexts: [C] dataSources: [st] serves: A port: 8081 }
  deployable app { platform: flutter targets: api1 ui: App { Shop: api1 } port: 3006 }
}`;

async function formsDart(): Promise<string> {
  const files = await generateSystemFiles(SRC);
  const entry = [...files.entries()].find(([k]) => k.endsWith("app/lib/forms.dart"));
  expect(entry, "no app/lib/forms.dart emitted").toBeDefined();
  return entry![1];
}

describe("flutter forms — invariant-derived client validation (M-T1.16)", () => {
  it("numeric bounds parse first, then compare — both bounds on one field", async () => {
    const src = await formsDart();
    expect(src).toContain(
      // The form text rule refuses first; a blank required number is the 0 it
      // submits, so the rules judge 0.
      "final r = FormText.refusal('int', s); if (r != null) { return t(r.code, r.message, r.params); } final n = s.isEmpty ? 0 : num.parse(s);",
    );
    expect(src).toContain(
      "if (n < 1) { return t('field.min', 'Priority must be at least 1', <String, Object>{'min': 1}); }",
    );
    expect(src).toContain(
      "if (n > 5) { return t('field.max', 'Priority must be at most 5', <String, Object>{'max': 5}); }",
    );
  });

  it("every emitted validator closure is brace-balanced", async () => {
    const src = await formsDart();
    for (const line of src.split("\n")) {
      if (!line.includes("validator: (v) {")) continue;
      const opens = (line.match(/\{/g) ?? []).length;
      const closes = (line.match(/\}/g) ?? []).length;
      expect(opens, `unbalanced validator closure: ${line.trim()}`).toBe(closes);
    }
  });
});
