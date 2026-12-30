// `loom.cross-tenant-event-raised`: which bodies may raise a shared event.  The
// listener of a shared event and a shared aggregate may, outside a
// `with currentTenant` block; every other kind of body is refused.  The tick of a
// timer is a shared event.  The booted half is
// `test/fixtures/corpus/timer-each-tenant.ddd`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { parseString } from "../_helpers/parse.js";

const model = (members: string, note = "", shared = ""): string => `
system S {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent { name: string }
      aggregate Note is optimisticallyConcurrent, tenantOwned { text: string  ${note} }
      aggregate Notice is optimisticallyConcurrent { text: string  ${shared} }
      event Tick { at: datetime }
      event Swept { at: datetime }
      event Noted is tenantOwned { at: datetime }
      ${members}
    }
  }
  api CoreApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Directory, kind: state, use: pg }
  timerSource night { for: Tick, every: 7m }
  deployable d { platform: node, contexts: [Directory], resources: [st], serves: CoreApi, port: 4000, auth: required, tenant: user.tenantId }
}
`;

const IN_LAMBDA = "loom.statement-in-lambda";

/** Every error, but the one on the lambda a case hides its `emit` in. */
async function raised(...parts: Parameters<typeof model>): Promise<string[]> {
  const parsed = await parseString(model(...parts));
  if (parsed.errors.length) throw new Error(parsed.errors.join("\n"));
  return validateLoomModel(enrichLoomModel(lowerModel(parsed.model)))
    .filter((d) => d.severity === "error" && d.code !== IN_LAMBDA)
    .map((d) => `${d.code} ${d.source}: ${d.message.split(/[,.] /)[0]}`);
}

const BLOCK = "for o in Org.all() { with currentTenant = o.id { emit Swept { at: now() } } }";
const LAMBDA = "let k = [1].map(n => { emit Swept { at: now() }  return 1 })";

const refused = (place: string) =>
  `loom.cross-tenant-event-raised Directory/${place}: '${place}' raises the shared event 'Swept'`;
const inBlock = (place: string) =>
  `${refused(place)} inside a \`with currentTenant = … { }\` block`;

describe("loom.cross-tenant-event-raised", () => {
  it("admits the listener of another shared event, and a shared aggregate", async () => {
    expect(await raised(`workflow onTick { on(e: Tick) { emit Swept { at: e.at } } }`)).toEqual([]);
    expect(
      await raised(`event Later { at: datetime }
        workflow onSwept { on(e: Swept) { emit Later { at: e.at } } }`),
    ).toEqual([]);
    expect(await raised("", "", "operation post() { emit Swept { at: now() } }")).toEqual([]);
    expect(await raised("", "", "observe onUpdate { emit Swept { at: now() } }")).toEqual([]);
  });

  it("refuses the listener of a shared event inside a tenant's block", async () => {
    expect(await raised(`workflow onTick { on(e: Tick) { ${BLOCK} } }`)).toEqual([
      inBlock("onTick"),
    ]);
    const heard = "event Later { at: datetime }  workflow onLater { on(e: Later) {";
    expect(await raised(`${heard} ${BLOCK} } }`)).toEqual([inBlock("onLater")]);
    expect(
      await raised(`${heard} for o in Org.all() { with currentTenant = o.id { ${LAMBDA} } } } }`),
    ).toEqual([inBlock("onLater")]);
  });

  it("refuses the listener of a tenant's event, a command's workflow and a handler", async () => {
    expect(await raised(`workflow onNote { on(e: Noted) { emit Swept { at: e.at } } }`)).toEqual([
      refused("onNote"),
    ]);
    expect(
      await raised(`workflow byHand { create(at: datetime) { emit Swept { at: at } } }`),
    ).toEqual([refused("byHand")]);
    expect(
      await raised(`command Tell { text: string }  commandHandler Tell(c: Tell) { ${LAMBDA} }`),
    ).toEqual([refused("Tell")]);
  });

  it.each([
    ["an operation", "touch", "operation touch() { emit Swept { at: now() } }"],
    ["a private operation", "touch", "private operation touch() { emit Swept { at: now() } }"],
    [
      "an observer of its saves",
      "observe(update)",
      "observe onUpdate { emit Swept { at: now() } }",
    ],
    ["an observer of its reads", "observe(read)", "observe onRead { emit Swept { at: now() } }"],
    [
      "a derived field",
      "size",
      "derived size: int = [1].map(n => { emit Swept { at: now() }  return 1 }).count",
    ],
  ])("refuses %s of a tenant's aggregate", async (_what, member, source) => {
    expect(await raised("", source)).toEqual([refused(`Note.${member}`)]);
  });

  it("refuses an observer a context declares", async () => {
    expect(await raised("observe onRead { emit Swept { at: now() } }")).toEqual([
      refused("observe(read)"),
    ]);
  });

  it("counts an observer's tenant event as tenant work of a sent command", async () => {
    const send = (body: string) =>
      raised(
        `event Later { n: Notice id }
         command Post { n: Notice id }
         commandHandler Post(c: Post) { let n = Notice.get(c.n)  n.post() }
         workflow onLater { on(e: Later) { send Post { n: e.n } } }`,
        "",
        `operation post() { text := "x" }  ${body}`,
      );
    expect(await send("")).toEqual([]);
    expect(await send("observe onUpdate { emit Noted { at: now() } }")).toEqual([
      expect.stringMatching(/^loom\.tenantless-tenant-work Directory\/onLater: /),
    ]);
  });

  it("counts the call of a hand-written operation as tenant work of a sent command", async () => {
    const send = async (body: string, shared: string) => {
      const source = model(
        `event Later { n: Notice id }
         command Post { n: Notice id }
         commandHandler Post(c: Post) { let n = Notice.get(c.n)  ${body} }
         command Relay { n: Notice id }
         commandHandler Relay(c: Relay) { send Post { n: c.n } }
         workflow onLater { on(e: Later) { send Relay { n: e.n } } }`,
        "",
        shared,
      );
      const parsed = await parseString(source);
      expect(parsed.errors).toEqual([]);
      return validateLoomModel(enrichLoomModel(lowerModel(parsed.model)))
        .filter((d) => d.code === "loom.tenantless-tenant-work")
        .map((d) => /operation '([^']+)'/.exec(d.message)?.[1]);
    };
    const both = 'operation boo() extern { }  operation poke() { text := "x" }';
    expect(await send("n.boo()", both)).toEqual(["Notice.boo"]);
    expect(await send("n.poke()", both)).toEqual([]);
    const inner = "private operation boo() extern { }  operation poke() { boo() }";
    expect(await send("n.poke()", inner)).toEqual(["Notice.boo"]);
  });

  it("finds an emit into another tenant inside a lambda", async () => {
    const into = (emit: string) =>
      raised(`command Pass { to: Org id }
        commandHandler Pass(c: Pass) { with currentTenant = c.to { ${emit} } }`);
    const told = "emit Noted { at: now() }";
    const refused = [
      expect.stringMatching(/^loom\.cross-tenant-emit-unpartnered Directory\/.*'Pass': /),
    ];
    expect(await into(told)).toEqual(refused);
    expect(await into(`let k = [1].map(n => { ${told}  return 1 })`)).toEqual(refused);
  });

  it("refuses a tenant's event a tenant-less listener raises in a lambda", async () => {
    expect(
      await raised(`event Later { at: datetime }  workflow onLater { on(e: Later) {
        let k = [1].map(n => { emit Noted { at: now() }  return 1 }) } }`),
    ).toEqual([expect.stringMatching(/^loom\.tenantless-tenant-work Directory\/onLater: /)]);
  });
});

