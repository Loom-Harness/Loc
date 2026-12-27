// Every aggregate mutation re-checks the caller's write scope, whatever loaded
// the row (`ir/util/write-scope-guards.ts`).  A command handler that
// mutates or deletes a row it holds — one `Repo.all(<criterion>)` returned, a
// find, a loop variable — re-loads it through the backend's write-scope load
// (the load the op route uses) before the mutation, inside one transaction, so
// a row outside `deny write` answers the op route's 404 and
// rolls the whole command back.  A row the body created is exempt.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { workflowCanAnswerNotFound } from "../../src/ir/types/loom-ir.js";
import { walkWorkflowStmtsDeep } from "../../src/ir/util/walk.js";
import {
  bodyWriteScopeGuards,
  writeScopeContext,
  writeScopeGuards,
} from "../../src/ir/util/write-scope-guards.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { parseValid } from "../_helpers/parse.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string, policy = "deny write on Ledger") => `
system F3 {
  user { id: guid  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Books has handlers {
      aggregate Ledger is tenantOwned has crud {
        label: string
        hits: int = 0
        operation touch() { hits := hits + 1 }
      }
      aggregate Tag is tenantOwned has crud {
        name: string
        operation rename(n: string) { name := n }
      }
      aggregate Org has crud { name: string }
      criterion AnyLedger of Ledger = hits >= 0
      criterion AnyTag of Tag = name != ""
      command TouchLedgers { }
      commandHandler TouchLedgers(cmd: TouchLedgers) {
          let rows = Ledger.all(AnyLedger, page: { offset: 0, limit: 50 })
          for l in rows { l.touch() }
      }
      command OpenLedger { label: string }
      commandHandler OpenLedger(cmd: OpenLedger) {
        let n = Ledger.create(label: cmd.label)
        n.touch()
      }
      command RenameTags { n: string }
      commandHandler RenameTags(cmd: RenameTags) {
          let rows = Tag.all(AnyTag, page: { offset: 0, limit: 50 })
          for t in rows { t.rename(cmd.n) }
      }
      command PurgeLedgers { }
      commandHandler PurgeLedgers(cmd: PurgeLedgers) {
          let rows = Ledger.all(AnyLedger, page: { offset: 0, limit: 50 })
          for l in rows { Ledger.remove(l) }
      }
      command TouchOne { lid: Ledger id }
      commandHandler TouchOne(cmd: TouchOne) {
        if let l = Ledger.find(cmd.lid) { l.touch() }
      }
      policy { ${policy} }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api BooksApi has routes(of: Core) {
    route POST "/ledgers/{lid}/touch-one" send Books.TouchOne
  }
  storage primary { type: postgres }
  resource booksState { for: Books, kind: state, use: primary }
  deployable d { platform: ${platformSource(platform)}  contexts: [Books]  dataSources: [booksState]  serves: BooksApi  port: 4000  auth: required tenant: user.tenantId }
}

language Domain { term Ledger { plural: Ledgers } term Tag { plural: Tags } term Org { plural: Orgs } }
`;

async function contextOf(platform: string, policy?: string) {
  const model = enrichLoomModel(lowerModel(await parseValid(system(platform, policy))));
  const ctx = model.systems[0]!.subdomains[0]!.contexts[0]!;
  return ctx;
}

function handlerOf(ctx: Awaited<ReturnType<typeof contextOf>>, name: string) {
  return (ctx.commandHandlers ?? []).find((h) => h.name === name)!;
}

function stmtsOf(stmts: readonly WorkflowStmtIR[]): WorkflowStmtIR[] {
  const out: WorkflowStmtIR[] = [];
  for (const s of stmts) walkWorkflowStmtsDeep(s, (n) => out.push(n));
  return out;
}

