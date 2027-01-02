// A generated client update form shows a `mask unless` field only to a caller who
// reads it, on the reference frontend; a frozen one leaves it out.
//
// The merge-patch `update` refuses a body that carries a masked key from a
// caller who cannot read it (the visibility taint's write gate), and keeps the
// stored value when the key is absent.  A form that asked for every field would
// send the masked one blank on every submit and be refused with a 403, so the
// React form shows the input where the record answers a value
// (`test/behavioral/form-access-ui.mjs` drives it), the frozen forms and the e2e
// page object take `operationFormParams`, which drops the masked keys, and every
// frontend's request type leaves the key optional.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

const source = (frontend: string) =>
  bindUiApis(`
system R {
  user { id: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt  oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") audience: env("OIDC_AUDIENCE") } }
  subdomain S {
    permissions { readClinical }
    context C has handlers {
      aggregate Patient has crud {
        fullName: string
        insuranceNo: string mask unless currentUser.permissions.contains(permissions.readClinical)
      }
    }
  }
  api A has routes(of: S)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  ${
    frontend === "react"
      ? "ui W has pages(of: [A]), home { framework: react }"
      : `ui W { framework: ${frontend} page Home { route: "/" body: Heading { "Patients" } } }`
  }
  deployable api { platform: node contexts: [C] resources: [st] serves: A port: 3000 auth: required }
  deployable web { platform: web${designClauseFor(frontend)} targets: api ui: W port: 3001 }
}`);

async function webFiles(frontend: string): Promise<string> {
  const files = await generateSystemFiles(source(frontend));
  return [...files]
    .filter(([p]) => p.startsWith("web/") && !/locales|\.arb$|\/i18n/.test(p))
    .map(([, c]) => c)
    .join("\n");
}

describe("masked fields of generated update forms", () => {
  // String tier: wiring; who sees the input is the browser leg's to prove.
  it("react: the masked field's input stands behind the record's answer", async () => {
    const web = await webFiles("react");
    expect(web).toMatch(
      /\{record\.insuranceNo != null \? \((?:(?!\) : null\}).)*op-update-input-insuranceNo/s,
    );
    // The unmasked field keeps its input.
    expect(web).toContain("op-update-input-fullName");
  });

  it.each(["react", "vue", "svelte", "angular"])("%s: the request key is optional", async (fe) => {
    expect(await webFiles(fe)).toMatch(/insuranceNo(?:\?: string;|: z\.string\(\)\.optional\(\))/);
  });

  // String tier: the refusal happens in the browser, before any request.
  it("judges a rule on the masked field only when the body carries it (React)", async () => {
    const model = source("react")
      .replace("insuranceNo: string", 'insuranceNo: string check known: insuranceNo != "?" ')
      .replace("fullName: string", 'fullName: string check named: fullName != "?"')
      .replace("scaffold(subdomains: [S], api: [A])", "pages(of: [A]), home")
      .replace(/design: \w+/, "design: shadcn");
    const files = await generateSystemFiles(model);
    const live = /UpdatePatientRequest = z\.object[\s\S]*?;\n/.exec(
      files.get("web/src/api/patient.ts")!,
    )![0];
    expect(live).toContain("data.insuranceNo === undefined || (");
    expect(live).not.toContain("data.fullName === undefined");
  });
});
