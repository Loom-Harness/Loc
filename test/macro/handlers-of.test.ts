// `has handlers(of: Order)`: the records and handlers of one aggregate, workflow or
// projection.  `unfold` opens `has handlers` into one such call per declaration.

import { describe, expect, it } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { quickfix, unfoldMacro } from "../../src/api/refactor.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { parseString } from "../_helpers/parse.js";
import { inAnyOrder } from "../_helpers/written-handlers.js";

const ALL = ["Task", "Memo", "Ship", "TaskTotals", "MemoTotals", "AuditEntry"];
const calls = (names: readonly string[]): string =>
  names.map((name) => `handlers(of: ${name})`).join(", ");

/** A context with every kind of declaration that has handlers: aggregates with
 *  operations (one of two words, which is named without its aggregate), a gate and a
 *  history, a workflow with instances, projections a macro
 *  writes, and the built-in audit store. */
const shop = (header: string, more = "", beside = ""): string => `
system Shop {
  user { id: string  desk: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    context Ordering has ${header} {
      policy { read AuditEntry requires currentUser.desk == "north" }
      aggregate Task has crud {
        title: string
        total: int
        contains lines: Line[]
        entity Line { qty: int }
        operation finish(note: string) when total > 0 { title := note }
        operation closeNow() { total := 0 }
      }
      aggregate Memo is changeAudited, has crud { text: string }
      workflow Ship {
        task: Task id
        create(t: Task id) { task := t }
      }
      workflow Tidy { create(t: Task id) { let x = 1 } }
      ${more}
    }
    ${beside}
  }
  api CoreApi has routes(of: Core)
  ui Web has pages(of: [CoreApi]), home { }
  storage primary { type: postgres }
  resource workState { for: Ordering, kind: state, use: primary }
  deployable api { platform: node, contexts: [Ordering], resources: [workState], serves: CoreApi, port: 3000, auth: required }
  deployable web { platform: web, targets: api, ui: Web { CoreApi: api }, port: 3001, design: shadcn, auth: ui }
}
language Domain { term Task { plural: Tasks }  term Memo { plural: Memos }  term Bill { plural: Bills } }
`;

async function unfold(source: string, macro: string): Promise<string> {
  const r = await unfoldMacro(source, macro, "Ordering");
  if (!("edits" in r)) throw new Error(JSON.stringify(r));
  return TextDocument.applyEdits(TextDocument.create("m.ddd", "ddd", 0, source), [...r.edits]);
}

const app = async (source: string) => inAnyOrder(await generateSystemFiles(source));

const errorsOf = async (source: string): Promise<string[]> =>
  (await parseString(source)).diagnostics
    .filter((d) => d.severity === 1)
    .map((d) => `${(d.data as { code?: string } | undefined)?.code ?? d.code}: ${d.message}`);

describe("`has handlers` opens one level at a time", () => {
  it("into a call per declaration, then into that one's records and handlers", async () => {
    const whole = shop("dashboard, handlers");
    const opened = await unfold(whole, "handlers");
    expect(opened).toBe(shop(`dashboard, ${calls(ALL)}`));
    const same = await app(whole);
    expect(await app(opened)).toEqual(same);

    const task = await unfold(opened, "handlers(of: Task)");
    expect(task).toContain(`has dashboard, ${calls(ALL.slice(1))} {`);
    for (const written of [
      "command FinishTask",
      "command CloseNow {",
      "queryHandler CanFinishTask",
      "LineResponse",
    ])
      expect(task).toContain(written);
    expect(task).not.toMatch(/MemoResponse|ShipInstance|ListTaskTotals/);
    expect(await app(task)).toEqual(same);
  }, 120_000);

  it.each([
    ["Memo", "queryHandler GetMemoHistory"],
    ["Ship", "queryHandler ListShipInstances"],
    ["TaskTotals", "queryHandler GetTaskTotals"],
    ["AuditEntry", "queryHandler ListOrderingAuditEntries"],
  ])(
    "writes what belongs to %s, and only that",
    async (name, handler) => {
      const source = shop(`dashboard, ${calls(ALL)}`);
      const written = await unfold(source, `handlers(of: ${name})`);
      expect(written).toContain(handler);
      expect(written).not.toContain("command FinishTask");
      expect(await app(written)).toEqual(await app(source));
    },
    120_000,
  );
});

