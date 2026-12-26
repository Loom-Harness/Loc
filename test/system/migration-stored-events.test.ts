// The stored-event gate: an event-sourced aggregate's events are never
// rewritten, so the migration chain records their shapes and refuses a change
// under which a logged payload no longer reads (`src/ir/plan/stored-events.ts`).
// The replay of an added field's default is proved on a database by the
// stored-event cell of `test/e2e/migration-evolution.test.ts`.

import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import {
  chainMigrations,
  EMPTY_CHAIN,
  type MigrationChain,
} from "../../src/system/migration-chain.js";
import { migrationStatus, recordPendingMigrations } from "../../src/system/migration-diff.js";
import { buildLoomModel } from "../_helpers/ir.js";

const model = (
  event: string,
  opts: { extra?: string; platform?: string; aggregate?: string } = {},
): string => `
system Bank {
  subdomain Money {
    context Ledger has handlers {
      enum Channel { online, desk }
      valueObject Note { text: string }
      ${opts.extra ?? ""}
      ${event}
      aggregate Account persistedAs: eventLog {
        balance: int
        create open() { }
        ${opts.aggregate ?? "apply(e: Deposited) { balance := balance + 1 }"}
      }
    }
  }
  storage pg { type: postgres }
  resource ledgerState { for: Ledger, kind: eventLog, use: pg }
  deployable api { platform: ${opts.platform ?? "node"}, serves: none, contexts: [Ledger], dataSources: [ledgerState], port: 3000 }
}`;

const V1 = "event Deposited { account: Account id, amount: int, note: Note, via: Channel }";

async function record(chain: MigrationChain, src: string, name: string, allow = false) {
  const entries = recordPendingMigrations(await buildLoomModel(src), chain, {
    name,
    now: "20261221000000",
    allowDestructive: allow,
  });
  return { entries: [...chain.entries, ...entries] };
}

const v1Chain = () => record(EMPTY_CHAIN, model(V1), "initial");

const refusal = async (next: string): Promise<string> => {
  try {
    await record(await v1Chain(), model(next), "change");
  } catch (err) {
    return (err as Error).message;
  }
  return "";
};

