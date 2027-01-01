// `rowSecurity:` on a context's state resource (docs/tenancy.md, "Row-level
// security"): who may say it, and that the migration chain remembers it, so that
// the policies an applied database holds are never left behind unsaid (D-ROW-SECURITY).

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { EMPTY_CHAIN, type MigrationChain } from "../../src/system/migration-chain.js";
import { migrationStatus, recordPendingMigrations } from "../../src/system/migration-diff.js";
import type { MigrationWarning } from "../../src/system/migrations-builder.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const model = (clause: string, opts: { platform?: string; on?: string; extra?: string } = {}) => `
system Billder {
  user { id: string  org: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Billing {
    tenancy using Org
    context Accounts has handlers {
      aggregate Org { name: string }
    }
    context Invoicing has multitenancy, handlers {
      aggregate Invoice has crud { number: string ${opts.extra ?? ""} }
    }
  }
  storage pg { type: postgres }
  resource accountState { for: Accounts, kind: state, use: pg ${opts.on === "Accounts" ? clause : ""} }
  resource billingState { for: Invoicing, kind: state, use: pg ${opts.on === undefined ? clause : ""} }
  deployable api {
    platform: ${opts.platform ?? "node"}  contexts: [Accounts, Invoicing]
    resources: [accountState, billingState]  serves: none  port: 3000
    auth: required  tenant: user.org ${opts.platform === "elixir" ? " design: coreComponents" : ""}
  }
}`;

const ON = ", rowSecurity: on";
const OFF = ", rowSecurity: off";

const irCodes = async (src: string): Promise<string[]> =>
  validateLoomModel(await buildLoomModel(src))
    .filter((d) => d.severity === "error")
    .map((d) => d.code ?? "");

async function record(chain: MigrationChain, src: string, name: string): Promise<MigrationChain> {
  const entries = recordPendingMigrations(await buildLoomModel(src), chain, {
    name,
    now: "20270101000000",
    allowDestructive: false,
  });
  return { entries: [...chain.entries, ...entries] };
}

/** The chains whose newest entry is behind the model. */
const unrecorded = async (src: string, chain: MigrationChain): Promise<string[]> =>
  migrationStatus(await buildLoomModel(src), chain)
    .modules.filter((m) => m.unrecordedSteps > 0)
    .map((m) => m.module);

const recorded = (chain: MigrationChain): (string | undefined)[] =>
  chain.entries.filter((e) => e.module === "Invoicing").map((e) => e.schema.rowSecurity);

describe("rowSecurity: who may say it", () => {
  it("is taken on a context with tenant data that node hosts", async () => {
    expect(await irCodes(model(ON))).toEqual([]);
    expect(await irCodes(model(OFF))).toEqual([]);
  });

  it("is refused where no row names a tenant", async () => {
    expect(await irCodes(model(ON, { on: "Accounts" }))).toEqual([
      "loom.tenancy-row-security-no-tenant",
    ]);
    expect(await irCodes(model(OFF, { on: "Accounts" }))).toEqual([]);
  });

  it("is no unused resource on a context that keeps an event log alone", async () => {
    const stream = (clause: string) =>
      model(clause)
        .replace(
          /aggregate Invoice has crud .*/,
          "aggregate Invoice persistedAs: eventLog { number: string  create(number: string) { emit Opened { number: number } }  apply(e: Opened) { number := e.number } }\n      event Opened { number: string }",
        )
        .replace(
          /resource billingState .*/,
          (own) => `${own}\n  resource billingLog { for: Invoicing, kind: eventLog, use: pg }`,
        )
        .replace("billingState]", "billingState, billingLog]");
    const warned = async (src: string) =>
      validateLoomModel(await buildLoomModel(src)).map((d) => d.code);
    expect(await warned(stream(""))).toContain("loom.resource-unused");
    expect(await warned(stream(ON))).not.toContain("loom.resource-unused");
  });

  it.each(["java", "python", "dotnet", "elixir"])("is refused on %s", async (platform) => {
    expect(await irCodes(model(ON, { platform }))).toContain("loom.target-frozen-unsupported");
    expect(await irCodes(model("", { platform }))).not.toContain("loom.target-frozen-unsupported");
  });

  it.each([
    [model(", rowSecurity: maybe"), "loom.value-unknown"],
    [
      model(ON).replace("for: Invoicing, kind: state", "for: Invoicing, kind: eventLog"),
      "loom.resource-knob-kind-mismatch",
    ],
    [model(ON).replace("type: postgres", "type: sqlite"), "loom.resource-knob-storage-mismatch"],
  ])("is refused in the source (%#)", async (src, code) => {
    const { diagnostics } = await parseString(src, { validate: true });
    expect(diagnostics.map((d) => (d.data as { code?: string })?.code ?? d.code)).toContain(code);
  });
});

describe("rowSecurity: what the migration chain remembers", () => {
  it("records the switch alone, and refuses to render past it unrecorded", async () => {
    const before = await record(EMPTY_CHAIN, model(""), "initial");
    expect(recorded(before)).toEqual([undefined]);
    expect(await unrecorded(model(ON), before)).toEqual(["Invoicing"]);

    const on = await record(before, model(ON), "secure-rows");
    expect(recorded(on)).toEqual([undefined, "on"]);
    expect(on.entries.at(-1)?.steps).toEqual([]);
    expect(await unrecorded(model(ON), on)).toEqual([]);
  });

  it("says what turning it on does to the version that runs", async () => {
    const warned = async (src: string, chain: MigrationChain): Promise<MigrationWarning[]> => {
      const warnings: MigrationWarning[] = [];
      const loom = await buildLoomModel(src);
      const now = "20270101000000";
      recordPendingMigrations(loom, chain, { name: "x", now, allowDestructive: false, warnings });
      return warnings;
    };
    const plain = await record(EMPTY_CHAIN, model(""), "initial");
    expect(await warned(model(ON), plain)).toEqual([
      {
        code: "loom.migration-row-security-on",
        module: "Invoicing",
        message: expect.stringContaining("Stop every running version"),
      },
    ]);
    // Nothing runs yet; and a system that has it on already.
    expect(await warned(model(ON), EMPTY_CHAIN)).toEqual([]);
    const on = await record(EMPTY_CHAIN, model(ON), "initial");
    expect(await warned(model(ON, { extra: " note: string?" }), on)).toEqual([]);
  });

  it("refuses a model that stops saying it, once it was on", async () => {
    const on = await record(EMPTY_CHAIN, model(ON), "initial");
    await expect(record(on, model(""), "forget")).rejects.toMatchObject({
      code: "loom.migration-row-security-dropped",
      message: expect.stringContaining("rowSecurity: off"),
    });

    const off = await record(on, model(OFF), "open-rows");
    expect(recorded(off)).toEqual(["on", "off"]);
    // A database that skipped that release still holds the policies.
    await expect(record(off, model(""), "forget")).rejects.toThrow(/rowSecurity: off/);
  });

  it("records nothing for an `off` that follows no `on`", async () => {
    const plain = await record(EMPTY_CHAIN, model(OFF), "initial");
    expect(recorded(plain)).toEqual([undefined]);
    expect(await unrecorded(model(""), plain)).toEqual([]);
  });

  it("refuses a table that moves out of such a context into one that says nothing", async () => {
    const two = (clause: string, home: "Invoicing" | "Archive", step = "") =>
      model(clause)
        .replace(
          "    context Invoicing",
          `    context Archive has multitenancy, handlers {
      aggregate Box has crud { label: string }
      ${home === "Archive" ? "aggregate Note has crud { text: string }" : ""}
    }
    context Invoicing`,
        )
        .replace(
          "aggregate Invoice has",
          `${home === "Invoicing" ? "aggregate Note has crud { text: string }" : ""}
      aggregate Invoice has`,
        )
        .replace(
          "  resource billingState",
          "  resource archiveState { for: Archive, kind: state, use: pg }\n  resource billingState",
        )
        .replace("[Accounts, Invoicing]", "[Accounts, Archive, Invoicing]")
        .replace("\nsystem Billder", `\n${step}\nsystem Billder`)
        .replace("[accountState, billingState]", "[accountState, archiveState, billingState]");
    const on = await record(EMPTY_CHAIN, two(ON, "Invoicing"), "initial");
    const moved = two(ON, "Archive", 'migration "moveNotes" { Invoicing.Note -> Archive.Note }');
    await expect(record(on, moved, "move-notes")).rejects.toThrow(/"Archive"/);
  });
});
