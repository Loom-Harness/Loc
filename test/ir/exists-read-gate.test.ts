// A read whose predicate asks whether a row of another aggregate `exists`
// tells which rows there are, so it inherits that aggregate's `policy { read … }`
// gate (`existsReadGates`, `src/ir/enrich/mask-gates.ts`).  The corpus fixture
// `exists-read-gate` boots the answers; this holds which reads take the gate.

import { describe, expect, it } from "vitest";
import type { WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { loweredFind } from "../../src/ir/types/lowered.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { toLoomModel } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

const TAKEN = "criterion Taken() of Desk = exists Booking as b where b.room == this.label";

async function load(
  members: string,
  desk = "",
  policy = "read Booking requires currentUser.role == clerk",
) {
  const { model, errors } = await parseString(`system S {
  roles { clerk }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Ops { context Halls has handlers {
    aggregate Booking has crud { room: string  floor: int }
    aggregate Desk has crud { label: string ${desk} }
    aggregate Badge has crud { room: string }
    policy { ${policy} }
    ${members}
  } }
  storage pg { type: postgres }
  resource st { for: Halls, kind: state, use: pg }
  deployable d { platform: node contexts: [Halls] dataSources: [st] serves: none port: 4000 auth: required }
}`);
  expect(errors).toEqual([]);
  return toLoomModel(model);
}

/** What the handler or workflow `name` refuses before it runs. */
async function gates(name: string, ...model: Parameters<typeof load>): Promise<string[]> {
  const ctx = (await load(...model)).systems[0]!.subdomains[0]!.contexts[0]!;
  const body: readonly WorkflowStmtIR[] = [
    ...ctx.queryHandlers.filter((h) => h.name === name).map((h) => h.statements),
    ...ctx.commandHandlers.filter((h) => h.name === name).map((h) => h.statements),
    ...ctx.workflows.filter((w) => w.name === name).map((w) => w.creates[0]!.statements),
  ][0]!;
  return body.flatMap((s) => (s.kind === "requires" ? [`${s.readGateOf}`] : []));
}

const codes = async (...model: Parameters<typeof load>): Promise<string[]> =>
  validateLoomModel(await load(...model)).map((d) => d.code ?? "");

describe("a read shaped by a row of a read-gated aggregate", () => {
  it.each([
    [
      "a list",
      `${TAKEN} query Q { }  queryHandler Q(q: Q): Desk[] { let t = Desk.all(Taken())  return t }`,
    ],
    [
      "a page",
      `${TAKEN} query Q { }  queryHandler Q(q: Q): Desk paged { let t = Desk.all(Taken())  return t }`,
    ],
    [
      "one row",
      `${TAKEN} query Q { }  queryHandler Q(q: Q): Desk? { let t = Desk.find(Taken())  return t }`,
    ],
    [
      "a count of them",
      `${TAKEN} query Q { }  queryHandler Q(q: Q): int { let t = Desk.all(Taken())  return t.count }`,
    ],
    [
      "a negated one",
      `criterion Free() of Desk = not (exists Booking as b where b.room == this.label)
       query Q { }
       queryHandler Q(q: Q): Desk[] { let t = Desk.all(Free())  return t }`,
    ],
    [
      "one inside another",
      `criterion Worn() of Desk = exists Badge as g where g.room == this.label and
         exists Booking as b where b.room == g.room
       query Q { }
       queryHandler Q(q: Q): Desk[] { let t = Desk.all(Worn())  return t }`,
    ],
    [
      "a retrieval",
      `retrieval R() of Desk { where exists Booking as b where b.room == this.label  sort: [label asc] }
       query Q { }
       queryHandler Q(q: Q): Desk[] { let t = Desk.all(R())  return t }`,
    ],
    [
      "a domain service's read",
      `${TAKEN} domainService Rooms { operation taken(): Desk[] { return Desk.all(Taken()) } }
       query Q { }
       queryHandler Q(q: Q): Desk[] { return Rooms.taken() }`,
    ],
    [
      "a command that answers what it read",
      `${TAKEN} command Q { }  commandHandler Q(cmd: Q): string {
         let t = Desk.all(Taken())  let first = t.first()  return first.label }`,
    ],
    [
      "a query that answers through a branch",
      `error Full { n: int } ${TAKEN} query Q { }  queryHandler Q(q: Q): int or Full {
         if let t = Desk.find(Taken()) { fail Full { n: 1 } }  return 0 }`,
    ],
    [
      "a command that answers it in a declared error",
      `error Full { n: int } ${TAKEN} command Q { }  commandHandler Q(cmd: Q): int or Full {
         let t = Desk.all(Taken())  if t.count > 0 { fail Full { n: t.count } }  return 0 }`,
    ],
  ])("takes its gate: %s", async (_, members) => {
    expect(await gates("Q", members)).toEqual(["Booking"]);
  });

  it.each([
    [
      "a command that answers something else",
      `${TAKEN} command Q { }  commandHandler Q(cmd: Q): int { let t = Desk.find(Taken())  return 1 }`,
      "",
    ],
    [
      "an `exists` over an aggregate anyone may read",
      `criterion Worn() of Desk = exists Badge as g where g.room == this.label
       query Q { }
       queryHandler Q(q: Q): Desk[] { let t = Desk.all(Worn())  return t }`,
      "",
    ],
    [
      "a filter that decides whose rows the read has",
      "query Q { }  queryHandler Q(q: Q): Desk[] { let t = Desk.all()  return t }",
      "filter exists Booking as b where b.room == this.label",
    ],
    [
      "one written `exposed(…)`",
      `criterion Taken() of Desk = exposed(exists Booking as b where b.room == this.label)
       query Q { }
       queryHandler Q(q: Q): Desk[] { let t = Desk.all(Taken())  return t }`,
      "",
    ],
    [
      "a command that only refuses",
      `error Full { n: int } ${TAKEN} command Q { }  commandHandler Q(cmd: Q): int or Full {
         if let t = Desk.find(Taken()) { fail Full { n: 1 } }  return 0 }`,
      "",
    ],
  ])("takes none: %s", async (_, members, desk) => {
    expect(await gates("Q", members, desk)).toEqual([]);
  });

  it("does not repeat a gate the body leads with", async () => {
    const own = `${TAKEN} query Q { }  queryHandler Q(q: Q): Desk[]
      requires currentUser.role == clerk { let t = Desk.all(Taken())  return t }`;
    expect((await gates("Q", own)).length).toBe(1);
  });
});

it("is asked once of a page, by its handler", async () => {
  const page = `${TAKEN} query Q { }  queryHandler Q(q: Q): Desk paged { let t = Desk.all(Taken())  return t }`;
  const ctx = (await load(page)).systems[0]!.subdomains[0]!.contexts[0]!;
  const run = ctx.repositories.flatMap((r) => r.finds).filter((f) => f.synthesized && f.filter);
  expect(run.map((f) => loweredFind(f).requires)).toEqual([undefined]);
});

it("is taken from the context that declares the aggregate", async () => {
  const { model, errors } = await parseString(`system S {
  roles { clerk }
  user { id: string  role: string }
  subdomain Ops {
    context Sales has handlers {
      aggregate Booking has crud { room: string }
      policy { read Booking requires currentUser.role == clerk }
    }
    context Halls has handlers {
      aggregate Desk has crud { label: string }
      ${TAKEN}
      query Q { }
      queryHandler Q(q: Q): Desk[] { let t = Desk.all(Taken())  return t }
    }
  }
}`);
  expect(errors).toEqual([]);
  const halls = toLoomModel(model).systems[0]!.subdomains[0]!.contexts[1]!;
  const [lead] = halls.queryHandlers[0]!.statements;
  expect(lead).toMatchObject({ kind: "requires", readGateOf: "Booking" });
});

it("is not asked of a write whose own `requires` looks for the row", async () => {
  const seat =
    "operation seat() requires exists Booking as b where b.floor == 1 { label := label }";
  const ctx = (await load("", seat)).systems[0]!.subdomains[0]!.contexts[0]!;
  const looks = ctx.repositories
    .filter((r) => r.aggregateName === "Booking")
    .flatMap((r) => r.finds.filter((f) => f.synthesized && f.filter));
  expect(looks.map((f) => loweredFind(f).requires)).toEqual([undefined]);
});

describe("`exposed(…)` around an `exists`", () => {
  const exposed = TAKEN.replace("= ", "= exposed(") + ")";

  it("accepts that the row may be seen, where a gate hides it", async () => {
    const told = validateLoomModel(await load(exposed)).filter((d) => d.code?.includes("exposed"));
    expect(told.map((d) => `${d.severity} ${d.code}`)).toEqual(["warning loom.mask-exposed"]);
    expect(told[0]!.message).toContain("a row of 'Booking'");
  });

  it("accepts nothing where none does", async () => {
    expect(await codes(exposed, "", "read Badge requires currentUser.role == clerk")).toContain(
      "loom.mask-exposed-nothing",
    );
  });
});