describe("a declaration the header does not name", () => {
  const BILL = "aggregate Bill has crud { sum: int }";

  it("gets no handlers, which a hosted context is told by name", async () => {
    const source = shop(`dashboard, ${calls([...ALL])}`, BILL);
    const errors = (await errorsOf(source)).filter((e) => e.includes("hosted-context"));
    expect(errors).toEqual([expect.stringContaining("Add `handlers(of: Bill)` to it")]);
    const fix = await quickfix(source, "loom.hosted-context-without-records");
    if (!("patches" in fix) && !("edits" in fix)) throw new Error(JSON.stringify(fix));
    expect(JSON.stringify(fix)).toContain(`${calls(ALL)}, handlers(of: Bill)`);
  });
});

describe("what `has routes` routes for a declaration the header leaves out", () => {
  it.each(["Ship", "TaskTotals", "AuditEntry", "Memo"])("%s is named, once", async (name) => {
    const source = shop(`dashboard, ${calls(ALL.filter((n) => n !== name))}`);
    const errors = (await errorsOf(source)).filter((e) => e.startsWith("loom.route-send-record"));
    expect(errors).toEqual([expect.stringContaining(`Add \`handlers(of: ${name})\` to it`)]);
    expect(await errorsOf(shop(`dashboard, ${calls(ALL)}`))).toEqual([]);
  });
});

describe("a built-in aggregate", () => {
  it.each([
    'getHandler(of: AuditEntry, key: "targetId")',
    "disclosuresHandler(of: AuditEntry)",
  ])("is no argument of `%s`", async (call) => {
    const errors = await errorsOf(shop(`dashboard, handlers, ${call}`));
    expect(errors).toEqual([expect.stringContaining("loom.macro-arg-unresolved-ref: ")]);
    expect(errors[0]).toContain("'AuditEntry'");
  });
});

describe("`handlers(of:)` is refused, once", () => {
  const OTHER = "context Notes has handlers { aggregate Bill has crud { sum: int } }";
  it.each([
    ["beside `handlers`", "handlers, handlers(of: Task)", "writes the handlers of 'Task' already"],
    [
      "twice for one declaration",
      `${calls(ALL.filter((n) => !n.endsWith("Totals")))}, handlers(of: Task)`,
      "more than once",
    ],
    [
      "for another context's aggregate",
      `${calls(ALL.filter((n) => !n.endsWith("Totals")))}, handlers(of: Bill)`,
      "'Bill' is not declared in context 'Ordering'",
    ],
    [
      "for a workflow without instances",
      `${calls(ALL.filter((n) => !n.endsWith("Totals")))}, handlers(of: Tidy)`,
      "`handlers(of: Tidy)` writes nothing",
    ],
  ])("%s", async (_what, header, message) => {
    const errors = (await errorsOf(shop(header, "", OTHER))).filter((e) =>
      e.startsWith("loom.scaffold-handlers-of"),
    );
    expect(errors).toEqual([expect.stringContaining(message)]);
  });

  it("a name the author holds is refused by the call that would write it", async () => {
    const taken = "query GetTaskById { id: Task id }";
    const errors = await errorsOf(shop(`dashboard, ${calls(ALL)}`, taken));
    expect(errors.filter((e) => e.startsWith("loom.scaffold-name-taken"))).toHaveLength(1);
    const without = shop(`dashboard, ${calls(ALL.slice(1))}`, taken);
    expect((await errorsOf(without)).filter((e) => e.includes("name-taken"))).toEqual([]);
  });
});
