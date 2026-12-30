// timerSource — IR lowering + IR-level validation (scheduling.md).
//
// Lowering normalises the cadence to the discriminated `TimerCadenceIR` and
// resolves the for-event's context; the IR checks cover the cross-cutting
// semantics the AST cadence validator can't: infra-emitted event shape, a
// tenant-less tick, single-fire state requirement, and the dead-config unbound
// warning.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { allContexts } from "../../src/ir/types/loom-ir.js";
import type { LoomDiagnostic } from "../../src/ir/validate/validate.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const TIMER_CODES = new Set([
  "loom.timer-event-tenant",
  "loom.timer-event-shape",
  "loom.timer-needs-state",
  "loom.timer-source-unbound",
]);

async function timerDiags(source: string): Promise<LoomDiagnostic[]> {
  const { model } = await parseString(source, { validate: false });
  return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
    (d) => d.code !== undefined && TIMER_CODES.has(d.code),
  );
}

// A fully valid reactive timer: a tick carried by a channel, reacted to by a
// keyless reaction.
const VALID = `
system Reaping {
  subdomain Ops {
    context Orders has handlers {
      aggregate Sweep is optimisticallyConcurrent { runId: string }
      event SweepTick { at: datetime }
      event SweepRan  { sweep: Sweep id, at: datetime }
      channel Ticks { carries: SweepTick  retention: ephemeral }
      workflow SweepRun {
        on(t: SweepTick) { let firedAt = t.at }
      }
    }
  }
  storage pg { type: postgres }
  resource opsState { for: Orders, kind: state, use: pg }
  api A has routes(of: Ops)
  deployable d { platform: node, contexts: [Orders], resources: [opsState], serves: A, port: 4000 }
  timerSource sweep { for: SweepTick, cron: "*/5 * * * *" }
}
`;

describe("timerSource IR lowering", () => {
  it("lowers cron and every cadences onto the system, discriminated", async () => {
    const loom = await buildLoomModel(`
      system S {
        subdomain M { context C has handlers {
          aggregate A is optimisticallyConcurrent { n: string }
          event Tick { at: datetime }
          event Beat { at: datetime }
        }}
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        api Api has routes(of: M)
        deployable d { platform: node, contexts: [C], resources: [st], serves: Api, port: 4000 }
        timerSource cronTs { for: Tick, cron: "0 2 * * *" }
        timerSource everyTs { for: Beat, every: 15s }
      }
    `);
    const sys = loom.systems[0];
    expect(sys.timerSources.map((t) => t.name)).toEqual(["cronTs", "everyTs"]);
    expect(sys.timerSources[0].cadence).toEqual({ kind: "cron", cron: "0 2 * * *" });
    expect(sys.timerSources[1].cadence).toEqual({ kind: "every", everyMs: 15_000 });
    // The for-event's declaring context is resolved (drives owner derivation).
    expect(sys.timerSources[0].context).toBe("C");
    expect(sys.timerSources[0].event).toBe("Tick");
  });
});

