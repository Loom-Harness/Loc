// A value flowing into a declared slot is type-checked wherever the slot stands
// (`checkValueSites`): one walk over the model, so the holder does not matter.

import { describe, expect, it } from "vitest";
import { parseString } from "../../_helpers/parse.js";

const model = (members: string) =>
  `
system S {
  user { id: string  role: string }
  subdomain D { context C {
    aggregate Item is optimisticallyConcurrent, has crud {
      name: string  qty: int  tags: string[]  createdBy: string?
      unique (name)
      operation rename(to: string) { name := to }
    }
    criterion Every of Item = true
    valueObject Price { amount: int }
    command Rename { id: Item id  to: string }
    commandHandler HandleRename(c: Rename) { let i = Item.get(c.id)  i.rename(c.to) }
    event Added { item: Item id  n: int }
    ${members}
  } }
  storage dk { type: localDisk }
  resource disk { for: C, kind: objectStore, use: dk }
}`;

async function codes(members: string): Promise<string[]> {
  const { diagnostics } = await parseString(model(members));
  return diagnostics.filter((d) => d.severity === 1).map((d) => String(d.code));
}

const LOG = (apply: string) => `aggregate Log persistedAs: eventLog is optimisticallyConcurrent {
  total: int  seen: string[]
  create(total: int) { emit Logged { log: id, n: total } }
  apply(e: Logged) { ${apply} } }
  event Logged { log: Log id  n: int }`;