describe("write-scope guards — derived from the body's mutate / delete effects", () => {
  it("guards the loop variable a criterion read bound, once, before its mutation", async () => {
    const ctx = await contextOf("node");
    const wf = handlerOf(ctx, "TouchLedgers");
    const cx = writeScopeContext(wf.statements, ctx);
    const guarded = stmtsOf(wf.statements).flatMap((s) =>
      writeScopeGuards(s, cx).map((g) => ({ kind: s.kind, ...g })),
    );
    expect(guarded).toEqual([
      { kind: "op-call", name: "l", aggName: "Ledger", repoName: "Ledgers" },
    ]);
  });

  it("guards a row the body removes", async () => {
    const ctx = await contextOf("node");
    const wf = handlerOf(ctx, "PurgeLedgers");
    expect(bodyWriteScopeGuards(wf.statements, writeScopeContext(wf.statements, ctx))).toEqual([
      { name: "l", aggName: "Ledger", repoName: "Ledgers" },
    ]);
  });

  it("exempts a row the body created", async () => {
    const ctx = await contextOf("node");
    const wf = handlerOf(ctx, "OpenLedger");
    expect(bodyWriteScopeGuards(wf.statements, writeScopeContext(wf.statements, ctx))).toEqual([]);
  });

  it("guards nothing on an aggregate whose write scope is not narrowed", async () => {
    const ctx = await contextOf("node");
    const wf = handlerOf(ctx, "RenameTags");
    expect(bodyWriteScopeGuards(wf.statements, writeScopeContext(wf.statements, ctx))).toEqual([]);
  });

  it("guards the `if let` binding a command handler mutates", async () => {
    const ctx = await contextOf("node");
    const h = (ctx.commandHandlers ?? []).find((x) => x.name === "TouchOne")!;
    expect(bodyWriteScopeGuards(h.statements, writeScopeContext(h.statements, ctx))).toEqual([
      { name: "l", aggName: "Ledger", repoName: "Ledgers" },
    ]);
  });

  it("the re-check is a not-found producer, so the handler's route declares the 404", async () => {
    const ctx = await contextOf("node");
    const wf = handlerOf(ctx, "TouchLedgers");
    expect(workflowCanAnswerNotFound(wf)).toBe(false);
    expect(workflowCanAnswerNotFound(wf, ctx)).toBe(true);
  });

  // `deny write` is the one narrowing write scope (D-TENANCY-FLAT): the
  // `local` floor reads and writes the same rows, so it adds no re-check.
  it("`allow local` does not narrow the write scope, so it guards nothing", async () => {
    const ctx = await contextOf("node", "allow local on Ledger");
    const wf = handlerOf(ctx, "TouchLedgers");
    expect(bodyWriteScopeGuards(wf.statements, writeScopeContext(wf.statements, ctx))).toEqual([]);
  });
});

/** The text of the first generated file whose path ends with `suffix`. */
async function fileEnding(platform: string, suffix: string): Promise<string> {
  for (const [p, body] of await generateSystemFiles(system(platform))) {
    if (p.endsWith(suffix)) return body;
  }
  throw new Error(`no ${platform} file ending ${suffix}`);
}

/** `guard` appears, and appears before `mutation`. */
function guardsBefore(text: string, guard: string, mutation: string): boolean {
  const g = text.indexOf(guard);
  const m = text.indexOf(mutation);
  expect(g, `missing guard ${guard}`).toBeGreaterThanOrEqual(0);
  expect(m, `missing mutation ${mutation}`).toBeGreaterThan(g);
  return m > g && g >= 0;
}

describe("node (Hono)", () => {
  it("the gated act re-checks, on the `work` of the handler's transaction", async () => {
    const h = await fileEnding("node", "books/dispatch.ts");
    expect(
      guardsBefore(h, "await work.transaction(async (work) => {", "await touchLedger(work, l"),
    ).toBe(true);
    const gates = await fileEnding("node", "ledger.gates.ts");
    expect(
      guardsBefore(
        gates,
        'await mayWrite(work, ledger, "touchLedger"',
        'change(ledger, "touchLedger"',
      ),
    ).toBe(true);
  });
});

describe("python", () => {
  it("a command handler re-checks", async () => {
    expect(
      guardsBefore(
        await fileEnding("python", "application/touch_one.py"),
        "await ledgers.get_by_id_for_write(l.id)",
        "l.touch()",
      ),
    ).toBe(true);
  });
});

describe("java", () => {
  it("a command handler re-checks", async () => {
    expect(
      guardsBefore(
        await fileEnding("java", "/TouchOneHandler.java"),
        "ledgerRepository.getById(l.id());",
        "l.touch();",
      ),
    ).toBe(true);
  });
});
