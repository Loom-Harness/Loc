// The `frame:` that `pages(of: …)` writes around their pages
// (`src/macros/stdlib/scaffold/_frame.ts`).
//
// What this proves: which regions, links and controls the macro writes for a
// model, that the result is source (it prints, re-parses, and renders the same
// app), and where nothing is written: an author's own frame.  What
// the frame does in a browser is `test/behavioral/scaffold-frame-ui.ddd`.

import { describe, expect, it } from "vitest";
import { unfoldMacro } from "../../src/api/refactor.js";
import type { Ui } from "../../src/language/generated/ast.js";
import { printStructural } from "../../src/language/print/index.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles, parseString } from "../_helpers/index.js";

interface Opts {
  header?: string;
  body?: string;
  design?: string;
  auth?: boolean;
  tenancy?: string;
  tenant?: string;
  /** A second context with its own aggregate and workflow. */
  billing?: boolean;
}

const HEADER = "has pages(of: [SalesApi]), home";

const system = (o: Opts = {}): string =>
  bindUiApis(`
system PetShop {
  user { id: string  tenantId: ${o.tenancy ? "Org id" : "string"}  email: string?  emailVerified: bool?  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  roles { admin grants [membersManage] }
  subdomain Sales {
    permissions { membersManage, found }  sensitivity { pii }
    ${o.tenancy ?? ""}
    context Ordering has handlers {
      ${o.tenancy ? "aggregate Org has crud { name: string }\n      aggregate Member is tenantOwned { }" : ""}
      policy { ${o.tenancy ? "write Org requires currentUser.permissions.contains(permissions.found)" : ""} }
      aggregate Order has crud { code: string }
      workflow placeOrder { create(code: string) { send CreateOrder { code: code } } }
    }
    ${
      o.billing
        ? `context Billing has handlers {
      aggregate Invoice has crud { code: string }
      workflow billOrder { create(code: string) { send CreateInvoice { code: code } } }
    }`
        : ""
    }
  }
  api SalesApi has routes(of: Sales)
  storage primary { type: postgres }
  resource orderState { for: Ordering, kind: state, use: primary }
  ${o.billing ? "resource billingState { for: Billing, kind: state, use: primary }" : ""}
  deployable svc {
    platform: node  contexts: [Ordering${o.billing ? ", Billing" : ""}]  dataSources: [orderState${o.billing ? ", billingState" : ""}]  serves: [SalesApi]  port: 3000
    ${o.auth ? "auth: required" : ""} ${o.tenant ?? ""}
  }
  ui Web ${o.header ?? HEADER} { ${o.body ?? ""} }
  deployable fe { platform: web, design: ${o.design ?? "shadcn"}, targets: svc, ui: Web, port: 3001 ${o.auth ? ", auth: ui" : ""} }
}
language Domain {
  term Order { plural: Orders }
  ${o.billing ? "term Invoice { plural: Invoices }" : ""}
  ${
    o.tenancy
      ? `term Org { plural: Orgs } term Member { plural: Members } term MemberErasure { plural: MemberErasures }
  term MemberEraseEverywhere { plural: MemberEraseEverywheres } term MemberFounding { plural: MemberFoundings }`
      : ""
  }
}
`);

const MEMBERSHIP =
  "tenancy using Org { membership using Member(manage: membersManage, founderRole: admin) }";

/** The ui as the macros left it, printed. */
async function printedUi(src: string): Promise<string> {
  const { model, errors } = await parseString(src);
  expect(errors).toEqual([]);
  const sys = model.members.find((m) => m.$type === "System") as { members: { $type: string }[] };
  return printStructural(sys.members.find((m) => m.$type === "Ui") as Ui);
}

/** The printed `frame:` clause, one space for any run of whitespace. */
async function frameOf(o: Opts = {}): Promise<string> {
  const text = (await printedUi(system(o))).replace(/\s+/g, " ");
  const at = text.indexOf("frame:");
  return at < 0 ? "" : text.slice(at);
}

const webOf = (files: Map<string, string>): [string, string][] =>
  [...files].filter(([path]) => path.startsWith("fe/")).sort(([a], [b]) => (a < b ? -1 : 1));

