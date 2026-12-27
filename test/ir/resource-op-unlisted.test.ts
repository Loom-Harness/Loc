// A workflow or handler may use only the resources its deployable lists, and a
// listed resource something uses is not called unused.
import { describe, expect, it } from "vitest";
import { validate } from "../_helpers/versioned.js";

const model = (body: string, listed: string, extra = ""): string => `system S {
  subdomain Sub { context C has handlers { ${body} }
    context O has handlers { aggregate A has crud { name: string } } }
  api Api has routes(of: Sub)
  storage pg { type: postgres }
  storage out { type: smtp, config: { from: "a@b.test" } }
  storage blobs { type: s3, config: { bucket: "b" } }
  resource st { for: C, kind: state, use: pg }
  resource log { for: C, kind: eventLog, use: pg }
  resource mail { for: C, kind: mailer, use: out }
  resource files { for: C, kind: objectStore, use: blobs }
  deployable d { platform: node contexts: [C] dataSources: [${listed}] serves: Api port: 3000 }
  ${extra}
}`;

const raised = async (source: string, code: string): Promise<string[]> =>
  (await validate(source)).diagnostics.filter((d) => d.code === code).map((d) => d.message);

const NOTIFY = `workflow Notify { create(to: string) { mail.send(to, "Hi", "Hello")  mail.send(to, "Hi", "Again") } }`;
const UNLISTED = "loom.resource-op-unlisted";
const UNUSED = "loom.datasource-unused";

describe("a resource a body uses and its deployable does not list", () => {
  it("is refused once per deployable, naming the body, the resource and the list to add it to", async () => {
    const [message, ...rest] = await raised(model(NOTIFY, "st"), UNLISTED);
    expect(rest).toEqual([]);
    expect(message).toMatch(/Notify/);
    expect(message).toMatch(/Add 'mail' to the 'dataSources:' of 'd'/);
  });

  it("is refused in a handler, in a branch and beside a listed one", async () => {
    const handler = `command Go { to: string } commandHandler GoH(cmd: Go) { if cmd.to != "" { files.put("k", cmd.to) } mail.send(cmd.to, "a", "b") }`;
    const got = await raised(model(handler, "st, mail"), UNLISTED);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/'files'/);
  });

  it("is refused only on the deployable that leaves it out", async () => {
    const other = `deployable e { platform: node contexts: [C] dataSources: [st] port: 3001 }`;
    const got = await raised(model(NOTIFY, "st, mail", other), UNLISTED);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/'dataSources:' of 'e'/);
  });

  it("is accepted when listed", async () => {
    expect(await raised(model(NOTIFY, "st, mail"), UNLISTED)).toEqual([]);
  });
});

describe("loom.datasource-unused in a context with no aggregate", () => {
  const TICK = `event Tick { key: O.A id }`;

  it("does not call a mailer unused", async () => {
    const got = await raised(model(NOTIFY, "st, mail"), UNUSED);
    expect(got.filter((m) => m.includes("'mail'"))).toEqual([]);
    // Nothing is stored here, so the database binding is still reported.
    expect(got.filter((m) => m.includes("'st'"))).toHaveLength(1);
  });

  it("does not call the database of a workflow's instances or a fold's rows unused", async () => {
    const kept = `${TICK} workflow W { key: O.A id  n: int  create(e: Tick) by e.key { n := 1 } }`;
    const fold = `${TICK} projection P keyed by key { key: O.A id  n: int = 0  on(e: Tick) { n := n + 1 } }`;
    expect(await raised(model(kept, "st"), UNUSED)).toEqual([]);
    expect(await raised(model(fold, "st"), UNUSED)).toEqual([]);
  });

  it("does not call the resource that names the context's schema unused", async () => {
    const named = model(NOTIFY, "st, mail").replace(
      /(resource st \{[^}]*?)\s*\}/,
      '$1, schema: "zz" }',
    );
    expect(named).toContain('schema: "zz"');
    expect(await raised(named, UNUSED)).toEqual([]);
  });

  it("does not call the event log of an event-sourced workflow unused", async () => {
    const es = `${TICK} event Kept { key: O.A id } workflow W persistedAs: eventLog { key: O.A id  n: int  create(e: Tick) by e.key { emit Kept { key: e.key } } apply(k: Kept) { n := 1 } }`;
    const got = await raised(model(es, "st, log"), UNUSED);
    expect(got.filter((m) => m.includes("'log'"))).toEqual([]);
  });
});
