// Several tenancies in one system: the view each tenancy gets, and what may not
// cross from one to another (`src/ir/validate/checks/several-tenancies-checks.ts`).

import { describe, expect, it } from "vitest";
import { orglessEventNames } from "../../src/ir/plan/event-org.js";
import { membershipRole } from "../../src/ir/plan/membership-role.js";
import { usesSettle } from "../../src/ir/plan/test-delivery.js";
import type { EnrichedDeclaredSystemIR } from "../../src/ir/types/loom-ir.js";
import {
  contextView,
  deployableView,
  onlyTenancyView,
  tenancyViews,
} from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { isApi, isSystem } from "../../src/language/generated/ast.js";
import { declaredTenancies } from "../../src/language/tenancy-scope.js";
import { tenancyFacts } from "../../src/macros/tenancy-facts.js";
import { systemForSchema } from "../../src/system/deployable-view.js";
import { buildLoomModel, buildLoomModelUnchecked } from "../_helpers/ir.js";
import { parseValid } from "../_helpers/parse.js";
import { twoTenancies } from "../_helpers/two-tenancies.js";

const BOTH = twoTenancies(["Clinic", "Lab"]);

const system = async (src: string): Promise<EnrichedDeclaredSystemIR> =>
  (await buildLoomModel(src)).systems[0]!;

const deployable = (sys: EnrichedDeclaredSystemIR, name: string) =>
  sys.deployables.find((d) => d.name === name)!;

/** `src` with one piece replaced, which must be there. */
function edit(src: string, from: string | RegExp, to: string): string {
  const out = src.replace(from, to);
  if (out === src) throw new Error(`nothing to replace: ${from}`);
  return out;
}

const errors = async (src: string) =>
  validateLoomModel(await buildLoomModel(src)).filter((d) => d.severity === "error");

/** The one error `src` raises, as `code: message`. */
async function refusal(src: string): Promise<string> {
  const found = await errors(src);
  const codes = [...new Set(found.map((d) => d.code))];
  expect(codes, found.map((d) => `${d.code}: ${d.message}`).join("\n")).toHaveLength(1);
  return `${found[0]!.code}: ${found[0]!.message}`;
}

