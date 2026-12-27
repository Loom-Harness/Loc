// An aggregate operation's `with currentTenant = <tenant> { emit … }`
// (docs/tenancy.md → "Events between tenants"): each emit of the block carries
// the block's tenant (`inOrg`), `operationCrossOrgEmits` names the ones that
// cross tenants, and the checks around the block — the override warning, the
// emits-only body, the saves that cannot check it, the frozen targets.

import { describe, expect, it } from "vitest";
import {
  aggregateCrossOrgEmits,
  systemHasCrossOrgEmits,
} from "../../../src/ir/plan/cross-org-emit.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { theSystem } from "../../_helpers/system-view.js";
import { validate } from "../../_helpers/versioned.js";

const model = (members: string, extra = "", deployable = "") => `
system S {
  user { id: string  tenantId: string  permissions: string[] }
  subdomain Ops {
    permissions { manage }
    tenancy using Org { partnership using Partner(manage: manage) }
    context Directory {
      aggregate Org { name: string }
      aggregate Partner is tenantOwned { note: string? }
      aggregate Bulletin is tenantOwned {
        text: string
        ${members}
      }
      event Told is tenantOwned { text: string }
      command Ping { to: Org id, text: string }
      ${extra}
      policy { write Org requires currentUser.permissions.contains(permissions.manage) }
    }
  }
  ${deployable}
}`;

const TELL = `operation tell(partner: Org id) {
          with currentTenant = partner { emit Told { text: text } }
        }`;

async function codes(src: string): Promise<{ code: string; severity: string; message: string }[]> {
  // The partnership entry's own link and unlink handlers override the tenant
  // in blocks that write rows: their warnings are not this test's subject.
  return (await validate(src)).diagnostics
    .filter((d) => d.code?.startsWith("loom.with-"))
    .filter((d) => !/(Link|Unlink)PartnerHandler/.test(d.message))
    .map((d) => ({ code: d.code!, severity: String(d.severity), message: d.message }));
}

describe("an operation's with block", () => {
  it("lowers to its emits, each carrying the block's tenant, and crosses tenants", async () => {
    const loom = await buildLoomModel(model(TELL));
    const sys = theSystem(loom);
    const agg = sys.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Bulletin")!;
    const emits = [...aggregateCrossOrgEmits(sys, agg)];
    expect(emits.map((e) => e.eventName)).toEqual(["Told"]);
    expect(emits[0]!.inOrg).toMatchObject({ kind: "ref", name: "partner" });
    expect(systemHasCrossOrgEmits(sys)).toBe(true);
  });

  it("the partnership host's own link events are exempt, and so warn as an override", async () => {
    const src = model(`operation note(link: Partner id, partner: Org id) {
          with currentTenant = partner { emit PartnerLinked { partner: link, other: partner } }
        }`);
    const loom = await buildLoomModel(src);
    const sys = theSystem(loom);
    const agg = sys.subdomains[0]!.contexts[0]!.aggregates.find((a) => a.name === "Bulletin")!;
    expect(aggregateCrossOrgEmits(sys, agg).size).toBe(0);
    expect((await codes(src)).map((d) => d.code)).toContain("loom.with-tenant-override");
  });

  it("a block of cross-tenant emits raises no override warning", async () => {
    expect(await codes(model(TELL))).toEqual([]);
  });

  it("holds only emits", async () => {
    const found = await codes(
      model(`operation tell(partner: Org id) {
          with currentTenant = partner { text := "x" emit Told { text: text } }
        }`),
    );
    expect(found.map((d) => d.code)).toEqual(["loom.with-operation"]);
    expect(found[0]!.message).toContain("holds only `emit` statements");
  });

  it("is refused on an event-sourced aggregate", async () => {
    const src = model(
      "",
      `aggregate Ledger persistedAs: eventLog {
        text: string
        apply(e: Told) { text := e.text }
        ${TELL}
      }`,
    );
    const found = await codes(src);
    expect(found.map((d) => d.message).join("\n")).toContain("is event-sourced");
  });

  it("is refused where the save cannot check it (persistence: mikroorm)", async () => {
    const src = model(
      TELL,
      "",
      `api A { route POST "/ping" send Directory.Ping }
  storage pg { type: postgres }
  resource st { for: Directory, kind: state, use: pg }
  deployable d { platform: node { persistence: mikroorm }, contexts: [Directory], dataSources: [st], serves: A, port: 3000, auth: required, tenant: user.tenantId }`,
    );
    const found = await codes(src);
    expect(found.map((d) => d.message).join("\n")).toContain("persistence: mikroorm");
  });

  it("is refused on a frozen backend", async () => {
    const src = model(
      TELL,
      "",
      `api A { route POST "/ping" send Directory.Ping }
  storage pg { type: postgres }
  resource st { for: Directory, kind: state, use: pg }
  deployable d { platform: dotnet, contexts: [Directory], dataSources: [st], serves: A, port: 3000, auth: required, tenant: user.tenantId }`,
    );
    const frozen = (await validate(src)).diagnostics.filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(frozen.map((d) => d.message).join("\n")).toContain(
      "events an operation raises in another tenant",
    );
  });
});

describe("loom.with-tenant-override in a handler body", () => {
  const handler = (body: string) =>
    model(
      "",
      `commandHandler PingHandler(cmd: Ping): int {
        with currentTenant = cmd.to { ${body} }
        return 1
      }`,
    );

  it("is not raised for a block of cross-tenant emits only", async () => {
    expect(await codes(handler(`emit Told { text: cmd.text }`))).toEqual([]);
  });

  it("is raised for an empty block", async () => {
    expect((await codes(handler(""))).map((d) => d.code)).toEqual(["loom.with-tenant-override"]);
  });

  it("is raised for a block that does anything else", async () => {
    const found = await codes(
      handler(`emit Told { text: cmd.text }
        let o = Org.create(name: cmd.text)`),
    );
    expect(found.map((d) => d.code)).toEqual(["loom.with-tenant-override"]);
  });
});