describe("the scaffolded frame", () => {
  it("lists the aggregates, the workflows and the ui's own pages, under the shell's test ids", async () => {
    const frame = await frameOf({
      body: `page About { route: "/about" title: "About us" body: Text { "x" } }
        area Help { page Faq { route: "/faq" body: Text { "x" } } }
        area Orders { page New { route: "/orders/new" body: Text { "x" } } }
        page Ask(topic: string) { route: "/ask/:topic" body: Text { "x" } }`,
    });
    const nav = frame.slice(frame.indexOf("nav:"), frame.indexOf('testid: "nav-sidebar"') + 25);
    const testids = [...nav.matchAll(/testid: "(nav-[^"]+)"/g)].map((m) => m[1]);
    expect(testids.sort()).toEqual(
      [
        "nav-sidebar",
        "nav-orders",
        "nav-workflows",
        "nav-workflow-place_order",
        "nav-about",
        "nav-help_faq",
      ].sort(),
    );
    expect(nav).toContain("Orders.List()");
    expect(nav).toContain("label: plural(Order)");
    expect(nav).toContain("Help.Faq()");
    // The landing page is the brand's link, not a menu entry.
    expect(nav).not.toContain("Home()");
    expect(frame.slice(0, frame.indexOf("nav:"))).toMatch(/Anchor.*"Pet Shop".*Home\(\)/);
  });

  it("heads each context's section with its name, workflows beside its aggregates", async () => {
    const frame = await frameOf({
      body: `page About { route: "/about" title: "About us" body: Text { "x" } }`,
    });
    const sections = [...frame.matchAll(/NavSection \{ "([^"]+)"/g)].map((m) => m[1]);
    expect(sections).toEqual(["Ordering", "Pages"]);
    const ordering = frame.slice(frame.indexOf('"Ordering"'), frame.indexOf('"Pages"'));
    for (const id of ["nav-orders", "nav-workflows", "nav-workflow-place_order"])
      expect(ordering).toContain(id);
    expect(ordering).toContain('"All workflows"');
  });

  it("keeps the workflow index apart when workflows span contexts", async () => {
    const frame = await frameOf({ billing: true });
    const sections = [...frame.matchAll(/NavSection \{ "([^"]+)"/g)].map((m) => m[1]);
    expect(sections).toEqual(["Ordering", "Billing", "Workflows"]);
  });

  it("offers sign-out only where the ui signs in", async () => {
    expect(await frameOf()).not.toContain("SessionMenu");
    expect(await frameOf({ auth: true })).toContain("SessionMenu");
    expect(await printedUi(system({ auth: true }))).toContain("signOut()");
  });

  it("offers sign-in to a visitor when a page of the ui is public", async () => {
    const open = await printedUi(
      system({
        auth: true,
        body: `page Welcome { route: "/welcome" requires true body: Text { "hi" } }`,
      }),
    );
    expect(open).toMatch(/currentUser == null \?/);
    expect(open).toContain("signIn()");
    expect(open).toContain("signOut()");
    expect(await printedUi(system({ auth: true }))).not.toContain("signIn()");
  });

  it("offers the tenant switch only when the tenancy binds a membership the header can switch", async () => {
    const member = { auth: true, tenancy: MEMBERSHIP, tenant: "tenant: user.tenantId" };
    const frame = await frameOf(member);
    expect(frame).toContain("mine: SalesApi.myMemberships");
    expect(frame).toContain("others: SalesApi.searchOrgs");
    expect(await frameOf({ auth: true })).not.toContain("OrgSwitch");
  });

  it("offers no tenant switch where the address names the tenant", async () => {
    const byPath = { auth: true, tenancy: MEMBERSHIP, tenant: `tenant: path "org"` };
    expect(await frameOf(byPath)).toContain("SessionMenu");
    expect(await frameOf(byPath)).not.toContain("OrgSwitch");
  });

  it("is written by pages(of:) too", async () => {
    const frame = await frameOf({ header: "has pages(of: [SalesApi])" });
    expect(frame).toContain("Orders.List()");
  });

  it("prints as source that renders the same app", async () => {
    const o = {
      auth: true,
      tenancy: MEMBERSHIP,
      tenant: "tenant: user.tenantId",
      body: `page About { route: "/about" title: "About us" body: Text { "x" } }`,
    };
    const src = system(o);
    const printed = (await printedUi(src)).replace(` ${HEADER}`, "");
    const at = src.indexOf("  ui Web");
    const unfolded = `${src.slice(0, at)}${printed}\n${src.slice(src.indexOf("  deployable fe"))}`;
    expect(unfolded).not.toContain("has pages(");
    const before = webOf(await generateSystemFiles(src));
    const after = new Map(webOf(await generateSystemFiles(unfolded)));
    expect(before.length).toBeGreaterThan(0);
    for (const [path, text] of before) expect(after.get(path), path).toBe(text);
  });

  it("ejects the same regions with unfold as the expansion writes", async () => {
    const r = await unfoldMacro(
      system({ auth: true, tenancy: MEMBERSHIP, tenant: "tenant: user.tenantId" }),
      "pages",
      "Web",
    );
    if (!("edits" in r)) throw new Error(JSON.stringify(r));
    const text = r.edits.map((e) => e.newText).join("\n");
    expect(text).toContain(
      "OrgSwitch { mine: SalesApi.myMemberships, others: SalesApi.searchOrgs }",
    );
    expect(text).toContain("component SessionMenu()");
    // The menu lists the pages, `home`'s among them.
    expect(text).toContain("Orders.List()");
    expect(text).toContain("WorkflowsIndex()");
  });

  it("leaves an author's frame alone", async () => {
    const frame = await frameOf({
      auth: true,
      body: 'frame: Frame { banner: { start: Text { "Mine" } } }',
    });
    expect(frame).toContain('"Mine"');
    expect(frame).not.toContain("OrgSwitch");
    expect(frame).not.toContain("NavLink");
    expect(frame.match(/frame:/g)).toHaveLength(1);
  });

  it("leaves an author's SessionMenu in place, and places it", async () => {
    const text = await printedUi(
      system({ auth: true, body: 'component SessionMenu() { body: Text { "Mine" } }' }),
    );
    expect(text.match(/component SessionMenu/g)).toHaveLength(1);
    expect(text).toContain('"Mine"');
  });

  it("leaves out a page no typed link can name", async () => {
    // `Desk()` is the component, so no link opens the page.
    const page = `page Desk { route: "/desk" title: "Desk" body: Text { "x" } }`;
    expect(await frameOf({ body: page })).toContain("Desk()");
    const body = `component Desk() { body: Text { "x" } } ${page}`;
    expect(await frameOf({ body })).not.toContain("Desk()");
  });

  it("links a page that shares an element's name", async () => {
    const body = `page Card { route: "/card" title: "Card" body: Text { "x" } }`;
    expect(await frameOf({ body })).toContain("Card()");
  });

  it("writes one frame that links what every macro of the header wrote", async () => {
    const frame = await frameOf({ header: "has home, pages(of: [SalesApi])" });
    expect(frame.match(/frame:/g)).toHaveLength(1);
    expect(frame).toContain("nav-orders");
    expect(frame).toContain("nav-workflow-place_order");
  });
});