describe("timerSource IR validation", () => {
  it("accepts a valid reactive timer with no timer diagnostics", async () => {
    expect(await timerDiags(VALID)).toEqual([]);
  });

  it("loom.timer-event-shape: rejects a for-event emitted by domain logic", async () => {
    const src = `
      system S {
        subdomain M { context C has handlers {
          aggregate A is optimisticallyConcurrent { n: string  create make() { emit Made { a: id } } }
          event Made { a: A id }
          channel Ch { carries: Made  retention: ephemeral }
          workflow W persistedAs: eventLog {
            a: A id
            on(m: Made) by m.a { emit Made { a: m.a } }
            apply(m: Made) { a := m.a }
          }
        }}
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        api Api has routes(of: M)
        deployable d { platform: node, contexts: [C], resources: [st], serves: Api, port: 4000 }
        timerSource t { for: Made, cron: "*/5 * * * *" }
      }
    `;
    const diags = await timerDiags(src);
    expect(diags.some((d) => d.code === "loom.timer-event-shape" && d.severity === "error")).toBe(
      true,
    );
  });

  // The for-event is refused wherever it is emitted, not only in an aggregate
  // operation or a workflow. Past the handler and the observer, another check
  // refuses the `emit` too.
  const EMIT = "emit SweepTick { at: now() }";
  const inContext = (member: string) =>
    VALID.replace("      event SweepTick", `      ${member}\n      event SweepTick`);
  const inAggregate = (member: string) =>
    VALID.replace(
      "aggregate Sweep is optimisticallyConcurrent { runId: string }",
      `aggregate Sweep is optimisticallyConcurrent { runId: string ${member} }`,
    );
  it.each([
    [
      "a commandHandler",
      inContext(`command Fire { id: Sweep id }  commandHandler Fire(cmd: Fire) { ${EMIT} }`),
    ],
    ["an observer", inAggregate(`observe onCreate { ${EMIT} }`)],
    [
      "a queryHandler",
      inContext(
        `query Peek { id: Sweep id }  queryHandler Peek(q: Peek): int { ${EMIT} return 1 }`,
      ),
    ],
    [
      "a domainService",
      inContext("domainService Sv { operation fire() { emit SweepTick { at: now() } } }"),
    ],
    ["a function", inAggregate(`function f(): int { ${EMIT} return 1 }`)],
    ["an applier", inAggregate(`apply(r: SweepRan) { ${EMIT} }`)],
    [
      "a projection fold",
      inContext(
        "projection Seen { sweep: Sweep id  on(r: SweepRan) by r.sweep { emit SweepTick { at: r.at } } }",
      ),
    ],
  ])("loom.timer-event-shape: rejects a for-event emitted by %s", async (_who, src) => {
    expect((await timerDiags(src)).map((d) => d.code)).toContain("loom.timer-event-shape");
  });

  it("loom.timer-event-shape: warns when the tick has no `at: datetime`", async () => {
    const src = `
      system S {
        subdomain M { context C has handlers {
          aggregate A is optimisticallyConcurrent { n: string }
          event NoAt { note: string }
        }}
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        api Api has routes(of: M)
        deployable d { platform: node, contexts: [C], resources: [st], serves: Api, port: 4000 }
        timerSource t { for: NoAt, cron: "*/5 * * * *" }
      }
    `;
    const diags = await timerDiags(src);
    expect(diags.some((d) => d.code === "loom.timer-event-shape" && d.severity === "warning")).toBe(
      true,
    );
  });

  it("loom.timer-needs-state: errors when no db-backed deployable owns the context", async () => {
    // A react-only deployable hosts no context with a state resource → no owner.
    const src = `
      system S {
        subdomain M { context C has handlers {
          aggregate A is optimisticallyConcurrent { n: string }
          event Tick { at: datetime }
        }}
        storage pg { type: postgres }
        api Api has routes(of: M)
        ui Web has pages(of: [Api]), home { }
        deployable web { platform: web design: shadcn, targets: Api, serves: Web, port: 3000 }
        timerSource t { for: Tick, cron: "*/5 * * * *" }
      }
    `;
    const diags = await timerDiags(src);
    expect(diags.some((d) => d.code === "loom.timer-needs-state")).toBe(true);
  });

  it("loom.timer-source-unbound: warns when no workflow reacts to the tick", async () => {
    const src = `
      system S {
        subdomain M { context C has handlers {
          aggregate A is optimisticallyConcurrent { n: string }
          event Orphan { at: datetime }
        }}
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        api Api has routes(of: M)
        deployable d { platform: node, contexts: [C], resources: [st], serves: Api, port: 4000 }
        timerSource orphan { for: Orphan, cron: "@daily" }
      }
    `;
    const diags = await timerDiags(src);
    expect(
      diags.some((d) => d.code === "loom.timer-source-unbound" && d.severity === "warning"),
    ).toBe(true);
  });

  // The tick's consumer lives on ANOTHER deployable.  With a channel carrying
  // the tick it is reachable (the channel-wiring checks own the binding), so
  // the timer is not unbound; without one the tick is in-process only and the
  // warning names the deployables it cannot reach.
  const crossDeployable = (channel: boolean) => `
    system T {
      subdomain Up { context Clock {
        aggregate Run has crud { label: string }
        event Tick { run: Run id, at: datetime }
        ${channel ? "channel Ticks { carries: Tick  retention: ephemeral }" : ""} } }
      subdomain Down { context Billing {
        aggregate Cut has crud { at: datetime }
        command CreateCut { at: datetime }
        commandHandler CreateCut(cmd: CreateCut): Cut id {
          let o = Cut.create(at: cmd.at)
          return o.id
        }

        workflow OnTick { run: Run id  create(t: Tick) by t.run { send CreateCut { at: t.at } } } } }
      storage pg { type: postgres }
      storage bus { type: redis }
      resource clockState { for: Clock, kind: state, use: pg }
      resource billState { for: Billing, kind: state, use: pg }
      timerSource t { for: Tick, every: 30s }
      ${channel ? "channelSource tb { for: Ticks, use: bus }" : ""}
      deployable up { platform: node contexts: [Clock] resources: [clockState] ${channel ? "channels: [tb]" : ""} port: 3000  serves: none }
      deployable down { platform: python contexts: [Billing] resources: [billState] ${channel ? "channels: [tb]" : ""} port: 3001  serves: none }
    }
  `;

  it("loom.timer-source-unbound: silent when the tick's consumer is on another deployable over a channel", async () => {
    const diags = await timerDiags(crossDeployable(true));
    expect(diags.filter((d) => d.code === "loom.timer-source-unbound")).toEqual([]);
  });

  it("loom.timer-source-unbound#unreachable: names the consumer the in-process tick cannot reach", async () => {
    const diags = await timerDiags(crossDeployable(false));
    const unbound = diags.filter((d) => d.code === "loom.timer-source-unbound");
    expect(unbound).toHaveLength(1);
    expect(unbound[0].message).toContain("runs on deployable 'up'");
    expect(unbound[0].message).toContain("(down)");
  });

  it("does not fire timer diagnostics on a timer-free system", async () => {
    const src = `
      system S {
        subdomain M { context C has handlers { aggregate A is optimisticallyConcurrent { n: string } }}
        storage pg { type: postgres }
        resource st { for: C, kind: state, use: pg }
        api Api has routes(of: M)
        deployable d { platform: node, contexts: [C], resources: [st], serves: Api, port: 4000 }
      }
    `;
    expect(await timerDiags(src)).toEqual([]);
    // sanity: allContexts still resolves (guards a vacuous pass)
    expect(allContexts(await buildLoomModel(src)).length).toBeGreaterThan(0);
  });

  // Under tenancy: a tick that carries a tenant, written on the event or applied
  // by its context's `has multitenancy`, against a tenant-less one.
  const tenantTick = (ctxHas: string, eventIs: string) => `
    system S {
      user { id: guid  tenantId: Org id }
      subdomain M {
        tenancy using Org
        context R has handlers { aggregate Org has crud { name: string } }
        context C ${ctxHas} {
          aggregate Run { n: string }
          event Tick ${eventIs} { run: Run id, at: datetime }
          workflow OnTick { run: Run id  create(t: Tick) by t.run { } }
        }
      }
      storage pg { type: postgres }
      resource st { for: C, kind: state, use: pg }
      resource rt { for: R, kind: state, use: pg }
      api Api has routes(of: M)
      deployable d { platform: node, contexts: [C, R], resources: [st, rt], serves: Api, port: 4000, tenant: user.tenantId }
      timerSource t { for: Tick, every: 30s }
    }
  `;

  it("loom.timer-event-tenant: a timer's tick that carries a tenant is refused, naming the fix", async () => {
    const diags = await timerDiags(tenantTick("has handlers", "is tenantOwned"));
    const org = diags.filter((d) => d.code === "loom.timer-event-tenant");
    expect(org).toHaveLength(1);
    expect(org[0].severity).toBe("error");
    expect(org[0].message).toBe(
      "timerSource 't' fires 'Tick', which carries a tenant (`is tenantOwned`, written or applied by its " +
        "context's `has multitenancy`), but a timer fires with no tenant.  Declare the tick tenant-less — no " +
        "`is tenantOwned`, in a context without `has multitenancy` — and enter each tenant in its reaction " +
        "with `with currentTenant = … { … }`.",
    );
  });

  it("loom.timer-event-tenant: a tick in a `has multitenancy` context carries a tenant too", async () => {
    const diags = await timerDiags(tenantTick("has handlers, multitenancy", ""));
    expect(diags.filter((d) => d.code === "loom.timer-event-tenant")).toHaveLength(1);
  });

  it("loom.timer-event-tenant: silent on a tenant-less tick", async () => {
    const diags = await timerDiags(tenantTick("has handlers", ""));
    expect(diags.filter((d) => d.code === "loom.timer-event-tenant")).toEqual([]);
  });
});

