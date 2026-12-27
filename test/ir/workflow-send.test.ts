// Workflow `send` (D-WORKFLOW-STEPS): the grammar, the printer, the lowering,
// the plan facts (`sendDelivery`, `sendStores`, `sendPrincipal`) and the
// validators, plus the refusal of `step` / `undo` / `final`
// (`loom.workflow-steps-later-version`).

import { AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import {
  keepsSendResults,
  sendDelivery,
  sendPrincipal,
  sendStores,
  sendsIn,
} from "../../src/ir/plan/index.js";
import type { WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { isSendStmt } from "../../src/language/generated/ast.js";
import { printStmt } from "../../src/language/print/print-stmt.js";
import { diagText } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";
import { theSystem } from "../_helpers/system-view.js";
import { platformSource } from "../fixtures/corpus/backends.js";

/** A two-context system: `Ordering` sends to its own handlers and to
 *  `Billing`'s.  `billingHost` decides where Billing is hosted. */
const model = (
  body: string,
  opts: {
    billingHost?: "api" | "billing";
    header?: string;
    platform?: string;
    /** Billing keeps its state on a storage of its own (another database). */
    billingStorage?: boolean;
  } = {},
) => `
system S {
  subdomain M {
    context Ordering {
      command Reserve { qty: int }
      command Release { qty: int, note: string? }
      command Audit { qty: int }
      query Stock { sku: string }
      error OutOfStock { left: int }
      payload Reserved { left: int }
      commandHandler ReserveHandler(cmd: Reserve): Reserved or OutOfStock {
        return Reserved { left: cmd.qty }
      }
      commandHandler ReleaseHandler(cmd: Release) { }
      commandHandler AuditOne(cmd: Audit) { }
      // A second catcher for 'Audit' — the several-handlers arm below reads
      // it; every body therefore also raises loom.handler-duplicate.
      commandHandler AuditTwo(cmd: Audit) { }
      queryHandler StockHandler(q: Stock): int { return 1 }
      workflow Place${opts.header ?? " transactional: default"} {
        n: int
        create(qty: int) {
${body}
        }
      }
    }
    context Billing {
      command Charge { amount: int }
      commandHandler ChargeHandler(cmd: Charge) { }
    }
  }
  storage pg { type: postgres }
${opts.billingStorage ? "  storage ledger { type: postgres }" : ""}
  resource os { for: Ordering, kind: state, use: pg }
  resource bs { for: Billing, kind: state, use: ${opts.billingStorage ? "ledger" : "pg"} }
  deployable api { platform: ${platformSource(opts.platform ?? "node")}, contexts: [Ordering${opts.billingHost === "billing" ? "" : ", Billing"}], dataSources: [os${opts.billingHost === "billing" ? "" : ", bs"}], port: 3000, serves: none }
${opts.billingHost === "billing" ? "  deployable billing { platform: node, contexts: [Billing], dataSources: [bs], port: 3001, serves: none }" : ""}
}`;

async function load(body: string, opts?: Parameters<typeof model>[1]) {
  const parsed = await parseString(model(body, opts));
  const loom = enrichLoomModel(lowerModel(parsed.model));
  const sys = theSystem(loom);
  const ordering = sys.subdomains[0]!.contexts.find((c) => c.name === "Ordering")!;
  const wf = ordering.workflows[0]!;
  const ir = validateLoomModel(loom);
  return { parsed, loom, sys, ordering, wf, body: wf.creates[0]!.statements, ir };
}

const LONE = `          send Release { qty: qty }`;
const BLOCK = `          let r = send Reserve { qty: qty }
          match r {
            Reserved x => {}
            OutOfStock e => { notFound }
          }`;

describe("grammar and printer", () => {
  it("parses a bound send and a qualified send, and prints them back", async () => {
    const { parsed } = await load(`${BLOCK}\n          send Billing.Charge { amount: qty }`);
    expect(parsed.errors.filter((e) => e.includes("Expecting"))).toEqual([]);
    const sends: string[] = [];
    for (const n of AstUtils.streamAllContents(parsed.model))
      if (isSendStmt(n)) sends.push(printStmt(n));
    expect(sends).toEqual(["send Billing.Charge { amount: qty }"]);
  });

  it("keeps `step`, `undo` and `final` usable as names", async () => {
    const parsed = await parseString(`
system S { subdomain M { context C {
  aggregate A is optimisticallyConcurrent, has crud {
    step: int
    final: bool
    operation undo(final: int) { step := final }
  }
} } }`);
    expect(parsed.errors).toEqual([]);
  });
});

describe("workflow steps", () => {
  // `step`, `undo` and `final` are one statement: each spelling is refused at
  // the author's keyword with the later-version code.
  const refused = async (body: string) =>
    (await load(body)).parsed.diagnostics.filter(
      (d) => d.code === "loom.workflow-steps-later-version",
    );

  it("refuses a bare step block", async () => {
    expect(await refused(`          step reserve { send Release { qty: qty } }`)).toHaveLength(1);
  });

  it("refuses a step with undo", async () => {
    expect(
      await refused(
        `          step reserve { send Release { qty: qty } } undo { send Release { qty: 0 } }`,
      ),
    ).toHaveLength(1);
  });

  it("refuses a final step", async () => {
    expect(
      await refused(`          step reserve { send Release { qty: qty } } final`),
    ).toHaveLength(1);
  });

  it("points at the reaction pattern", async () => {
    const [d] = await refused(`          step reserve { send Release { qty: qty } }`);
    expect(d && diagText(d)).toContain("later language version");
    expect(d && diagText(d)).toContain("on(e: E) by key");
  });
});

describe("lowering", () => {
  it("lowers a bound send with the handler's result", async () => {
    const { body } = await load(BLOCK);
    const send = body[0] as Extract<WorkflowStmtIR, { kind: "send" }>;
    expect(send).toMatchObject({ kind: "send", context: "Ordering", record: "Reserve" });
    expect(send.result?.name).toBe("r");
    expect(send.result?.errorVariants).toEqual(["OutOfStock"]);
  });

  it("resolves a qualified record in its own context", async () => {
    const { body } = await load(`          send Billing.Charge { amount: qty }`);
    expect(body[0]).toMatchObject({ kind: "send", context: "Billing", record: "Charge" });
  });
});

describe("plan facts", () => {
  it("sendDelivery: now on the deployable's storage; outbox from another deployable", async () => {
    const one = await load(`          send Billing.Charge { amount: qty }`);
    const [s1] = sendsIn(one.body);
    const api = one.sys.deployables.find((d) => d.name === "api")!;
    expect(sendDelivery(s1!, one.ordering, api, one.sys)).toEqual({ kind: "now", storage: "pg" });
    const remote = await load(`          send Billing.Charge { amount: qty }`, {
      billingHost: "billing",
    });
    const [s2] = sendsIn(remote.body);
    const api2 = remote.sys.deployables.find((d) => d.name === "api")!;
    expect(sendDelivery(s2!, remote.ordering, api2, remote.sys)).toEqual({
      kind: "outbox",
      reason: "other-deployable",
    });
  });

  it("sendStores: every reached storage with its reasons", async () => {
    const { body, sys, ordering } = await load(`${BLOCK}\n${LONE}`);
    const api = sys.deployables.find((d) => d.name === "api")!;
    const stores = sendStores(sendsIn(body), ordering, api, sys, true);
    expect([...stores.keys()]).toEqual(["pg"]);
    expect(stores.get("pg")!.map((r) => [r.kind, r.via, r.resource])).toEqual([
      ["own-state", "Ordering", "os"],
      ["send", "Ordering.Reserve", "os"],
      ["send", "Ordering.Release", "os"],
    ]);
  });

  it("sendPrincipal: the caller for a command body, the system for a reaction", () => {
    expect(sendPrincipal({ reaction: false })).toBe("caller");
    expect(sendPrincipal({ reaction: true })).toBe("system");
  });
});

describe("validators", () => {
  const codesFor = async (body: string, opts?: Parameters<typeof model>[1]) =>
    (await load(body, opts)).ir;

  it("accepts a well-formed body on every backend", async () => {
    for (const platform of ["node", "dotnet", "java", "python", "elixir"]) {
      const ok = (await codesFor(BLOCK, { platform })).filter((d) => d.severity === "error");
      expect(ok.map((d) => d.code)).toEqual(["loom.handler-duplicate"]);
    }
  });

  it("refuses an unknown record, an unknown field and a missing field", async () => {
    const diags = await codesFor(
      `          send Nope { }\n          send Reserve { qty: 1, extra: 2 }\n          send Reserve { }`,
    );
    const msgs = diags.filter((d) => d.code === "loom.workflow-send-record").map((d) => d.message);
    expect(msgs).toHaveLength(3);
    expect(msgs[0]).toContain("declares no `command` or `query` record 'Nope'");
    expect(msgs[1]).toContain("sets 'extra'");
    expect(msgs[2]).toContain("leaves out 'qty'");
  });

  it("refuses a record caught by several handlers, and a bound send of a handler without a result", async () => {
    const diags = await codesFor(
      `          send Audit { qty: 1 }\n          let x = send Release { qty: 1 }`,
    );
    const msgs = diags.filter((d) => d.code === "loom.workflow-send-handler").map((d) => d.message);
    expect(msgs).toHaveLength(2);
    expect(msgs[0]).toContain("'AuditOne', 'AuditTwo' all catch 'Audit'");
    expect(msgs[1]).toContain("handler 'ReleaseHandler' declares none");
  });

  it("refuses an unmatched value-or-error result", async () => {
    const diags = await codesFor(`          let r = send Reserve { qty: 1 }`);
    const hits = diags.filter((d) => d.code === "loom.workflow-send-result-unmatched");
    expect(hits).toHaveLength(1);
    expect(hits[0]!.message).toContain("can answer 'OutOfStock'");
  });

  it("asks no keyword of a create that sends a command", async () => {
    const diags = await codesFor(LONE, { header: "" });
    expect(diags.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(
      (await codesFor(LONE, { header: " transactional: default" }))
        .filter((d) => d.severity === "error")
        .map((d) => d.code),
    );
  });

  it("accepts a send inside a branch", async () => {
    const diags = await codesFor(
      `          if qty > 1 {\n            let y = qty + 1\n            send Release { qty: y }\n          }\n          send Release { qty: 1 }`,
    );
    const errors = diags.filter((d) => d.severity === "error").map((d) => d.code);
    expect(errors).toEqual(["loom.handler-duplicate"]);
  });

  it("refuses a send to another deployable: in a transactional body it cannot join, in any other it needs the outbox", async () => {
    const held = await codesFor(`          send Billing.Charge { amount: 1 }`, {
      billingHost: "billing",
    });
    expect(held.map((d) => d.code)).toContain("loom.workflow-step-cross-storage");
    expect(held.map((d) => d.code)).not.toContain("loom.workflow-send-outbox-unsupported");
    const alone = await codesFor(`          send Billing.Charge { amount: 1 }`, {
      billingHost: "billing",
      header: "",
    });
    const hit = alone.find((d) => d.code === "loom.workflow-send-outbox-unsupported");
    expect(hit?.message).toContain("'api' does not host context 'Billing'");
    // Ruling 783: the text points at the two ways between deployables.
    expect(hit?.message).toContain("through its api");
    expect(hit?.message).toContain("an event it listens to");
  });

  it("a send to another database of the deployable runs by itself, with a hint; a transactional body refuses it", async () => {
    const alone = await load(`          send Billing.Charge { amount: 1 }`, {
      billingStorage: true,
      header: "",
    });
    const send = alone.wf.creates[0]!.statements[0] as Extract<WorkflowStmtIR, { kind: "send" }>;
    const api = alone.sys.deployables.find((d) => d.name === "api")!;
    expect(sendDelivery(send, alone.ordering, api, alone.sys)).toEqual({
      kind: "own-database",
      database: "api_ledger",
      storage: "ledger",
      senderStorage: "pg",
    });
    expect(keepsSendResults(api, alone.sys)).toBe(true);
    expect(alone.ir.filter((d) => d.severity === "error").map((d) => d.code)).toEqual([
      "loom.handler-duplicate",
    ]);
    const hint = alone.ir.find((d) => d.code === "loom.effect-in-transaction");
    expect(hint?.message).toContain("commits in database 'api_ledger' by itself");

    const transactional = await codesFor(`          send Billing.Charge { amount: 1 }`, {
      billingStorage: true,
      header: " transactional: default",
    });
    expect(transactional.map((d) => d.code)).toContain("loom.workflow-step-cross-storage");
    expect(transactional.map((d) => d.code)).not.toContain("loom.effect-in-transaction");
    // The effect-keyed send renders on drizzle only.
    const mikro = await codesFor(`          send Billing.Charge { amount: 1 }`, {
      billingStorage: true,
      header: "",
      platform: "node { persistence: mikroorm }",
    });
    expect(
      mikro.find((d) => d.code === "loom.datasource-several-databases-unsupported")?.message,
    ).toContain("renders on `persistence: drizzle` only");

    const shared = await load(`          send Billing.Charge { amount: 1 }`);
    const sharedApi = shared.sys.deployables.find((d) => d.name === "api")!;
    expect(keepsSendResults(sharedApi, shared.sys)).toBe(false);
  });

  it("starts a workflow on the reference backend, refuses it on a frozen one, and refuses a paged query", async () => {
    const src = (platform: string) =>
      model(`          send StartChild { qty: qty }\n          send Page { n: qty }`, {
        platform,
      }).replace(
        "commandHandler ReleaseHandler(cmd: Release) { }",
        [
          "commandHandler ReleaseHandler(cmd: Release) { }",
          "      command StartChild { qty: int }",
          "      workflow Child { create(c: StartChild) { } }",
          "      aggregate Item has crud { n: int }",
          "     ",
          "      query Page { n: int }",
          "      queryHandler PageHandler(q: Page): Item paged {",
          "        let r = Item.all()",
          "        return r",
          "      }",
        ].join("\n"),
      );
    const check = async (platform: string) =>
      validateLoomModel(enrichLoomModel(lowerModel((await parseString(src(platform))).model)));
    const node = await check("node");
    expect(node.filter((d) => d.code === "loom.target-frozen-unsupported")).toEqual([]);
    expect(
      node.filter((d) => d.code === "loom.workflow-send-handler").map((d) => d.message),
    ).toEqual([expect.stringContaining("handler 'PageHandler' answers a `paged` envelope")]);
    const frozen = await check("dotnet");
    expect(
      frozen.filter((d) => d.code === "loom.target-frozen-unsupported").map((d) => d.message),
    ).toEqual([expect.stringContaining("`send StartChild` starts 'Child'")]);
  });

  it("binds a start's answer: the create's result, else the instance id, else nothing", async () => {
    const withChild = (child: string, send: string) =>
      model(send).replace(
        "commandHandler ReleaseHandler(cmd: Release) { }",
        [
          "commandHandler ReleaseHandler(cmd: Release) { }",
          "      command StartChild { qty: int }",
          child,
        ].join("\n"),
      );
    const codes = async (src: string) =>
      validateLoomModel(enrichLoomModel(lowerModel((await parseString(src)).model)))
        .filter((d) => d.code === "loom.workflow-send-handler")
        .map((d) => d.message);
    // The create's declared result.
    expect(
      await codes(
        withChild(
          "      workflow Child { create(c: StartChild): int { return c.qty } }",
          "          let n = send StartChild { qty: qty }\n          send Release { qty: n }",
        ),
      ),
    ).toEqual([]);
    // No result and no instance: nothing to bind.
    expect(
      await codes(
        withChild(
          "      workflow Child { create(c: StartChild) { } }",
          "          let n = send StartChild { qty: qty }",
        ),
      ),
    ).toEqual([expect.stringContaining("starting workflow 'Child' answers none")]);
  });

  it("refuses a send in a handler body and in an operation body", async () => {
    const src = model(LONE).replace(
      "commandHandler ReleaseHandler(cmd: Release) { }",
      "commandHandler ReleaseHandler(cmd: Release) { send Audit { qty: 1 } }",
    );
    const handler = {
      ir: validateLoomModel(enrichLoomModel(lowerModel((await parseString(src)).model))),
    };
    expect(
      handler.ir.filter((d) => d.code === "loom.workflow-send-placement").map((d) => d.message),
    ).toEqual([expect.stringContaining("handler 'ReleaseHandler': `send Audit`")]);
    const op = await parseString(`
system S { subdomain M { context C {
  command Go { n: int }
  commandHandler GoHandler(cmd: Go) { }
  aggregate A is optimisticallyConcurrent, has crud { n: int  operation bump() { send Go { n: 1 } } }
} } }`);
    expect(op.errors.join("\n")).toContain("a `send` sits in operation 'bump'");
  });

  it("refuses a `let`-bound send of a query outside a workflow and a handler", async () => {
    const { errors } = await parseString(`
system S { subdomain M { context C {
  query CountIt { n: int }
  queryHandler CountIt(q: CountIt): int { return q.n }
  aggregate A has crud {
    n: int
    operation bump() { let c = send CountIt { n: 1 }  n := c }
    function twice(): int { let c = send CountIt { n: 2 }  return c }
  }
  domainService Counting { operation run(): int { let c = send CountIt { n: 3 }  return c } }
} } }`);
    const sits = errors.filter((e) => e.includes("a `send` sits in"));
    expect(sits).toEqual([
      expect.stringContaining("operation 'bump'"),
      expect.stringContaining("function 'twice'"),
      expect.stringContaining("domain-service operation 'run'"),
    ]);
  });
});