describe("the stored-event gate", () => {
  it("a change accepted with the flag stays accepted by the entries after it", async () => {
    const till = V1.replace("amount: int", "amount: int, till: string");
    const accepted = await record(await v1Chain(), model(till), "till", true);
    const later = model(till, { extra: "aggregate Branch has crud { city: string }" });
    const chain = await record(accepted, later, "branch").catch((e: Error) => e.message);
    expect(chain).toMatchObject({ entries: { length: accepted.entries.length + 1 } });
  });

  it.each([
    [
      "a removed field",
      "event Deposited { account: Account id, note: Note, via: Channel }",
      "Deposited.amount: removed or renamed",
    ],
    [
      "a retyped field",
      "event Deposited { account: Account id, amount: long, note: Note, via: Channel }",
      "Deposited.amount: retyped from int to long",
    ],
    [
      "a required field added with no default",
      "event Deposited { account: Account id, amount: int, note: Note, via: Channel, ref: string }",
      "Deposited.ref: added, and neither optional nor defaulted",
    ],
  ])("refuses %s", async (_label, next, line) => {
    const message = await refusal(next);
    expect(message).toContain("changes stored events");
    expect(message).toContain(line);
  });

  it("is the gate's own code, a breaking-for-data refusal", async () => {
    await expect(
      record(
        await v1Chain(),
        model("event Deposited { account: Account id, note: Note, via: Channel }"),
        "drop-amount",
      ),
    ).rejects.toMatchObject({ code: "loom.migration-stored-event" });
  });

  it("refuses a change inside a value object and a removed enum value", async () => {
    const chain = await v1Chain();
    const vo = model(V1).replace("text: string }", "text: string, at: int }");
    await expect(record(chain, vo, "vo")).rejects.toThrow(
      "Deposited.note.at: added, and neither optional",
    );
    const narrowed = model(V1).replace("enum Channel { online, desk }", "enum Channel { online }");
    await expect(record(chain, narrowed, "enum")).rejects.toThrow(
      "Deposited.via: enum value desk removed",
    );
  });

  it("refuses an event that is no longer folded, and records it with the flag", async () => {
    const gone = model(V1, {
      extra: "event Other { account: Account id }",
      aggregate: "apply(e: Other) { balance := 0 }",
    });
    await expect(record(await v1Chain(), gone, "drop")).rejects.toThrow(
      "Deposited: no longer declared and applied",
    );
    await expect(record(await v1Chain(), gone, "drop", true)).resolves.toBeDefined();
  });

  it("refuses a renamed aggregate whose history no table step takes along", async () => {
    // No event names the aggregate, so only the stream's own name tells.
    const plain = "event Deposited { amount: int }";
    const chain = await record(EMPTY_CHAIN, model(plain), "initial");
    const renamed = model(plain).replace("aggregate Account", "aggregate Wallet");
    await expect(record(chain, renamed, "rename")).rejects.toMatchObject({
      code: "loom.migration-stored-event",
      message: expect.stringContaining("`Account -> <new name>`"),
    });
    const step = `${renamed}\nmigration "wallet" { Account -> Wallet }`;
    const next = await record(chain, step, "rename");
    expect(JSON.stringify(next.entries.at(-1))).toContain('"eventStreams":["Wallet"]');
    // Recorded, the step says nothing any more.
    await expect(record(next, step, "again")).resolves.toEqual(next);
  });

  it("does not judge a chain recorded before it kept the streams' names", async () => {
    const plain = "event Deposited { amount: int }";
    const chain = await record(EMPTY_CHAIN, model(plain), "initial");
    const old = JSON.parse(JSON.stringify(chain), (k, v) =>
      k === "eventStreams" ? undefined : v,
    ) as MigrationChain;
    const status = migrationStatus(await buildLoomModel(model(plain)), old);
    const ledger = status.modules.find((m) => m.module === "Ledger");
    expect(ledger).toMatchObject({ unrecordedSteps: 0, destructive: false });
  });

  it("records a compatible change with no migration file, then holds later ones to it", async () => {
    const added = `event Deposited { account: Account id, amount: int, note: Note, via: Channel, ref: string?, source: string = "web" }`;
    const before = await v1Chain();
    const status = migrationStatus(await buildLoomModel(model(added)), before);
    expect(status.modules.find((m) => m.module === "Ledger")).toMatchObject({
      unrecordedSteps: 1,
      destructive: false,
    });
    const chain = await record(before, model(added), "add-fields");
    expect(chain.entries.at(-1)).toMatchObject({ name: "AddFields", steps: [] });
    // No backend has DDL to render for it.
    expect(chainMigrations(chain).map((m) => m.name)).toEqual(
      chainMigrations(before).map((m) => m.name),
    );
    // The default is what the payloads written before the field read.
    await expect(
      record(chain, model(added.replace('= "web"', '= "desk"')), "change-default"),
    ).rejects.toThrow("Deposited.source: the default older payloads read changed");
    await expect(
      record(chain, model(added.replace(' = "web"', "")), "drop-default"),
    ).rejects.toThrow("Deposited.source: the default older payloads read is gone");
  });

  it("does not gate an event no log holds", async () => {
    const chain = await v1Chain();
    const published = model(V1, { extra: "published event Noted { a: int }" });
    const next = await record(chain, published, "add");
    await expect(
      record(next, published.replace("Noted { a: int }", "Noted { a: long }"), "retype"),
    ).resolves.toBeDefined();
  });
});

describe("an event field's default", () => {
  const codes = async (src: string) =>
    validateLoomModel(await buildLoomModel(src)).map((d) => d.code);
  const withDefault = (d: string, type = "string") =>
    `event Deposited { account: Account id, source: ${type} = ${d} }`;

  it("is refused on an event no log holds", async () => {
    expect(await codes(model(V1, { extra: "event Loose { a: int = 1 }" }))).toContain(
      "loom.event-default-unstored",
    );
  });

  it("must be a constant", async () => {
    expect(await codes(model(withDefault("now()", "datetime")))).toContain(
      "loom.event-default-not-constant",
    );
    expect(await codes(model(withDefault("desk", "Channel")))).not.toContain(
      "loom.event-default-not-constant",
    );
  });

  it("is refused on a frozen backend", async () => {
    expect(await codes(model(withDefault('"web"'), { platform: "dotnet" }))).toContain(
      "loom.target-frozen-unsupported",
    );
    expect(await codes(model(withDefault('"web"')))).not.toContain(
      "loom.target-frozen-unsupported",
    );
  });
});