describe("timerSource — a namesake of the tick", () => {
  const night = (name: string) => `subdomain ${name}s {
      context ${name} has handlers { event SweepTick { at: datetime } }
    }
`;
  const first = (extra: string) => VALID.replace("  subdomain Ops", `  ${extra}  subdomain Ops`);

  const refused = async (src: string) => (await parseString(src, { validate: true })).errors;

  it.each([
    ["no deployable hosts", (src: string) => src],
    ["the deployable hosts too", (src: string) => src.replace("[Orders]", "[Orders, Night]")],
  ])("in a context %s is refused by the bare name, and leaves the named tick alone", async (_, hosted) => {
    const both = hosted(first(night("Night")));
    expect(await refused(both)).toEqual([
      expect.stringContaining(
        "'SweepTick' is declared by several contexts ('Night', 'Orders'). " +
          "Name the context: `Night.SweepTick` or `Orders.SweepTick`.",
      ),
    ]);
    const named = both.replace("for: SweepTick", "for: Orders.SweepTick");
    expect(await refused(named)).toEqual([]);
    const timers = async (src: string) => (await buildLoomModel(src)).systems[0]!.timerSources;
    expect(await timers(named)).toEqual(await timers(VALID));
    expect(await timerDiags(named)).toEqual(await timerDiags(VALID));
  });
});
