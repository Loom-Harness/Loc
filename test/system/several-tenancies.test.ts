// A system with several tenancies is generated one tenancy at a time: each
// deployable's project equals, byte for byte, the project of a model that
// declares only its tenancy (`src/ir/util/tenancy-view.ts`).

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { backendProbeSets } from "../../src/conformance/model.js";
import { DEMO_OTHER_TENANT_ID, DEMO_TENANT_ID } from "../../src/ir/util/demo-tenant.js";
import { generateSystemFiles, generateSystemFilesFromProject } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { type Tenancy, twoTenancies } from "../_helpers/two-tenancies.js";
import { asRoot } from "../_helpers/versioned.js";

type Options = NonNullable<Parameters<typeof twoTenancies>[1]>;

/** The generated tree.  An unrecorded migration is numbered across every chain
 *  of the model, so its number (never its content) moves with the rest of the
 *  model; it reads as `<n>` here. */
async function generated(
  names: readonly Tenancy[],
  options: Options,
): Promise<Map<string, string>> {
  const files = await generateSystemFiles(twoTenancies(names, options));
  const unnumbered = (s: string): string => s.replace(/\b20260\d{3}000000(?=_)/g, "<n>");
  return new Map(
    [...files].map(([path, text]) => [
      unnumbered(path),
      path.includes("/migrations/") ? unnumbered(text) : text,
    ]),
  );
}

/** The files under `dirs`, by path. */
const under = (files: ReadonlyMap<string, string>, dirs: readonly string[]) =>
  Object.fromEntries(
    [...files]
      .filter(([path]) => dirs.some((d) => path.startsWith(d)))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );

const OWN: Readonly<Record<Tenancy, string>> = { Clinic: "clinics", Lab: "labs" };

describe("a deployable of a two-tenancy system equals its one-tenancy project", () => {
  it.each([
    "Clinic",
    "Lab",
  ] as const)("%s: the backend, its React app, its contract and its briefs", async (tenancy) => {
    const own = OWN[tenancy];
    const dirs = [`${own}/`, `${own}_web/`, `contracts/${own}.`, `docs/briefs/${own}/`];
    const both = under(await generated(["Clinic", "Lab"], { web: true }), dirs);
    const one = under(await generated([tenancy], { web: true }), dirs);
    expect(Object.keys(both).filter((p) => p.startsWith(`${own}_web/`)).length).toBeGreaterThan(20);
    expect(Object.keys(both).length).toBeGreaterThan(80);
    expect(both).toEqual(one);
  });

  it.each([
    "Clinic",
    "Lab",
  ] as const)("%s: the backend, the shared event on a log", async (tenancy) => {
    const dirs = [`${OWN[tenancy]}/`];
    const both = under(await generated(["Clinic", "Lab"], { durable: true }), dirs);
    expect(both).toEqual(under(await generated([tenancy], { durable: true }), dirs));
  });
});

describe("a deployable of shared contexts only", () => {
  it("takes no tenant in its contract", async () => {
    const files = await generated(["Clinic", "Lab"], { durable: true });
    const contract = JSON.parse(files.get("contracts/reference.openapi.json")!);
    expect(contract.components.parameters).toBeUndefined();
    expect(contract["x-shared-contexts"]).toBeUndefined();
  });
});

describe("the generated e2e suite", () => {
  it("replays a block only on backends of its target's tenancy", async () => {
    // The block calls no api, so nothing else narrows the replay.
    const src = twoTenancies(["Clinic", "Lab"]).replace(
      "\n}\nlanguage",
      '\n  test e2e "x" against labs { settle }\n}\nlanguage',
    );
    const files = await generateSystemFiles(src);
    const names = [...files.get("e2e/Health.e2e.test.ts")!.matchAll(/it\("(x against \w+)"/g)];
    expect(names.map((m) => m[1])).toEqual(["x against labs"]);
  });
});

describe("the conformance gate", () => {
  it.each([
    "Clinic",
    "Lab",
  ] as const)("%s: judges its deployable as in a one-tenancy system", async (tenancy) => {
    const probes = async (names: readonly Tenancy[]) =>
      backendProbeSets((await buildLoomModel(twoTenancies(names))).systems[0]!).find(
        (p) => p.deployable === OWN[tenancy],
      )!;
    const both = await probes(["Clinic", "Lab"]);
    expect(both.set.probes.length).toBeGreaterThan(5);
    expect(both.set).toEqual((await probes([tenancy])).set);
  });
});

describe("the bundled dev sign-in", () => {
  // Compose-only wiring: no booted tier reads the realm back.
  it("puts each demo user in its tenant in every tenancy", async () => {
    const src = twoTenancies(["Clinic", "Lab"]).replace(
      "roles { owner }",
      'roles { owner }\n  auth { enforcement: opt  oidc { issuer: env("OIDC_ISSUER")  clientId: env("OIDC_CLIENT_ID") } }',
    );
    const files = await generateSystemFiles(src);
    const { users } = JSON.parse(files.get("keycloak/realm.json")!) as {
      users: { username: string; attributes: Record<string, string[]> }[];
    };
    const tenants = (name: string) => {
      const a = users.find((u) => u.username === name)!.attributes;
      return [a.clinicId, a.labId];
    };
    expect(tenants("demo")).toEqual([[DEMO_TENANT_ID], [DEMO_TENANT_ID]]);
    expect(tenants("demo-other")).toEqual([[DEMO_OTHER_TENANT_ID], [DEMO_OTHER_TENANT_ID]]);
  });
});

describe("the tenancies declared in files of their own", () => {
  it("generate what one file does", async () => {
    // An event does not resolve from another file, or from another context of a
    // root-level subdomain, whatever the number of tenancies (#3537): the folds
    // of the shared event, the channel that brings it and the founding listener
    // stay out.
    const one = twoTenancies(["Clinic", "Lab"])
      .replace(/projection \w+Countries keyed by country \{[\s\S]*?\n {6}\}/g, "")
      .replace("    channels: [geoBus]\n", "")
      .replace("    channels: [geoBus]\n", "")
      .replace(", founderRole: owner", "");
    const cut = (from: string, to: string): string => one.slice(one.indexOf(from), one.indexOf(to));
    const clinics = cut("  subdomain Clinics {", "  subdomain Labs {");
    const labs = cut("  subdomain Labs {", "  // No tenancy:");
    const reference = cut("  subdomain Reference {", "  storage pg");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-two-tenancies-"));
    try {
      fs.writeFileSync(path.join(dir, "clinics.ddd"), clinics);
      fs.writeFileSync(path.join(dir, "labs.ddd"), labs);
      fs.writeFileSync(path.join(dir, "reference.ddd"), reference);
      const main = path.join(dir, "main.ddd");
      const rest = one.replace(clinics, "").replace(labs, "").replace(reference, "");
      fs.writeFileSync(
        main,
        asRoot(`import "./reference.ddd"\nimport "./clinics.ddd"\nimport "./labs.ddd"\n${rest}`),
      );
      const files = await generateSystemFilesFromProject(main);
      const single = await generateSystemFiles(one);
      for (const own of ["clinics/", "labs/", "contracts/"])
        expect(under(files, [own])).toEqual(under(single, [own]));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
