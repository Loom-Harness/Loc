// `CreateForm { CoreApi.createT, then: … }` replaces the default of opening the new
// record.  The scaffold writes it for the tenant registry, whose new record the
// caller may not read.  String tier: the redirect has no wire effect.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { buildLoomModel, generateSystemFiles } from "../../_helpers/index.js";

const SRC = (design: string, framework = ""): string =>
  bindUiApis(`
system Shop {
  user { id: string  tenantId: Organization id }
  auth { enforcement: opt  oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") } }
  subdomain Core {
    tenancy using Organization
    context Accounts has handlers {
      aggregate Organization has crud { name: string }
      policy { write Organization requires currentUser.id != "" }
      aggregate Plan has crud { code: string }
    }
  }
  api CoreApi has routes(of: Core)
  ui Web has pages(of: [CoreApi]), home { ${framework} }
  storage primary { type: postgres }
  resource st { for: Accounts, kind: state, use: primary }
  deployable api { platform: node contexts: [Accounts] resources: [st] serves: CoreApi auth: required tenant: user.tenantId port: 3000 }
  deployable web { platform: web design: ${design} targets: api ui: Web port: 3001 auth: ui }
}
language Domain { term Organization { plural: Organizations } term Plan { plural: Plans } }
`);

const page = (files: Map<string, string>, path: string): string => {
  const hit = files.get(path);
  expect(hit, path).toBeDefined();
  return hit!;
};

describe("scaffolded tenant-registry create page", () => {
  it("says it founds a separate organization and returns to the list", async () => {
    const files = await generateSystemFiles(SRC("shadcn"));
    const registry = page(files, "web/src/pages/organizations/new.tsx");
    expect(registry).toContain("This creates a separate organization.");
    expect(registry).toContain('navigate("/organizations");');
    expect(registry).not.toContain("out.id");
    // Any other aggregate still opens what it created.
    const plan = page(files, "web/src/pages/plans/new.tsx");
    expect(plan).not.toContain("separate");
    expect(plan).toContain("navigate(`/plans/${created.id}`)");
  });

  it.each([
    ["CreateForm", "CoreApi.createPlan"],
    ["OperationForm", "of: Plan, op: update"],
  ])("refuses a hand-written `then:` of a %s on a frozen target", async (form, operand) => {
    const src = SRC("mantine").replace(
      "ui Web has pages(of: [CoreApi]), home {",
      `ui Web { page Add(id: Plan id) { route: "/add/:id" body: Stack { CreateForm { CoreApi.createPlan }, ${form} { ${operand}, then: navigate("/") } } }`,
    );
    const refused = validateLoomModel(await buildLoomModel(src))
      .filter((d) => d.code === "loom.target-frozen-unsupported")
      .map((d) => d.message);
    expect(refused.join("\n")).toContain(`Web/Add uses \`${form}\`'s \`then:\``);
  });
});

describe("a create form with an action for `then:`", () => {
  it("empties the form and runs the action", async () => {
    const files = await generateSystemFiles(`
system L {
  subdomain S { context C has handlers { aggregate Tag has crud { name: string } } }
  api Api has routes(of: S)
  ui Web { page Tags { route: "/"
    state { adding: bool = false }
    action hide() { adding := false }
    body: Modal { CreateForm { Api.createTag, then: hide }, title: "New tag", open: adding } } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] resources: [st] serves: Api port: 4000 }
  deployable w { platform: web targets: d ui: Web { Api: d } design: shadcn port: 4001 }
}
language Domain { term Tag { plural: Tags } }
`);
    expect(page(files, "w/src/pages/tags.tsx")).toContain("form.reset(); hide();");
  });
});
