// An event is matched by its context and name: two contexts may declare one
// name, and a fact about one of the events says nothing about the other.

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { channelPlan } from "../../src/ir/plan/channel-plan.js";
import { orglessEventNames } from "../../src/ir/plan/event-org.js";
import type { SystemIR } from "../../src/ir/types/loom-ir.js";
import { eventHomes } from "../../src/ir/util/event-key.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

async function model(source: string) {
  const { model: ast, errors } = await parseString(source);
  expect(errors).toEqual([]);
  const loom = toLoomModel(ast);
  const diags = validateLoomModel(loom);
  return {
    sys: loom.systems[0] as SystemIR,
    of: (code: string) => diags.filter((d) => d.code === code).map((d) => d.source),
    messages: (code: string) => diags.filter((d) => d.code === code).map((d) => d.message),
    refused: diags.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.source}`),
  };
}

const HEAD = `roles { hr }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  storage bus { type: rabbitmq }`;

const ALPHA = `context Alpha has handlers {
      published event Shipped { ref: Alph id }
      aggregate Alph { n: int  operation ship() { emit Shipped { ref: id } } }
      channel AlphaOut { carries: Shipped  delivery: queue  retention: work }
    }`;
const BETA = `context Beta has handlers {
      published event Shipped { ref: Bet id }
      published event Packed { ref: Bet id }
      aggregate Bet { n: int  operation ship() { emit Shipped { ref: id } emit Packed { ref: id } } }
      channel BetaOut { carries: [Shipped, Packed]  delivery: queue  retention: work }
    }`;
const FOLD = `projection Codes key: ref {
        ref: Alpha.Alph id
        n: int
        on(e: Alpha.Shipped) by e.ref { n := 1 }
      }`;
const PACKED = `projection Packs key: ref {
        ref: Beta.Bet id
        n: int
        on(e: Beta.Packed) by e.ref { n := 1 }
      }`;

const system = (p: {
  gamma: string;
  channels: string;
  platform?: string;
  first?: string;
  second?: string;
}) => `system S { ${HEAD}
  subdomain Core { ${p.first ?? ALPHA} ${p.second ?? BETA}
    context Gamma has handlers { ${p.gamma} } }
  channelSource alphaBus { for: AlphaOut, use: bus }
  channelSource betaBus { for: BetaOut, use: bus }
  deployable a { platform: node contexts: [Alpha] channels: [alphaBus] serves: none port: 4000 auth: required }
  deployable b { platform: node contexts: [Beta] channels: [betaBus] serves: none port: 4001 auth: required }
  deployable g { platform: ${p.platform ?? "node"} contexts: [Gamma] channels: [${p.channels}] serves: none port: 4002 auth: required }
}`;

describe("an event off a broker", () => {
  it("a channel that carries a namesake does not feed the listener", async () => {
    const m = await model(system({ gamma: FOLD, channels: "betaBus" }));
    expect(m.refused).toContain("loom.deployable-channel-unrelated S/g");
    expect(m.refused).toContain("loom.channel-consumer-unwired S/g");
    expect(m.messages("loom.channel-consumer-unwired")[0]).toContain("'AlphaOut' (Alpha.Shipped)");
  });

  it.each([
    ["the named one's context first", ALPHA, BETA],
    ["the namesake's context first", BETA, ALPHA],
  ])("a consumer reads its own event and passes over the namesake: %s", async (_, first, second) => {
    const m = await model(
      system({ gamma: `${FOLD} ${PACKED}`, channels: "betaBus, alphaBus", first, second }),
    );
    expect(m.refused.filter((r) => /channel|foreign|frozen|relay/.test(r))).toEqual([]);
    const { sys } = m;
    const g = sys.deployables.find((d) => d.name === "g")!;
    const hosted = sys.subdomains.flatMap((s) => s.contexts).filter((c) => c.name === "Gamma");
    const plan = channelPlan(hosted, { deployable: g, sys });
    expect(plan.bindings.map((b) => [b.contextName, b.events, b.namesakes])).toEqual([
      ["Beta", ["Packed"], ["Shipped"]],
      ["Alpha", ["Shipped"], undefined],
    ]);
    expect(eventHomes(sys, g).get("Shipped")).toBe("Alpha");
  });

  it("a frozen consumer, which cannot tell the two apart, is refused", async () => {
    const m = await model(
      system({ gamma: `${FOLD} ${PACKED}`, channels: "betaBus, alphaBus", platform: "java" }),
    );
    expect(m.of("loom.target-frozen-unsupported")).toEqual(["S/g", "S/g"]);
  });

  it("one channel name in two contexts binds neither", async () => {
    const m = await model(
      system({
        gamma: FOLD,
        channels: "alphaBus",
        second: `${BETA.replace("published event Packed", "channel AlphaOut { carries: Shipped  delivery: queue  retention: work }\n published event Packed")}`,
      }),
    );
    expect(m.of("loom.channelsource-ambiguous")).toEqual(["S/alphaBus"]);
  });
});

describe("a live event", () => {
  const live = (relay: string, listens: string) => `system S { ${HEAD}
    storage cache { type: redis }
    subdomain Core {
      context Alpha has handlers {
        published event Shipped { n: int }
        channel AlphaLive { carries: Shipped  delivery: broadcast  retention: ephemeral }
      }
      context Beta has handlers {
        published event Shipped { n: int }
        channel BetaLive { carries: Shipped  delivery: broadcast  retention: ephemeral }
      }
    }
    channelSource alphaLive { for: AlphaLive, use: cache }
    ui Web { on ${listens}.Shipped(e) { toast("shipped") } }
    deployable a { platform: node contexts: [Alpha] channels: [alphaLive] serves: none port: 4000 auth: required }
    deployable b { platform: node contexts: [Beta] ${relay} serves: none port: 4001 auth: required }
    deployable web { platform: web targets: b ui: Web design: shadcn port: 3000 }
  }`;

  it("a relay that means the namesake is refused, whatever channel it lists", async () => {
    for (const channels of ["", "channels: [alphaLive]"]) {
      const m = await model(live(channels, "Alpha"));
      expect(m.of("loom.foreign-name-clash")).toEqual(["web"]);
    }
  });

  it("a relay that hosts the event named is not", async () => {
    const m = await model(live("", "Beta"));
    expect(m.of("loom.foreign-name-clash")).toEqual([]);
    expect(m.of("loom.relay-target-not-subscribed")).toEqual([]);
  });
});

describe("facts about one of two namesakes", () => {
  const two = (alpha: string, beta: string, gamma: string, rest = "") => `system S { ${HEAD}
    ${rest}
    subdomain Core { ${alpha} ${beta} context Gamma has handlers { ${gamma} } }
    deployable d { platform: node contexts: [Alpha, Gamma] serves: none port: 4000 auth: required }
  }`;

  it("a namesake's ephemeral channel does not make a listener at-most-once", async () => {
    const own = `context Alpha has handlers {
        published event Shipped { ref: Alph id }
        aggregate Alph { n: int  operation ship() { emit Shipped { ref: id } } } CHANNEL
      }`;
    const other = `context Beta has handlers {
        published event Shipped { n: int } OTHER
      }`;
    const lossy = "channel Out1 { carries: Shipped  delivery: broadcast  retention: ephemeral }";
    const at = async (a: string, b: string) => {
      const m = await model(two(own.replace("CHANNEL", a), other.replace("OTHER", b), FOLD));
      const { sys } = m;
      const hosted = sys.subdomains.flatMap((s) => s.contexts).filter((c) => c.name !== "Beta");
      const plan = channelPlan(hosted, { deployable: sys.deployables[0]!, sys });
      return [m.of("loom.listener-at-most-once"), [...plan.outboxEvents]];
    };
    expect(await at("", lossy)).toEqual([[], ["Shipped"]]);
    expect(await at(lossy, "")).toEqual([["Gamma/Codes"], []]);
  });

  it("a fold over an open event is admitted beside a row-ruled namesake", async () => {
    const ruled = (name: string, agg: string, rule: boolean) => `context ${name} has handlers {
        published event Shipped { ref: ${agg} id }
        aggregate ${agg} { boss: guid  operation ship() { emit Shipped { ref: id } } }
        ${rule ? `policy { allow local on ${agg} as x when currentUser.role == hr where x.boss == currentUser.id }` : ""}
      }`;
    const open = await model(two(ruled("Alpha", "Alph", false), ruled("Beta", "Bet", true), FOLD));
    expect(open.of("loom.projection-row-ruled-source")).toEqual([]);
    const own = await model(two(ruled("Alpha", "Alph", true), ruled("Beta", "Bet", false), FOLD));
    expect(own.of("loom.projection-row-ruled-source")).toEqual(["Gamma/Codes"]);
  });

  it("a fold is warned of the gate of the aggregate that raises its event only", async () => {
    const gated = (name: string, agg: string, rule: boolean) => `context ${name} has handlers {
        published event Shipped { ref: ${agg} id }
        aggregate ${agg} { n: int  operation ship() { emit Shipped { ref: id } } }
        ${rule ? `policy { read ${agg} requires currentUser.role == hr }` : ""}
      }`;
    const own = await model(two(gated("Alpha", "Alph", true), gated("Beta", "Bet", false), FOLD));
    expect(own.of("loom.projection-folds-gated-events")).toEqual(["projection/Codes"]);
    const other = await model(two(gated("Alpha", "Alph", false), gated("Beta", "Bet", true), FOLD));
    expect(other.of("loom.projection-folds-gated-events")).toEqual([]);
  });
});

describe("the tenant of one of two namesakes", () => {
  const tenants = (alpha: string, beta: string, gamma = "") => `system S {
    user { id: guid  tenantId: string  role: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain Core {
      tenancy using Org
      context Directory has handlers { aggregate Org { name: string } }
      ${alpha} ${beta}
      context Gamma has handlers { ${gamma} }
    }
    deployable d { platform: node contexts: [Directory, Alpha, Gamma] serves: none port: 4000 auth: required }
  }`;
  const ctx = (name: string, owned: boolean, extra = "") => `context ${name} has handlers {
      aggregate Item ${owned ? "is tenantOwned" : ""} { n: int }
      published event Noted ${owned ? "is tenantOwned" : ""} { ref: Item id }
      ${extra}
    }`;

  it.each([
    ["a tenant's event, a shared namesake", true],
    ["a shared event, a tenant's namesake", false],
  ])("decides the fold's tenant and the dispatch: %s", async (_, owned) => {
    const source = `projection View key: ref { ref: Alpha.Item id  n: int  on(e: Alpha.Noted) by e.ref { n := 1 } }`;
    for (const order of [
      [ctx("Alpha", owned), ctx("Beta", !owned)],
      [ctx("Beta", !owned), ctx("Alpha", owned)],
    ]) {
      const { sys } = await model(tenants(order[0]!, order[1]!, source));
      const all = sys.subdomains.flatMap((s) => s.contexts);
      const fold = all.find((c) => c.name === "Gamma")!.projections[0]!;
      expect(fold.foldTenantClaim !== undefined).toBe(owned);
      const held = all.filter((c) => c.name === "Alpha").flatMap((c) => c.events);
      const view = deployableView(sys, sys.deployables[0]!);
      expect([...orglessEventNames(view, held)]).toEqual(owned ? [] : ["Noted"]);
    }
  });

  it("an event named like one the partnership raises is refused outside its context", async () => {
    const fixture = path.resolve(__dirname, "../fixtures/corpus/membership-second-database.ddd");
    const source = fs.readFileSync(fixture, "utf8").replaceAll("__PLATFORM__", "node");
    expect((await model(source)).of("loom.foreign-name-clash")).toEqual([]);
    const unheard = source.replace(/workflow Hear \{[\s\S]*?\n {6}\}\n/, "");
    const named = await model(unheard.replace(/\bTold\b/g, "PartnerLinked"));
    expect(named.of("loom.foreign-name-clash")).toEqual(["Board/PartnerLinked"]);
  });

  it("a shared row may name a shared aggregate beside a tenant's namesake", async () => {
    const refers = (to: string) =>
      `aggregate Shelf { item: ${to}.Item id }
       published event Filled { item: ${to}.Item id }`;
    const shared = await model(tenants(ctx("Alpha", false), ctx("Beta", true), refers("Alpha")));
    expect(shared.of("loom.tenancy-tenantless-ref")).toEqual([]);
    const tenant = await model(tenants(ctx("Alpha", false), ctx("Beta", true), refers("Beta")));
    expect(tenant.of("loom.tenancy-tenantless-ref")).toEqual(["Gamma/Shelf", "Gamma/Filled"]);
  });
});
