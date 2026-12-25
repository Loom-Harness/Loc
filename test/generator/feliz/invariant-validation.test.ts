import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Feliz client-side invariant validation (M-T1.16 — ledger row
// `M-T1.16-invariant-validation-feliz-flutter`, the feliz half).
//
// The four static-bundle frontends fold an aggregate's wire-translatable
// `invariant`s into per-field rules — React/Vue/Svelte through the zod schema,
// Angular through `Validators.*`.  Feliz enforced "Required" and "is this text
// a number" and NOTHING else, so `invariant qty >= 1` let `0` through to a
// server 422 while every other frontend caught it in the browser.
//
// Admission goes through the SHARED `takeSingleFieldChain` gate (the one the
// zod emitter and `angularValidatorMap` use), so Feliz admits a constraint iff
// the others do — money / `now()` / cross-field rules stay server-only here
// too, which the negative cases below pin.
// ---------------------------------------------------------------------------

const SYS = (aggBody: string, pageBody: string, route = "/") =>
  bindUiApis(`
system InvApp {
  subdomain S {
    context C has handlers {
      aggregate Product has crud {
${aggBody}
      }
      aggregate Other { label: string }
    }
  }
  storage db { type: postgres }
  resource cState { for: C, kind: state, use: db }
  ui WebApp {
    page Home {
      route: "${route}"
      body: Stack { ${pageBody} }
    }
  }
  api SApi has routes(of: S)
  deployable api { platform: node contexts: [C] dataSources: [cState] port: 3000  serves: SApi }
  deployable web { platform: feliz design: corporate targets: api ui: WebApp port: 3005 }
}`);

async function appFs(source: string): Promise<string> {
  const files = await generateSystemFiles(source);
  return [...files.entries()].find(([p]) => p.endsWith("web/src/App.fs"))![1];
}

const CREATE = "CreateForm { of: Product }";

describe("feliz invariant validation — length and regex", () => {
  it("renders a regex invariant through Fable's Regex, with a verbatim pattern", async () => {
    const fs = await appFs(
      SYS('        code: string\n        invariant code.matches("^[A-Z]{3}-[0-9]{4}$")', CREATE),
    );
    // `@"…"` — the backslash-safe F# literal; the JS frontends pass the same
    // source to `z.string().regex(…)`, and Fable compiles `Regex.IsMatch` to
    // the same engine.
    expect(fs).toContain(
      'System.Text.RegularExpressions.Regex.IsMatch(form.code, @"^[A-Z]{3}-[0-9]{4}$")',
    );
    expect(fs).toContain('then Some ("field.pattern", "Not in the expected format", [])');
  });
});

describe("feliz invariant validation — the operation form", () => {
  it("folds the op's own `precondition`s, narrowed to the op's params", async () => {
    const fs = await appFs(
      SYS(
        "        name: string\n" +
          "        operation rename(newName: string) {\n" +
          "          precondition newName.length >= 3\n" +
          "          name := newName\n" +
          "        }",
        "OperationForm { of: Product, op: rename }",
        // An `OperationForm` targets the record at the page's route `:id`
        // (`loom.op-form-needs-route-id`), so it must be hosted on a detail
        // route — the same rule on every frontend.
        "/p/:id",
      ),
    );
    expect(fs).toContain(
      'if (codePointLength form.newName < 3) then Some ("field.min-length", "Must be at least 3 characters", [ ("min", box 3) ])',
    );
  });
});