describe("the view a tenancy gets", () => {
  it("holds that tenancy's contexts and the shared ones, and none of another's", async () => {
    const sys = await system(BOTH);
    const contexts = (v: { subdomains: { contexts: { name: string }[] }[] }) =>
      v.subdomains.flatMap((s) => s.contexts.map((c) => c.name)).sort();
    const clinic = deployableView(sys, deployable(sys, "clinics"));
    expect(clinic.tenancy?.registryName).toBe("Clinic");
    expect(clinic.tenancy?.claimField).toBe("clinicId");
    expect(clinic.user?.registry).toBe("Clinic");
    expect(contexts(clinic)).toEqual(["ClinicDirectory", "ClinicPeople", "Geo", "Visits"]);
    expect(clinic.apis.map((a) => a.name)).toEqual(["ClinicApi", "GeoApi"]);
    expect(clinic.deployables.map((d) => d.name)).toEqual(["clinics", "reference"]);

    const lab = deployableView(sys, deployable(sys, "labs"));
    expect(lab.tenancy?.claimField).toBe("labId");
    expect(lab.user?.registry).toBe("Lab");
    expect(contexts(lab)).toEqual(["Geo", "LabDirectory", "Samples"]);
    // A membership of one tenancy is none of the other's.
    expect(membershipRole(clinic)?.aggregate.name).toBe("Doctor");
    expect(membershipRole(lab)).toBeUndefined();
  });

  it("two memberships of one name are each their own tenancy's", async () => {
    const named = BOTH.replaceAll("Doctor", "Member");
    const src = [
      [
        "tenancy using Lab\n",
        "tenancy using Lab {\n membership using Member(manage: labsFound) }\n",
      ],
      ["permissions { labsFound }", "permissions { labsFound }\n    sensitivity { pii }"],
      [
        "context Samples has",
        "context LabPeople has handlers, multitenancy(Lab) { aggregate Member { } }\n    context Samples has",
      ],
      ["contexts: [LabDirectory, Samples]", "contexts: [LabDirectory, LabPeople, Samples]"],
      ["resources: [labDirectoryState,", "resources: [labPeopleState, labDirectoryState,"],
      [
        "resource labDirectoryState",
        "resource labPeopleState { for: LabPeople, kind: state, use: pg }\n  resource labDirectoryState",
      ],
    ].reduce((s, [from, to]) => edit(s, from!, to!), named);
    expect((await errors(src)).map((d) => `${d.code}: ${d.message}`)).toEqual([]);
    const sys = await system(src);
    for (const [d, context] of [
      ["clinics", "ClinicPeople"],
      ["labs", "LabPeople"],
    ])
      expect(membershipRole(deployableView(sys, deployable(sys, d!)))?.context.name).toBe(context);
  });

  it("a deployable of shared contexts serves no tenancy", async () => {
    const sys = await system(BOTH);
    const view = deployableView(sys, deployable(sys, "reference"));
    expect(view.tenancy).toBeUndefined();
    expect(view.subdomains.flatMap((s) => s.contexts.map((c) => c.name))).toEqual(["Geo"]);
    expect(view.user?.registry).toBeUndefined();
  });

  it("a shared event carries no tenant in either view", async () => {
    const sys = await system(BOTH);
    for (const d of ["clinics", "labs"]) {
      const view = deployableView(sys, deployable(sys, d));
      const events = view.subdomains.flatMap((s) => s.contexts).flatMap((c) => c.events);
      expect(orglessEventNames(view, events)).toContain("CountryRenamed");
    }
  });

  it("the declared system carries no single tenancy, and a reader that cannot choose throws", async () => {
    const sys = await system(BOTH);
    expect(sys.tenancies.map((t) => t.registryName)).toEqual(["Clinic", "Lab"]);
    expect(() => onlyTenancyView(sys, "this test")).toThrow(/this test reads one tenancy/);
    expect(() => contextView(sys, "Visits")).not.toThrow();
  });

  it.each([
    ["one tenancy", twoTenancies(["Lab"])],
    ["two tenancies", BOTH],
  ])("reading `tenancy` off the declared system throws, with %s", async (_, src) => {
    // What a plain-JavaScript caller does; the type refuses it.
    const sys = await system(src);
    for (const declared of [sys, systemForSchema(sys)]) {
      expect(() => Reflect.get(declared, "tenancy")).toThrow(
        /is the declared one and has no single tenancy/,
      );
      expect(Object.keys(declared)).not.toContain("tenancy");
    }
  });

  it("with one tenancy the view is the whole system", async () => {
    const sys = await system(twoTenancies(["Lab"]));
    const [view, ...rest] = tenancyViews(sys);
    expect(rest).toEqual([]);
    expect(view!.tenancy?.registryName).toBe("Lab");
    expect(view!.subdomains).toBe(sys.subdomains);
  });
});

