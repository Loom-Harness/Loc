// Gate for D-INHERITED-CAPABILITIES (docs/decisions).
// What a `policy` line on an abstract base reaches, where no booted fixture
// says it: the gate a subtype's reads and writes carry, an `exists` over the
// base, and what a projection, an event's frame and the attack sweep take.

import { describe, expect, it } from "vitest";
import { sweepFacts } from "../../src/conformance/sweep-facts.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { eventReadGates } from "../../src/ir/plan/row-ruled-events.js";
import { loweredFind } from "../../src/ir/types/lowered.js";
import { readGateLine, rowReadGateLines } from "../../src/ir/util/policy-lines.js";
import { listReadGate } from "../../src/ir/util/read-gates.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const src = (policy: string, more = "") => `
system Sys {
  roles { agent clerk }
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain S {
    context Fleet has handlers {
      event VanLoaded { van: Van id }
      abstract aggregate Vehicle { plate: string }
      abstract aggregate Lorry extends Vehicle { axles: int }
      aggregate Van extends Vehicle is changeAudited has crud {
        seats: int
        operation load() { emit VanLoaded { van: id } }
      }
      aggregate Tanker extends Lorry has crud { litres: int }
      aggregate Depot has crud { town: string }
      ${more}
      policy { ${policy} }
    }
  }
  storage primary { type: postgres }
  resource st { for: Fleet, kind: state, use: primary }
  api Api has routes(of: S)
  deployable api { platform: node contexts: [Fleet] serves: Api resources: [st] port: 8080 auth: required }
}
`;

async function enriched(source: string) {
  const { model, errors } = await parseString(source, { validate: false });
  expect(errors ?? []).toEqual([]);
  return enrichLoomModel(lowerModel(model));
}
const contextOf = (loom: Awaited<ReturnType<typeof enriched>>) =>
  loom.systems[0]!.subdomains[0]!.contexts[0]!;
const text = (gate: unknown) => JSON.stringify(gate, (k, v) => (k === "origin" ? undefined : v));

const AGENT = "read Vehicle requires currentUser.role == agent";

describe("a policy line on an abstract base", () => {
  it("gates the reads of every concrete below it, and of nothing else", async () => {
    const ctx = contextOf(await enriched(src(AGENT)));
    const written = text(ctx.policyReadGates[0]!.gate);
    const repo = (name: string) => ctx.repositories.find((r) => r.aggregateName === name);
    expect(text(listReadGate(repo("Van")))).toBe(written);
    expect(text(listReadGate(repo("Tanker")))).toBe(written);
    expect(text(loweredFind(repo("Van")?.historyFind)?.requires)).toContain(written);
    expect(listReadGate(repo("Depot"))).toBeUndefined();
  });

  it("adds a subtype's own line to the base's", async () => {
    const ctx = contextOf(
      await enriched(
        src(`${AGENT} or currentUser.role == clerk  read Van requires currentUser.role == clerk`),
      ),
    );
    const line = readGateLine(ctx, "Van")!;
    expect(line.gate).toMatchObject({ kind: "binary", op: "&&" });
    expect(line.source).toBe(
      'read Van requires (currentUser.role == "agent" or currentUser.role == "clerk") and (currentUser.role == "clerk")',
    );
    expect(readGateLine(ctx, "Tanker")!.gate).toMatchObject({ op: "||" });
  });

  it("is added once, however often the model is enriched", async () => {
    const once = await enriched(src(`${AGENT}  write Vehicle requires currentUser.role == agent`));
    expect(text(enrichLoomModel(once as never))).toBe(text(once));
  });

  it("asks an `exists` over the base for the gate of every row it can find", async () => {
    const ctx = contextOf(await enriched(src("read Tanker requires currentUser.role == agent")));
    const line = (name: string) => rowReadGateLines(ctx).find((g) => g.aggregate === name);
    expect(line("Vehicle")).toBeDefined();
    expect(line("Lorry")).toBeDefined();
    expect(line("Van")).toBeUndefined();
  });

  it("reaches a subtype's event frames and the attack sweep's facts", async () => {
    const loom = await enriched(src(`${AGENT}  write Vehicle requires currentUser.role == clerk`));
    const ctx = contextOf(loom);
    expect(eventReadGates(ctx).get("VanLoaded")).toHaveLength(1);
    const declared = loom.systems[0]!;
    const sys = deployableView(declared, declared.deployables[0]!);
    const van = sweepFacts(sys, sys.deployables[0]!, [ctx]).tables.find((t) => t.owner === "Van")!;
    expect(text(van.read)).toContain('"agent"');
    expect(text(van.writes!.insert)).toContain('"clerk"');
  });

  it("refuses a projection that reads a subtype past it", async () => {
    const codes = validateLoomModel(
      await enriched(
        src(AGENT, "projection Plates { plate: string  from Tanker as t  select plate = t.plate }"),
      ),
    ).map((d) => d.code);
    expect(codes).toContain("loom.projection-skips-read-gate");
  });
});
