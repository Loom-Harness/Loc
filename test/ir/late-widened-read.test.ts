// `loom.ignoring-read-after-write` (`plan/late-widened-reads.ts`): a read with
// `ignoring tenantOwned` comes before its transaction's first write.  Each row is
// one body, legal or refused.  A refusal is an absence claim, so no booted tier
// carries it; the legal order runs in `test/fixtures/corpus/cross-tenant-write.ddd`.

import { describe, expect, it } from "vitest";
import { irDiagnosticSourceRef } from "../../src/ir/validate/checks/diagnostic.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { buildLoomModelUnchecked } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const WIDE = "Job.all(ByCode(c)) ignoring tenantOwned";

/** `handler` and `workflow` are the bodies under test; the rest is what they call. */
const model = (p: {
  handler?: string;
  workflow?: string;
  reactor?: string;
  answer?: string;
  operation?: string;
  split?: boolean;
}) => `
language Domain { term Job { plural: Jobs } term Org { plural: Orgs } term Tally { plural: Tallies } }
system S {
  user { id: string  tenantId: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Sub {
    tenancy using Org
    context Dir has handlers { aggregate Org is optimisticallyConcurrent { name: string } }
    context C has handlers {
      aggregate Job is tenantOwned, optimisticallyConcurrent {
        code: string
        create(code: string) { code := code }
        operation close() { code := "closed" }
        operation rename(c: string): int { code := c  return 1 }
        ${p.operation ?? ""}
        destroy { }
      }
      criterion ByCode(c: string) of Job = this.code == c
      domainService Stats {
        operation all(c: string): int { let xs = ${WIDE}  return xs.count }
        operation deep(c: string): int { return Stats.all(c) }
        operation mine(c: string): int { let xs = Job.all(ByCode(c))  return xs.count }
      }
      projection JobCount { jobs: int  from Job as j ignoring tenantOwned  select jobs = count }
      event JobSeen is tenantOwned { job: Job id }
      published command Add { c: string }
      commandHandler Add(cmd: Add) { let j = Job.create(code: cmd.c) }
      command Look { c: string }
      commandHandler Look(cmd: Look) { let c = cmd.c  let js = ${WIDE} }
      command LookThenAdd { c: string }
      commandHandler LookThenAdd(cmd: LookThenAdd) {
        let c = cmd.c  let js = ${WIDE}  let j = Job.create(code: c)
      }
      query Totals { c: string }
      queryHandler Totals(q: Totals): JobCount { let n = JobCount.get()  return n }
      command H { c: string  id: Job id }
      commandHandler H(cmd: H): int {
        let c = cmd.c
        ${p.handler ?? ""}
        return ${p.answer ?? 1}
      }
      workflow W {
        create(c: string) { ${p.workflow ?? ""} }
      }
      workflow Twice {
        create(c: string) { send Look { c: c } }
      }
      workflow R {
        job: Job id
        create(e: JobSeen) by e.job { let c = "x"  ${p.reactor ?? ""} }
      }
    }
    context Far has handlers {
      aggregate Tally is optimisticallyConcurrent { n: int  create(n: int) { n := n } }
      published command Count { n: int }
      commandHandler Count(cmd: Count) { let t = Tally.create(n: cmd.n) }
      workflow Relay { create(c: string) { send C.Add { c: c } } }
    }
  }
  storage primary { type: postgres }
  storage second { type: postgres }
  resource dir { for: Dir, kind: state, use: primary }
  resource jobs { for: C, kind: state, use: primary }
  resource far { for: Far, kind: state, use: ${p.split ? "second" : "primary"} }
  deployable d {
    platform: node  contexts: [Dir, C, Far]  dataSources: [dir, jobs, far]  port: 3000
    auth: required  tenant: user.tenantId  serves: none
  }
}`;

const CODE = "loom.ignoring-read-after-write";