/** `[the slot, a value that fits, one that does not, the code it takes]` */
const SITES: readonly [string, string, string, string][] = [
  [
    "the default of a folded projection's field",
    "projection Tally key: item { item: Item id  k: int = 1  on(e: Added) { k := e.n } }",
    'projection Tally key: item { item: Item id  k: int = "x"  on(e: Added) { k := e.n } }',
    "loom.property-default-type-mismatch",
  ],
  [
    "a value object built in its own function",
    "valueObject V { n: int  function up(o: V): V = V { n: n + o.n } }",
    "valueObject V { n: int  function up(o: V): V = V { n: n >= o.n } }",
    "loom.construction-field-type",
  ],
  [
    "a sent command's field",
    'workflow W { create(i: Item id) { send Rename { id: i, to: "a" } } }',
    'workflow W { create(i: string) { send Rename { id: i, to: "a" } } }',
    "loom.construction-field-type",
  ],
  [
    "a read by id",
    'command H { i: Item id }  commandHandler H(cmd: H) { let x = Item.get(cmd.i)  x.rename("a") }',
    'command H { i: Item id[] }  commandHandler H(cmd: H) { let x = Item.get(cmd.i)  x.rename("a") }',
    "loom.call-arg-type",
  ],
  [
    "a read by id with nothing",
    'command H { i: Item id }  commandHandler H(cmd: H) { let x = Item.get(cmd.i)  x.rename("a") }',
    'command H { }  commandHandler H(cmd: H) { let x = Item.get()  x.rename("a") }',
    "loom.call-arg-count",
  ],
  [
    "a read by key",
    'command H { n: string }  commandHandler H(cmd: H) { let x = Item.getBy(name: cmd.n)  x.rename("a") }',
    'command H { n: int }  commandHandler H(cmd: H) { let x = Item.getBy(name: cmd.n)  x.rename("a") }',
    "loom.call-arg-type",
  ],
  [
    "a named slot of a list read",
    "query Q { }  queryHandler Q(q: Q): int { let x = Item.all(Every, page: { offset: 0, limit: 3 })  return x.count }",
    "query Q { }  queryHandler Q(q: Q): int { let x = Item.all(Every, pages: { offset: 0, limit: 3 })  return x.count }",
    "loom.call-arg-unknown",
  ],
  [
    "a resource verb's argument",
    "command H { k: string }  commandHandler H(cmd: H) { disk.put(cmd.k, cmd.k) }",
    "command H { k: int }  commandHandler H(cmd: H) { disk.put(cmd.k, cmd.k) }",
    "loom.call-arg-type",
  ],
  [
    "a resource verb's argument count",
    "command H { k: string }  commandHandler H(cmd: H) { disk.put(cmd.k, cmd.k) }",
    "command H { k: string }  commandHandler H(cmd: H) { disk.put(cmd.k) }",
    "loom.call-arg-count",
  ],
  [
    "a resource verb bound with let",
    "query Q { k: string }  queryHandler Q(q: Q): string { let u = disk.signedUrl(q.k)  return u }",
    "query Q { k: int }  queryHandler Q(q: Q): string { let u = disk.signedUrl(q.k)  return u }",
    "loom.call-arg-type",
  ],
  [
    "an assignment in an apply",
    LOG("total := total + e.n"),
    LOG("total := total == e.n"),
    "loom.assign-type-mismatch",
  ],
  [
    "a collection add in an apply",
    LOG("seen += string(e.n)"),
    LOG("seen += e.n"),
    "loom.collection-mutation-element-type",
  ],
  [
    "an assignment in a fold",
    "projection P key: item { item: Item id  n: int  on(e: Added) { n := e.n } }",
    'projection P key: item { item: Item id  n: int  on(e: Added) { n := "a" } }',
    "loom.assign-type-mismatch",
  ],
  [
    "an assignment in a reactor",
    "workflow W { item: Item id  n: int  on(e: Added) by e.item { n := e.n } }",
    "workflow W { item: Item id  n: int  on(e: Added) by e.item { n := e.item } }",
    "loom.assign-type-mismatch",
  ],
  [
    "a domain service's own operation, called with nothing",
    'domainService Fees { operation one(level: string): int { return 1 }  operation two(b: int): int { return one("a") } }',
    "domainService Fees { operation one(level: string): int { return 1 }  operation two(b: int): int { return one() } }",
    "loom.call-arg-count",
  ],
  [
    "a domain service's own operation, called with another type",
    'domainService Fees { operation one(level: string): int { return 1 }  operation two(b: int): int { return one("a") } }',
    "domainService Fees { operation one(level: string): int { return 1 }  operation two(b: int): int { return one(5) } }",
    "loom.call-arg-type",
  ],
  [
    "an event raised by an observer of a write",
    "aggregate Door is optimisticallyConcurrent { k: int  observe onUpdate { emit Moved { n: persisted.k } } } event Moved { n: int }",
    "aggregate Door is optimisticallyConcurrent { k: int  observe onUpdate { emit Moved { n: persisted.k, m: 1 } } } event Moved { n: int }",
    "loom.emit-unknown-field",
  ],
  [
    "a total a fold adds to",
    "projection Tally key: item { item: Item id  n: money  on(e: Paid) { n += e.amount } } event Paid { item: Item id  amount: money }",
    "projection Tally key: item { item: Item id  n: int  on(e: Paid) { n += e.amount } } event Paid { item: Item id  amount: money }",
    "loom.operator-operand-mismatch",
  ],
  [
    "a declared `let` a `send` fills",
    'command Mk { name: string } commandHandler MkIt(c: Mk): Item id { return Item.create(name: c.name, qty: 1, tags: []).id } event Ship { s: Item id } workflow W { item: Item id  create(item: Item id) { let s: Item id = send Mk { name: "a" }  emit Ship { s: s } } }',
    'command Mk { name: string } commandHandler MkIt(c: Mk): Item id? { return Item.create(name: c.name, qty: 1, tags: []).id } event Ship { s: Item id } workflow W { item: Item id  create(item: Item id) { let s: Item id = send Mk { name: "a" }  emit Ship { s: s } } }',
    "loom.let-type-mismatch",
  ],
  [
    "an enum value written as text in a create",
    'enum St { Open, Closed } aggregate Door is optimisticallyConcurrent { st: St  test "t" { let d = Door.create(st: "Open") } }',
    'enum St { Open, Closed } aggregate Door is optimisticallyConcurrent { st: St  test "t" { let d = Door.create(st: "x") } }',
    "loom.create-field-type",
  ],
  [
    "an enum value called like a function",
    "enum St { Open, Closed } aggregate Door is optimisticallyConcurrent { st: St  operation shut() { precondition st == Open  st := Closed } }",
    "enum St { Open, Closed } aggregate Door is optimisticallyConcurrent { st: St  operation shut() { precondition st == Open()  st := Closed } }",
    "loom.unknown-name",
  ],
  [
    "a field called like a function",
    "aggregate Door is optimisticallyConcurrent { minutes: int  d: datetime  operation set() { d := now() + minutes(5) } }",
    "aggregate Door is optimisticallyConcurrent { k: int  operation set() { k := k() } }",
    "loom.unknown-name",
  ],
  [
    "`id` in a handler, which has no row",
    "command H { a: int }  commandHandler H(cmd: H): bool { precondition cmd.a >= 1  return true }",
    "command H { a: int }  commandHandler H(cmd: H): bool { precondition cmd.a >= id  return true }",
    "loom.unknown-name",
  ],
  [
    "a projection's text column, which an id fits",
    "projection P { nm: string  from Item as i  select nm = i.id }",
    "projection P { nm: int  from Item as i  select nm = i.id }",
    "loom.projection-select-type",
  ],
  [
    "an optional money field of a seed row",
    "aggregate Band has crud { cap: money? } seed { Band { cap: -7 } }",
    'aggregate Band has crud { cap: money? } seed { Band { cap: "7" } }',
    "loom.construction-field-type",
  ],
  [
    "a projection's column",
    "projection P { nm: string  from Item as i  select nm = i.name }",
    "projection P { nm: string[]  from Item as i  select nm = i.name }",
    "loom.projection-select-type",
  ],
  [
    "a seed row's field",
    'seed { Item { name: "a", qty: 1, tags: ["x"] } }',
    'seed { Item { name: "a", qty: "1", tags: ["x"] } }',
    "loom.construction-field-type",
  ],
  [
    "a value object written in a seed row",
    "aggregate At is optimisticallyConcurrent, has crud { p: Price } seed { At { p: { amount: 1 } } }",
    'aggregate At is optimisticallyConcurrent, has crud { p: Price } seed { At { p: { amount: "1" } } }',
    "loom.construction-field-type",
  ],
  [
    "a list in a create",
    'command H { t: string[] }  commandHandler H(cmd: H) { let x = Item.create(name: "a", qty: 1, tags: cmd.t) }',
    'command H { t: string }  commandHandler H(cmd: H) { let x = Item.create(name: "a", qty: 1, tags: cmd.t) }',
    "loom.create-field-type",
  ],
  [
    "the operand of a minus",
    "domainService Q { operation f(a: int): int { return -a } }",
    "domainService Q { operation f(a: bool): bool { return -a } }",
    "loom.operator-operand-mismatch",
  ],
  [
    "the operand of a not",
    "domainService Q { operation f(a: bool): bool { return not a } }",
    "domainService Q { operation f(a: int): bool { return not a } }",
    "loom.operator-operand-mismatch",
  ],
  [
    "an ordering against null",
    "domainService Q { operation f(a: int?): bool { return a == null } }",
    "domainService Q { operation f(a: int?): bool { return a < null } }",
    "loom.compare-type-mismatch",
  ],
  [
    "an ordering of two value objects",
    "domainService Q { operation f(a: Price, b: Price): bool { return a == b } }",
    "domainService Q { operation f(a: Price, b: Price): bool { return a < b } }",
    "loom.compare-type-mismatch",
  ],
  [
    "the criterion of a list read in a service",
    "domainService Q { operation f(n: int): bool { let x = Item.all(Every)  return x.count > n } }",
    "domainService Q { operation f(n: int): bool { let x = Item.all(Evry(n))  return x.count > n } }",
    "loom.repo-all-arg",
  ],
  [
    "the sides of a ??",
    "domainService Q { operation f(a: int?): int { return a ?? 0 } }",
    'domainService Q { operation f(a: int?): int { let x = a ?? "none"  return 1 } }',
    "loom.operator-operand-mismatch",
  ],
  [
    "a literal left of ??",
    "domainService Q { operation f(a: int?): int { return a ?? 0 } }",
    "domainService Q { operation f(a: int): int { return 0 ?? a } }",
    "loom.operator-operand-mismatch",
  ],
  [
    "an if condition",
    'command H { i: Item id  n: int }  commandHandler H(cmd: H) { let x = Item.get(cmd.i)  if cmd.n > 0 { x.rename("a") } }',
    'command H { i: Item id  n: int }  commandHandler H(cmd: H) { let x = Item.get(cmd.i)  if cmd.n { x.rename("a") } }',
    "loom.if-not-bool",
  ],
];

