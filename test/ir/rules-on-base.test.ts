// Gate for D-INHERITED-CAPABILITIES (docs/decisions).
// What a rule of an abstract base makes of its subtypes where no booted
// fixture says it: the refusal of a field that drops its base's protection, and
// the facts enrichment hands every backend.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { projectionReadMasks } from "../../src/ir/enrich/projection-read-masks.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { isChangeAudited } from "../../src/ir/plan/index.js";
import { loweredAggregate, loweredProjectionQuery } from "../../src/ir/types/lowered.js";
import { isDenyFilter } from "../../src/ir/util/tenant-stance.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseErrorsOf, parseString } from "../_helpers/parse.js";

const AGENT = "currentUser.role == agent";

const src = (parts: {
  base?: string;
  is?: string;
  van?: string;
  policy?: string;
  more?: string;
  uses?: string;
}) => `
system Sys {
  roles { agent clerk }
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    sensitivity { pii }
    context Fleet has handlers${parts.uses ?? ""} {
      abstract aggregate Vehicle${parts.is ?? ""} { ${parts.base ?? "plate: string"} }
      abstract aggregate Lorry extends Vehicle { axles: int }
      aggregate Van extends Lorry has crud { ${parts.van ?? ""} seats: int }
      aggregate Boat extends Vehicle has crud { draft: int }
      ${parts.more ?? ""}
      ${parts.policy ? `policy { ${parts.policy} }` : ""}
    }
  }
  storage primary { type: postgres }
  resource st { for: Fleet, kind: state, use: primary }
  api Api has routes(of: S)
  deployable api { platform: node contexts: [Fleet] serves: Api resources: [st] port: 8080 auth: required }
}
`;

async function enriched(source: string) {
  expect(parseErrorsOf(source)).toEqual([]);
  const { model } = await parseString(source, { validate: false });
  return enrichLoomModel(lowerModel(model));
}
const contextOf = async (source: string) =>
  (await enriched(source)).systems[0]!.subdomains[0]!.contexts[0]!;
const refusals = async (source: string) =>
  validateLoomModel(await enriched(source)).filter(
    (d) => d.code === "loom.inherited-field-unprotected",
  );

describe("a subtype's field that stands in the place of its base's", () => {
  it.each([
    ["mask unless", `plate: string mask unless ${AGENT}`, "plate: string"],
    [
      "another mask",
      `plate: string mask unless ${AGENT}`,
      "plate: string mask unless currentUser.role == clerk",
    ],
    ["secret", "secret plate: string", "plate: string"],
    ["secret as internal", "secret plate: string", 'internal plate: string = "x"'],
    ["internal", 'internal plate: string = "x"', "plate: string"],
    [
      "sensitive",
      `plate: string sensitive(pii) mask unless ${AGENT}`,
      `plate: string mask unless ${AGENT}`,
    ],
  ])("is refused when it drops the base's protection: %s", async (_name, base, van) => {
    const found = await refusals(src({ base, van }));
    expect(found.map((d) => d.source)).toEqual(["Fleet/Van.plate"]);
    expect(found[0]!.message).toContain("'Vehicle'");
  });

  it.each([
    ["says the same", `plate: string mask unless ${AGENT}`, `plate: string mask unless ${AGENT}`],
    [
      "asks for more",
      `plate: string mask unless ${AGENT}`,
      `plate: string mask unless ${AGENT} and currentUser.id != "x"`,
    ],
    [
      "is internal where the base is protected",
      'protected plate: string = "x"',
      'internal plate: string = "x"',
    ],
    ["is secret", `plate: string mask unless ${AGENT}`, "secret plate: string"],
    ["protects what the base does not", "plate: string", `plate: string mask unless ${AGENT}`],
  ])("is accepted when it %s", async (_name, base, van) => {
    expect(await refusals(src({ base, van }))).toEqual([]);
  });
});