/** Every error of the model: a legal body has none. */
async function messages(p: Parameters<typeof model>[0]): Promise<string[]> {
  const src = model(p);
  const { errors } = await parseString(src, { validate: true });
  const loom = await buildLoomModelUnchecked(src, "the refused order is this test's subject");
  const found = validateLoomModel(loom).filter((d) => d.severity === "error");
  return [...errors, ...found.map((d) => (d.code === CODE ? d.message : `${d.code} ${d.message}`))];
}

const READ = `let js = ${WIDE}`;

describe(CODE, () => {
  it.each<[string, Parameters<typeof model>[0], string]>([
    ["a create", { handler: `let j = Job.create(code: c)  ${READ}` }, "Job.create(…)"],
    ["an operation", { handler: `let j = Job.get(cmd.id)  j.close()  ${READ}` }, "Job.close()"],
    [
      "an operation whose answer is kept",
      { handler: `let j = Job.get(cmd.id)  let n = j.rename(c)  ${READ}` },
      "Job.rename()",
    ],
    ["a removal", { handler: `let j = Job.get(cmd.id)  Job.remove(j)  ${READ}` }, "Job.remove(…)"],
    [
      "a create in one branch",
      { handler: `if c == "a" { let j = Job.create(code: c) }  ${READ}` },
      "Job.create(…)",
    ],
    [
      "a create in a tenant block",
      { handler: `with currentTenant = c { let j = Job.create(code: c) }  ${READ}` },
      "Job.create(…)",
    ],
    ["a send", { workflow: `send Add { c: c }  ${READ}` }, "send Add"],
    ["a send, in a reaction", { reactor: `send Add { c: c }  ${READ}` }, "send Add"],
  ])("refuses the read after %s", async (_name, body, after) => {
    const [message, ...more] = await messages(body);
    expect(message).toContain(`('${after}') when it reads 'Job'`);
    expect(more).toEqual([]);
  });

  it.each<[string, Parameters<typeof model>[0], string]>([
    ["a service", { handler: "let j = Job.create(code: c)  let n = Stats.all(c)" }, "Stats.all"],
    [
      "a service called as a statement",
      { handler: "let j = Job.create(code: c)  Stats.all(c)" },
      "Stats.all",
    ],
    [
      "a service of a service",
      { handler: "let j = Job.create(code: c)  let n = Stats.deep(c)" },
      "Stats.deep → Stats.all",
    ],
    [
      "a sent handler two deep",
      { workflow: "send Add { c: c }  send StartTwice { c: c }" },
      "send StartTwice → send Look",
    ],
    ["a sent handler", { workflow: "send Add { c: c }  send Look { c: c }" }, "send Look"],
    [
      "a sent handler, in a reaction",
      { reactor: "send Add { c: c }  send Look { c: c }" },
      "send Look",
    ],
  ])("refuses a write, then %s that reads", async (_name, body, via) => {
    const [message, ...more] = await messages(body);
    expect(message).toContain(`'${via}' reads 'Job'`);
    expect(more).toEqual([]);
  });

  it.each<[string, Parameters<typeof model>[0]]>([
    ["reads", { handler: `for x in Job.all(ByCode(c)) { ${READ}  x.close() }` }],
    [
      "sends one handler that does both",
      { workflow: "for x in Job.all(ByCode(c)) { send LookThenAdd { c: c } }" },
    ],
  ])("refuses a loop whose second round %s after the first wrote", async (_name, body) => {
    const [message, ...more] = await messages(body);
    expect(message).toContain("A second round of the loop");
    expect(more).toEqual([]);
  });

  it("refuses a projection over the widened rows and an `if let` over one", async () => {
    const add = "let j = Job.create(code: c)";
    const totals = "let n = send Totals { c: c }";
    expect(await messages({ workflow: `send Add { c: c }  ${totals}` })).toEqual([
      expect.stringContaining("'send Totals' reads 'Job'"),
    ]);
    const one = "if let x = Job.find(ByCode(c)) ignoring * { }";
    expect(await messages({ handler: `${add}  ${one}` })).toHaveLength(1);
  });

  it.each<[string, Parameters<typeof model>[0]]>([
    ["the read first", { handler: `${READ}  let j = Job.create(code: c)` }],
    ["a service's read first", { handler: "let n = Stats.deep(c)  let j = Job.create(code: c)" }],
    ["a sent read first", { workflow: "send Look { c: c }  send Add { c: c }" }],
    ["one handler that reads, then writes", { workflow: "send LookThenAdd { c: c }" }],
    [
      "one read before a loop that writes",
      { handler: `${READ}  for x in Job.all(ByCode(c)) { x.close() }` },
    ],
    [
      "a read of the caller's own tenant after a write",
      {
        handler: "let j = Job.create(code: c)  let ks = Job.all(ByCode(c))  let n = Stats.mine(c)",
      },
    ],
    [
      "a write in the branch the read is not in",
      { handler: `if c == "a" { let j = Job.create(code: c) } else { ${READ} }` },
    ],
    [
      "a write in a branch that ends the body",
      { handler: `if c == "a" { let j = Job.create(code: c)  notFound }  ${READ}` },
    ],
    // Its listener runs in a transaction of its own, after this one has committed.
    [
      "an event, then a read",
      { handler: `let k = Job.get(cmd.id)  emit JobSeen { job: k.id }  ${READ}` },
    ],
    ["a reaction that reads", { reactor: READ }],
    [
      "a send that commits in another database",
      { workflow: `send Far.Count { n: 1 }  ${READ}`, split: true },
    ],
  ])("admits %s", async (_name, body) => {
    expect(await messages(body)).toEqual([]);
  });

  it("reads the answer after the body", async () => {
    const answered = { handler: "let j = Job.create(code: c)", answer: "Stats.all(c)" };
    expect(await messages(answered)).toEqual([expect.stringContaining("'Stats.all' reads 'Job'")]);
  });

  it("has no other way to an operation's write, or to a read out of an operation", async () => {
    // An operation call is a statement or a whole `let`, never a part of an expression.
    const part = { handler: "let j = Job.get(cmd.id)  let n = 1 + j.rename(c)" };
    expect(await messages(part)).toEqual([
      expect.stringContaining("loom.workflow-mutation-unsaved"),
    ]);
    // An aggregate's body cannot call a service that reads.
    const reads = { operation: 'operation recount() { let n = Stats.all("x")  code := "n" }' };
    expect(await messages(reads)).toEqual([
      expect.stringContaining("loom.domain-service-infra-call-from-aggregate"),
    ]);
  });

  it("points at the statement whose call leads to the read", async () => {
    const calls = "send StartTwice { c: c }";
    const src = model({ workflow: `send Add { c: c }\n${calls}` });
    const loom = await buildLoomModelUnchecked(src, "the refused order is this test's subject");
    const at = irDiagnosticSourceRef(validateLoomModel(loom).find((d) => d.code === CODE)!)!;
    expect(src.slice(at.span.start, at.span.end)).toBe(calls);
  });

  it("refuses a send back into this database through another one", async () => {
    // `Add` is reached from the other database, and joins the transaction open here.
    const back = { workflow: `send Far.StartRelay { c: c }  ${READ}`, split: true };
    expect(await messages(back)).toEqual([expect.stringContaining("('send StartRelay')")]);
  });

  it("counts an operation called inside an expression", async () => {
    for (const call of ['let q = c == "a" ? j.rename(c) : 0', "precondition j.rename(c) > 0"]) {
      const body = { handler: `let j = Job.get(cmd.id)  ${call}  ${READ}  j.close()` };
      expect(await messages(body)).toEqual([expect.stringContaining("('Job.rename()')")]);
    }
  });

  it("refuses the same send where the handler shares the database", async () => {
    expect(await messages({ workflow: `send Far.Count { n: 1 }  ${READ}` })).toHaveLength(1);
  });
});
