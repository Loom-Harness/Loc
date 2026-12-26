// `CreateForm { of: T, then: … }` replaces the default of opening the new
// record.  The scaffold writes it for the tenant registry, whose new record the
// caller may not read.  String tier: the redirect has no wire effect.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { buildLoomModel, generateSystemFiles } from "../../_helpers/index.js";
import { livePages } from "../../_helpers/live-pages.js";

const SRC = (design: string, framework = ""): string =>
  livePages(
    bindUiApis(`
system Shop {
  user { id: string  tenantId: string }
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
  ui Web has scaffold(subdomains: [Core], api: [CoreApi]) { ${framework} }
  storage primary { type: postgres }
  resource st { for: Accounts, kind: state, use: primary }
  deployable api { platform: node contexts: [Accounts] dataSources: [st] serves: CoreApi auth: required tenant: user.tenantId port: 3000 }
  deployable web { platform: web design: ${design} targets: api ui: Web port: 3001 auth: ui }
}
language Domain { term Organization { plural: Organizations } term Plan { plural: Plans } }
`),
  );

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

  it("writes only the explanation on a frozen target, which has no `then:`", async () => {
    const files = await generateSystemFiles(SRC("mantine"));
    const registry = page(files, "web/src/pages/organizations/new.tsx");
    expect(registry).toContain("This creates a separate organization.");
    expect(registry).toContain("navigate(`/organizations/${created.id}`)");
  });

  it("refuses a hand-written `then:` on a frozen target", async () => {
    const src = SRC("mantine").replace(
      "scaffold(subdomains: [Core], api: [CoreApi]) {",
      'scaffold(subdomains: [Core], api: [CoreApi]) { page Add { route: "/add" body: CreateForm { of: Plan, then: navigate("/") } }',
    );
    const refused = validateLoomModel(await buildLoomModel(src))
      .filter((d) => d.code === "loom.target-frozen-unsupported")
      .map((d) => d.message);
    expect(refused.join("\n")).toContain("`CreateForm`'s `then:`");
  });
});