describe("a value that does not fit its slot", () => {
  it.each(SITES)("%s", async (_, good, bad, code) => {
    expect(await codes(good)).toEqual([]);
    expect(await codes(bad)).toEqual([code]);
  });

  it("admits what the slot's holder writes as text or as the principal", async () => {
    expect(
      await codes(`enum Grade { a, b }
        aggregate Mark is optimisticallyConcurrent { grade: Grade  at: datetime  by: string }
        seed raw { Mark { id: "00000000-0000-0000-0000-000000000001", grade: "a", at: "2026-01-01T00:00:00Z", by: "x" } }`),
    ).toEqual([]);
  });
});

// A page body: `[what, a body that holds, one that does not, the code]`.  State
// is `n: int`, `s: string`, `yes: bool`.
const PAGES: readonly [string, string, string, string][] = [
  [
    "a component's prop",
    'Badge2 { label: "a", count: n }',
    'Badge2 { label: "a", count: s }',
    "loom.component-prop-type",
  ],
  [
    "a component's missing prop",
    'Badge2 { label: "a", count: 1 }',
    'Badge2 { label: "a" }',
    "loom.component-missing-arg",
  ],
  ["a function's argument", "Text { `{twice(n)}` }", "Text { `{twice(s)}` }", "loom.call-arg-type"],
  [
    "an action's argument",
    'Button { "x", onClick: set(n) }',
    'Button { "x", onClick: set(s) }',
    "loom.call-arg-type",
  ],
  [
    "a link's address",
    'Anchor { "x", to: "/a/" + s }',
    'Anchor { "x", to: n > 3 }',
    "loom.ui-slot-type",
  ],
  [
    "a number input",
    'NumberField { "x", bind: n }',
    'NumberField { "x", bind: s }',
    "loom.ui-slot-type",
  ],
  ["a toggle", 'Toggle { "x", bind: yes }', 'Toggle { "x", bind: s }', "loom.ui-slot-type"],
  [
    "a form's aggregate",
    "CreateForm { of: Item }",
    "CreateForm { of: Itm }",
    "loom.ui-target-unknown",
  ],
  [
    "a form's workflow",
    "WorkflowForm { runs: Go }",
    "WorkflowForm { runs: Gone }",
    "loom.ui-target-unknown",
  ],
  ["a store's member", "Text { Basket.note }", "Text { Basket.nope }", "loom.unknown-member"],
];