describe("what may not cross", () => {
  it("the two-tenancy model is valid: both tenancies listen to a shared event", async () => {
    expect(await errors(BOTH)).toEqual([]);
    expect(await errors(twoTenancies(["Clinic", "Lab"], { durable: true }))).toEqual([]);
  });

  it("a reference into another tenancy", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "code: string\n        country",
        "code: string\n        of: Visits.Visit id unchecked\n        country",
      ),
    );
    expect(said).toContain(
      "loom.tenancy-crossing: context 'Samples' (tenancy 'Lab') refers to 'Visit'",
    );
    expect(said).toContain("of context 'Visits' (tenancy 'Clinic')");
    expect(said).toContain("move 'Visit' to a subdomain without a tenancy");
    expect(said).toContain("an event or an api call");
  });

  it("a fold over another tenancy's event", async () => {
    const found = await errors(
      edit(
        edit(BOTH, "event VisitFinished { visit", "published event VisitFinished { visit"),
        "projection SampleCountries key: country {",
        `projection FinishedVisits key: visit {
        visit: Visits.Visit id
        times: int
        on(e: Visits.VisitFinished) { times := times + 1 }
      }
      projection SampleCountries key: country {`,
      ),
    );
    expect(found.map((d) => d.code)).toEqual(["loom.tenancy-crossing", "loom.tenancy-crossing"]);
    expect(found.map((d) => d.message).join()).toContain("refers to 'VisitFinished' of context");
  });

  it("shared data in a tenancy's own subdomain is that tenancy's", async () => {
    const src = edit(
      edit(
        BOTH,
        "aggregate Clinic has crud { name: string }",
        "aggregate Clinic has crud { name: string }\n      aggregate Country2 has crud { code: string }",
      ),
      "code: string\n        country",
      "code: string\n        second: ClinicDirectory.Country2 id unchecked\n        country",
    );
    expect(await refusal(src)).toContain(
      "'Country2' of context 'ClinicDirectory' (tenancy 'Clinic')",
    );
  });

  it("a shared context that refers into a tenancy", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "aggregate Country has crud {\n        code: string",
        "aggregate Country has crud {\n        code: string\n        lab: LabDirectory.Lab id? unchecked",
      ),
    );
    expect(said).toContain("loom.tenancy-crossing: context 'Geo' belongs to no tenancy");
    expect(said).toContain("'Lab' of context 'LabDirectory' (tenancy 'Lab')");
  });

  it("a shared context that reads the operating tenant", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "operation rename(to: string) {",
        "operation rename(to: string) {\n          precondition currentTenant != to",
      ),
    );
    expect(said).toContain("loom.tenancy-shared-tenant-context: context 'Geo'");
    expect(said).toContain("'Clinic', 'Lab'");
  });

  it("tenant data in a context of no tenancy", async () => {
    const said = await refusal(
      edit(BOTH, "aggregate Country has crud", "aggregate Country is tenantOwned has crud"),
    );
    expect(said).toContain("loom.tenancy-owned-unjoined: aggregate 'Country'");
    expect(said).toContain("has multitenancy(Clinic)");
  });

  it("`has multitenancy` that names no tenancy", async () => {
    const said = await refusal(edit(BOTH, "multitenancy(Lab)", "multitenancy"));
    expect(said).toContain("loom.tenancy-join-missing: context 'Samples'");
    expect(said).toContain("'Clinic', 'Lab'");
    expect(said).toContain("has multitenancy(Lab)");
  });

  it("a membership declared outside its tenancy", async () => {
    const src = edit(
      edit(
        BOTH,
        "membership using Doctor(manage: membersManage, founderRole: owner)",
        "membership using Sample(manage: membersManage)",
      ),
      "aggregate Doctor { }",
      "aggregate Doctor { name: string }",
    );
    expect((await errors(src)).map((d) => d.code)).toContain("loom.tenancy-binding-elsewhere");
  });

  it("one deployable over two tenancies", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "contexts: [LabDirectory, Samples]\n    resources: [labDirectoryState, samplesState]",
        "contexts: [LabDirectory, Samples, Visits]\n    resources: [labDirectoryState, samplesState, visitsState]",
      )
        .replace(
          "contexts: [ClinicDirectory, ClinicPeople, Visits]",
          "contexts: [ClinicDirectory, ClinicPeople]",
        )
        .replace(
          "resources: [clinicDirectoryState, clinicPeopleState, visitsState]",
          "resources: [clinicDirectoryState, clinicPeopleState]",
        ),
    );
    expect(said).toContain("loom.tenancy-deployable-several: deployable 'labs'");
    expect(said).toContain("('Clinic', 'Lab')");
  });

  it("one api over two tenancies", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "api LabApi has routes(of: Labs)",
        'api LabApi has routes(of: Labs) { route GET "/visits" send Visits.ListVisits }',
      ),
    );
    expect(said).toContain("loom.tenancy-deployable-several: api 'LabApi'");
  });

  it("an api call into another tenancy", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "api GeoApi has",
        "resource clinicCalls { for: Samples, kind: api, use: ClinicApi }\n  api GeoApi has",
      ),
    );
    expect(said).toContain("loom.tenancy-crossing: resource 'clinicCalls'");
    expect(said).toContain("tenancy 'Lab'");
    expect(said).toContain("tenancy 'Clinic'");
  });

  it("one ui, and one gateway, over two tenancies", async () => {
    const web = twoTenancies(["Clinic", "Lab"], { web: true });
    expect(await errors(web)).toEqual([]);
    const more = `
  deployable front { platform: gateway  gathers: [clinicsWeb at "/", labsWeb at "/labs"]  port: 5002 }
  ui Mixed { framework: react  page Home { route: "/" body: Stack { Text { ClinicApi.listDoctors().isLoading }, Text { LabApi.listSamples().isLoading } } } }`;
    const model = await buildLoomModelUnchecked(
      edit(web, "\n}\nlanguage", `${more}\n}\nlanguage`),
      "version 1 refuses the gateway; its tenancy rule stays",
    );
    const said = validateLoomModel(model)
      .filter((d) => d.severity === "error")
      .map((d) => d.message);
    expect(said).toEqual([
      expect.stringContaining(
        "gateway 'front' gathers apps of several tenancies ('Clinic', 'Lab')",
      ),
      expect.stringContaining("ui 'Mixed' reads data of several tenancies ('Clinic', 'Lab')"),
    ]);
  });

  it("`tenant:` on a deployable of shared contexts only", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "port: 4002\n    auth: required",
        "port: 4002\n    auth: required\n    tenant: user.labId",
      ),
    );
    expect(said).toContain("loom.tenancy-source-no-tenancy: deployable 'reference'");
  });

  it("one claim read as ids of two registries is refused", async () => {
    const loom = await buildLoomModel(edit(BOTH, "tenant: user.labId", "tenant: user.clinicId"));
    const said = validateLoomModel(loom).filter((d) => d.code === "loom.tenancy-claim-shared");
    expect(said.map((d) => d.severity)).toEqual(["error"]);
    expect(said[0]!.message).toContain("'clinics' (tenancy 'Clinic') and 'labs' (tenancy 'Lab')");
  });

  it("a test's `in { tenant }` names a seed row of its own target's registry", async () => {
    // Each registry seeds one row; `north` is a clinic and `delta` a lab.
    const seeded = edit(
      edit(
        BOTH,
        "aggregate Clinic has crud { name: string }",
        'aggregate Clinic has crud { name: string }\n      seed default raw { Clinic north { id: "00000000-0000-4000-8000-00000000c001", name: "North" } }',
      ),
      "aggregate Lab has crud { name: string }",
      'aggregate Lab has crud { name: string }\n      seed default raw { Lab delta { id: "00000000-0000-4000-8000-00000000ab01", name: "Delta" } }',
    );
    const against = (target: string, org: string): string =>
      edit(
        seeded,
        "\n}\nlanguage",
        `\n  test e2e "x" against ${target} { in { tenant: ${org} } }\n}\nlanguage`,
      );
    expect(await errors(against("clinics", "north"))).toEqual([]);
    expect(await errors(against("labs", "delta"))).toEqual([]);
    expect(await refusal(against("labs", "north"))).toContain(
      "loom.tenancy-test-tenant-unknown: test 'x': `in { tenant: north }` names no tenant",
    );
    expect(await refusal(against("labs", "north"))).toContain("registry 'Lab' is labelled `north`");
    expect(await refusal(against("clinics", "delta"))).toContain(
      "loom.tenancy-test-tenant-unknown",
    );
    expect(await refusal(against("reference", "north"))).toContain(
      "loom.tenancy-test-tenant-no-tenancy",
    );
  });

  it("every view knows the tests of the whole system", async () => {
    const sys = await system(
      edit(BOTH, "\n}\nlanguage", '\n  test e2e "x" against labs { settle }\n}\nlanguage'),
    );
    const views = ["clinics", "labs", "reference"].map((n) =>
      deployableView(sys, deployable(sys, n)),
    );
    // The suite settles every backend, so every backend serves the hook.
    expect(views.map(usesSettle)).toEqual([true, true, true]);
  });

  it("a macro on an api can't ask for the one tenancy", async () => {
    const { members } = await parseValid(BOTH);
    const api = members.flatMap((m) => (isSystem(m) ? m.members : [])).find(isApi)!;
    const facts = tenancyFacts(api, declaredTenancies(members));
    expect(() => facts.tenancyRegistry).toThrow(/asked for one tenancy of 2/);
    expect(facts.registries!.map((r) => r.name)).toEqual(["Clinic", "Lab"]);
    expect(facts.memberships!.map((m) => m.name)).toEqual(["Doctor"]);
  });

  it("a frozen target takes one tenancy", async () => {
    const said = await refusal(
      edit(
        BOTH,
        "deployable labs {\n    platform: node",
        "deployable labs {\n    platform: python",
      ),
    );
    expect(said).toContain("loom.target-frozen-unsupported");
    expect(said).toContain("several tenancies in one system");
  });
});