// A shared context of a system with several tenancies: no event there can be a
// tenant's, so the message names the place that may raise it.
describe("loom.cross-tenant-event-raised in a context of no tenancy", () => {
  const several = (handler: string, event = "event Loud { at: datetime }") => `
system S {
  user { id: string  clinicId: Clinic id?  labId: Lab id? }
  auth { provider: keycloak  enforcement: opt }
  subdomain Clinics { tenancy using Clinic
    context ClinicDirectory has handlers { aggregate Clinic is optimisticallyConcurrent { name: string } } }
  subdomain Labs { tenancy using Lab
    context LabDirectory has handlers { aggregate Lab is optimisticallyConcurrent { name: string } } }
  subdomain Reference { context Geo has handlers {
    ${event}
    aggregate Notice is optimisticallyConcurrent {
      text: string  create(text: string) { text := text }  operation post() { emit Loud { at: now() } }
    }
    command Tell { n: Notice id }
    commandHandler Tell(c: Tell) { ${handler} }
  } }
  api GeoApi has routes(of: Reference)
  storage pg { type: postgres }
  resource st { for: Geo, kind: state, use: pg }
  deployable geo { platform: node, contexts: [Geo], resources: [st], serves: GeoApi, port: 4000, auth: required }
}`;
  const errors = async (source: string) => {
    const parsed = await parseString(source);
    expect(parsed.errors).toEqual([]);
    return validateLoomModel(enrichLoomModel(lowerModel(parsed.model))).filter(
      (d) => d.severity === "error",
    );
  };

  it("names a shared aggregate's operation, which works, and not `tenantOwned`, which does not", async () => {
    const found = await errors(several("emit Loud { at: now() }"));
    expect(found.map((d) => `${d.code} ${d.source}`)).toEqual([
      "loom.cross-tenant-event-raised Geo/Tell",
    ]);
    expect(found[0]!.message).toContain("raise 'Loud' in an operation of one, and call");
    expect(found[0]!.message).not.toContain("tenantOwned");
    expect(await errors(several("let n = Notice.get(c.n)  n.post()"))).toEqual([]);
    const marked = several("", "event Loud is tenantOwned { at: datetime }");
    expect((await errors(marked)).map((d) => d.code)).toEqual(["loom.tenancy-owned-unjoined"]);
  });
});