describe("a value that does not fit its slot on a page", () => {
  const page = (body: string, extra = "") => `
function twice(k: int): int = k * 2
${model(`workflow Go { create(a: int) { } }`)}
ui W {
  store Basket { state { note: string = "" } action put(t: string) { note := t } ${extra} }
  component Badge2(label: string, count: int) { body: Text { label } }
  page P { route: "/p"  state { n: int = 0  s: string = ""  yes: bool = false }
    action set(k: int) { n := k }
    body: Stack { ${body} } }
}`;
  const pageCodes = async (body: string, extra?: string): Promise<string[]> => {
    const { diagnostics } = await parseString(page(body, extra));
    return diagnostics.filter((d) => d.severity === 1).map((d) => String(d.code ?? d.message));
  };

  it.each(PAGES)("%s", async (_, good, bad, code) => {
    expect(await pageCodes(good)).toEqual([]);
    expect(await pageCodes(bad)).toEqual([code]);
  });

  it("a store's assignment and its initial value", async () => {
    expect(await pageCodes('Text { "a" }', "action bad(k: int) { note := k }")).toEqual([
      "loom.assign-type-mismatch",
    ]);
    expect(await pageCodes('Text { "a" }', 'state { k: int = "a" }')).toEqual([
      "loom.property-default-type-mismatch",
    ]);
  });
});

describe("a name or a field declared twice in one place", () => {
  it.each([
    [
      "two criteria",
      "criterion K of Item = qty > 1  criterion K of Item = qty > 2",
      "loom.duplicate-declaration",
    ],
    [
      "two projections",
      "projection P { nm: string  from Item as i  select nm = i.name }  projection P { q: int  from Item as i  select q = i.qty }",
      "loom.duplicate-declaration",
    ],
    [
      "two channels",
      "channel Ch { carries: Added  delivery: broadcast  retention: ephemeral }  channel Ch { carries: Added  delivery: broadcast  retention: ephemeral }",
      "loom.duplicate-declaration",
    ],
    [
      "a criterion's parameters",
      "criterion K(m: int, m: int) of Item = qty > m",
      "loom.duplicate-parameter",
    ],
    [
      "a service operation's parameters",
      "domainService Q { operation f(a: int, a: int): int { return a } }",
      "loom.duplicate-parameter",
    ],
    [
      "a service's operations",
      "domainService Q { operation f(a: int): int { return a } operation f(b: int): int { return b } }",
      "loom.duplicate-operation",
    ],
    [
      "a projection's columns",
      "projection P { nm: string  nm: string  from Item as i  select nm = i.name }",
      "loom.duplicate-field",
    ],
    [
      "a workflow's state",
      "workflow W { item: Item id  n: int  n: int  on(e: Added) by e.item { n := e.n } }",
      "loom.duplicate-field",
    ],
  ])("%s", async (_, members, code) => {
    expect(await codes(members)).toEqual([code]);
  });
});

describe("a name that is declared, though not where it is used", () => {
  it.each([
    [
      "a field in a test",
      'test "t" for Item { let i = Item.create(name: "a", qty: 1, tags: [])  expect(qty).toBe(1) }',
    ],
    [
      "`id` in a test",
      'test "t" for Item { let i = Item.create(name: "a", qty: 1, tags: [])  expect(id == i.id).toBe(true) }',
    ],
    [
      "an aggregate's name as a value",
      "query Q { }  queryHandler Q(q: Q): int { let x = Item  return 3 }",
    ],
    ["a criterion body", "criterion K(m: int) of Item = qty > zork"],
    [
      "a sibling's parameter",
      "criterion J(zork: int) of Item = qty > zork  criterion K of Item = qty > zork",
    ],
    [
      "an entity's field in a service",
      "domainService Q { operation f(a: int): int { return qty } }",
    ],
    [
      "`this` in a service",
      "domainService Q { operation f(a: string[]): int { return a.where(x => this == null).count } }",
    ],
  ])("%s", async (_, members) => {
    expect(await codes(members)).toEqual(["loom.unknown-name"]);
  });
});
