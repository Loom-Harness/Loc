// A generated client update form leaves a `mask unless` field out (#4845).
//
// The merge-patch `update` refuses a body that carries a masked key from a
// caller who cannot read it (the visibility taint's write gate), and keeps the
// stored value when the key is absent.  A form that asked for every field sent
// the masked one blank on every submit — once a silent overwrite, now a 403 —
// so every frontend's form (and the request schema, and the e2e page object)
// takes `operationFormParams`, which drops the masked keys.

import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { designClauseFor } from "../../fixtures/corpus/backends.js";

/** The static-bundle frameworks render on `platform: web`, named by the ui's
 *  `framework:`; feliz and flutter are their own platforms. */
const isWeb = (frontend: string) => frontend !== "feliz" && frontend !== "flutter";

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
  ui W has scaffold(subdomains: [S], api: [A]) { ${isWeb(frontend) ? `framework: ${frontend}` : ""} }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required }
  deployable web { platform: ${isWeb(frontend) ? "web" : frontend}${designClauseFor(frontend)} targets: api ui: W port: 3001 }
}`);

async function webFiles(frontend: string): Promise<string> {
  const files = await generateSystemFiles(source(frontend));
  return [...files]
    .filter(([p]) => p.startsWith("web/") && !/locales|\.arb$|\/i18n/.test(p))
    .map(([, c]) => c)
    .join("\n");
}

describe("generated update forms omit masked fields (#4845)", () => {
  it.each([
    "react",
    "vue",
    "svelte",
    "angular",
  ])("%s: no update input for the masked field, and the request key is optional", async (fe) => {
    const web = await webFiles(fe);
    expect(web).not.toContain("op-update-input-insuranceNo");
    // The unmasked field keeps its input.
    expect(web).toContain("op-update-input-fullName");
    expect(web).toMatch(/insuranceNo(?:\?: string;|: z\.string\(\)\.optional\(\))/);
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