describe("a rule on an abstract base", () => {
  const scoped = (ctx: Awaited<ReturnType<typeof contextOf>>, name: string) =>
    loweredAggregate(ctx.aggregates.find((a) => a.name === name)!);

  it("denies the reads and writes of every subtype", async () => {
    const read = await contextOf(src({ policy: "deny on Vehicle" }));
    for (const name of ["Van", "Boat"])
      expect(scoped(read, name).contextFilters.filter(isDenyFilter)).toHaveLength(1);
    const write = await contextOf(src({ policy: "deny write on Lorry" }));
    expect(isDenyFilter(scoped(write, "Van").writeScopeFilter!)).toBe(true);
    expect(scoped(write, "Boat").writeScopeFilter).toBeUndefined();
  });

  it("audits every subtype under its own name", async () => {
    const ctx = await contextOf(src({ is: " is changeAudited" }));
    for (const name of ["Van", "Boat"]) {
      const agg = ctx.aggregates.find((a) => a.name === name)!;
      expect(isChangeAudited(agg)).toBe(true);
      expect(JSON.stringify(loweredAggregate(agg).observers)).not.toMatch(
        /"(value|aggregate)":"(Vehicle|Lorry)"/,
      );
      expect(ctx.repositories.find((r) => r.aggregateName === name)!.historyFind).toBeDefined();
    }
  });

  it("gates the dashboard projection of every subtype", async () => {
    const ctx = await contextOf(
      src({
        uses: ", dashboard",
        policy: `read Vehicle requires ${AGENT}  read Van requires currentUser.id != "x"`,
      }),
    );
    const gate = (name: string) =>
      JSON.stringify(
        loweredProjectionQuery(ctx.projections.find((p) => p.name === name)!.query!).requires,
      );
    expect(gate("BoatTotals")).toContain('"agent"');
    expect(gate("VanTotals")).toContain('"agent"');
    expect(gate("VanTotals")).toContain('"x"');
  });
});

describe("a projection over an abstract base", () => {
  it.each([
    ["a getter", "derived tag: string = this.plate", "derived tag: string = this.vin", "v.tag"],
    [
      "a function",
      "function tag(): string = this.plate",
      "function tag(): string = this.vin",
      "v.tag()",
    ],
    ["a field", "tag: string", `tag: string mask unless ${AGENT}`, "v.tag"],
  ])("keeps the mask of %s a subtype declares again", async (_name, base, own, read) => {
    const ctx = await contextOf(
      src({
        base: `plate: string  ${base}`,
        van: `vin: string mask unless ${AGENT}  ${own}`,
        more: `projection Tags requires true { tag: string  from Vehicle as v  select tag = ${read} }`,
      }),
    );
    const masks = projectionReadMasks(ctx.projections[0]!, ctx, [ctx]);
    expect(masks.rowMasks.map((m) => m.field)).toEqual(["tag"]);
  });
});

describe("a tenant's role in a line on a base no tenant owns", () => {
  const parties = (firm: string) => `
system Sys {
  roles { clerk }
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    tenancy using Org
    context Dir has handlers { aggregate Org { name: string  create(name: string) requires false { name := name } } }
    context Crm has handlers {
      abstract aggregate Party { name: string }
      aggregate Person extends Party is tenantOwned has crud { nick: string }
      aggregate Firm extends Party${firm} has crud { vat: string }
      policy { read Party requires currentUser.role == clerk }
    }
  }
  storage pg { type: postgres }
  resource ds { for: Dir, kind: state, use: pg }
  resource cs { for: Crm, kind: state, use: pg }
  api Api has routes(of: S)
  deployable d { platform: node contexts: [Dir, Crm] serves: Api resources: [ds, cs] port: 8080 auth: required tenant: user.tenantId }
}
`;
  it.each([
    ["is accepted where a tenant owns every subtype", " is tenantOwned", []],
    ["is refused where one is shared", "", ["Crm/Party"]],
  ])("%s", async (_name, firm, sources) => {
    const found = validateLoomModel(await enriched(parties(firm))).filter(
      (d) => d.code === "loom.tenancy-tenantless-gate",
    );
    expect(found.map((d) => d.source)).toEqual(sources);
  });
});

describe("an abstract aggregate as the tenancy registry", () => {
  const registry = (using: string) => `
system Sys {
  user { id: string  tenantId: ${using} id }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    tenancy using ${using}
    context Dir has handlers {
      abstract aggregate Party { name: string }
      aggregate Firm extends Party has crud { vat: string }
      policy { write Party requires currentUser.id == "root" }
    }
    context Work has handlers, multitenancy { aggregate Note has crud { text: string } }
  }
  storage pg { type: postgres }
  resource ds { for: Dir, kind: state, use: pg }
  resource ws { for: Work, kind: state, use: pg }
  api Api has routes(of: S)
  deployable d { platform: node contexts: [Dir, Work] serves: Api resources: [ds, ws] port: 8080 auth: required tenant: user.tenantId }
}
`;
  it.each([
    [
      "is refused: no subtype's reads are the caller's own",
      "Party",
      ["loom.tenancy-registry-abstract"],
    ],
    ["is not meant by a registry that extends one", "Firm", []],
  ])("%s", async (_name, using, codes) => {
    const errors = validateLoomModel(await enriched(registry(using))).filter(
      (d) => d.severity === "error",
    );
    expect(errors.map((d) => d.code)).toEqual(codes);
  });
});
