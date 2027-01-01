import { bindUiApis } from "../_helpers/bind-ui-apis.js"; // The axes of the compile sweeps, and the model each cell is.
//
// A cell is the smallest model that puts one thing in one place: a type in a
// position, a name on a binding, `currentUser` in an expression, a return kind
// on an entry, a type under a storage shape.  It declares nothing the point
// does not need, so a failure belongs to the cell and not to its scaffolding.
//
// A cell must compile or be refused with a `loom.*` code.  Which cells do
// neither today is `known-failures.ts`.

/** The value types the language reference says may stand in any position. */
export const TYPES = {
  string: "string",
  int: "int",
  long: "long",
  decimal: "decimal",
  money: "money",
  bool: "bool",
  datetime: "datetime",
  date: "date",
  guid: "guid",
  json: "json",
  File: "File",
  enum: "Colour",
  vo: "Pt",
  voMoney: "Cash",
  voNest: "Nest",
  id: "Ref id",
} as const;
export type TypeName = keyof typeof TYPES;

export const FORMS = { plain: "", opt: "?", list: "[]" } as const;
export type Form = keyof typeof FORMS;

export interface Cell {
  /** `<sweep>/<point>`, unique; what `known-failures.ts` names. */
  readonly id: string;
  readonly source: string;
  /** Generated with `--trace`. */
  readonly trace?: true;
}

/** A context body, and what the system around it adds. */
export interface Point {
  readonly body: string;
  readonly routes?: string;
  /** `shape:` / `persistedAs:` of the resource, etc. */
  readonly resource?: string;
  readonly platform?: string;
  readonly eventLog?: boolean;
  /** A by-id read cache over the context. */
  readonly cached?: boolean;
  readonly ui?: boolean;
  /** Pages and components written by hand, in place of the scaffold. */
  readonly pages?: string;
  readonly user?: boolean;
  /** A second context, `C2`, hosted by the same deployable. */
  readonly other?: string;
  /** Adapters, each for a port of `C`: `<name> for C.<port>`. */
  readonly adapters?: readonly string[];
  /** Plurals the model declares: term → plural. */
  readonly plurals?: Readonly<Record<string, string>>;
}

/** The enum, value objects and aggregate `text` names, and only those. */
function vocabulary(text: string, ui: boolean): string {
  const uses = (n: string): boolean => new RegExp(`\\b${n}\\b`).test(text);
  const nest = uses("Nest");
  const out: string[] = [];
  if (nest || uses("Colour")) out.push("enum Colour { Red, Blue }");
  if (uses("Pt")) out.push("valueObject Pt { x: int y: int }");
  if (nest || uses("Cash")) out.push("valueObject Cash { amount: money currency: string }");
  if (nest) out.push("valueObject Nest { cash: Cash colour: Colour }");
  // A ui picks a reference from the target's list read; a backend needs no
  // route on it.
  if (uses("Ref"))
    out.push(
      ui
        ? "aggregate Ref is optimisticallyConcurrent has crud { label: string derived display: string = label }"
        : "aggregate Ref is optimisticallyConcurrent { label: string }",
    );
  return out.join("\n    ");
}

export function system(p: Point): string {
  const files = /\bFile\b/.test(p.body);
  const sources = [
    "st",
    ...(p.other ? ["st2"] : []),
    ...(p.eventLog ? ["ev"] : []),
    ...(p.cached ? ["ch"] : []),
    ...(files ? ["fs"] : []),
  ];
  return bindUiApis(`system M {
  ${p.user ? "user { id: guid name: string permissions: string[] }  auth { provider: keycloak  enforcement: opt }" : ""}
  subdomain D { ${p.user ? "permissions { manage }" : ""} context C has handlers {
    ${vocabulary(p.body, p.ui ?? false)}
    ${p.body}
  }
  ${p.other ? `context C2 has handlers { ${p.other} }` : ""}
  }
  api A has routes(of: D) { ${p.routes ?? ""} }
  ${p.pages ? `ui W { ${p.pages} }` : p.ui ? "ui W has pages(of: [A]), home { }" : ""}
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg${p.resource ? `, ${p.resource}` : ""} }
  ${p.other ? "resource st2 { for: C2, kind: state, use: pg }" : ""}
  ${p.eventLog ? "resource ev { for: C, kind: eventLog, use: pg }" : ""}
  ${p.cached ? "storage hot { type: inMemory } resource ch { for: C, kind: cache, use: hot, ttl: 5m }" : ""}
  ${files ? "storage up { type: localDisk } resource fs { for: C, kind: objectStore, use: up }" : ""}
  ${(p.adapters ?? []).map((a) => `adapter ${a}`).join("\n  ")}
  deployable d { platform: ${p.platform ?? "node"} contexts: [C${p.other ? ", C2" : ""}] resources: [${sources.join(", ")}] ${p.adapters ? `adapters: [${p.adapters.map((a) => a.split(" ")[0]).join(", ")}]` : ""} serves: A port: 4000 ${p.user ? "auth: required" : ""} }
  ${p.ui ? "deployable web { platform: web targets: d ui: W design: shadcn port: 3000 }" : ""}
}
${
  p.plurals
    ? `language Words { ${Object.entries(p.plurals)
        .map(([t, n]) => `term ${t} { plural: ${n} }`)
        .join(" ")} }`
    : ""
}
`);
}

/** Each position a type can stand in on a backend. */
const NODE_POSITIONS: Readonly<Record<string, (t: string) => Point>> = {
  aggregateField: (t) => ({ body: `aggregate H is optimisticallyConcurrent has crud { f: ${t} }` }),
  /** Wrapped in its lineage on the wire, which an update form opens on. */
  provenancedField: (t) => ({
    body: `aggregate H is optimisticallyConcurrent has crud { f: ${t} provenanced }`,
  }),
  partField: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { name: string contains lines: Line[] entity Line { f: ${t} } create(name: string) { name := name } operation add(f: ${t}) { lines += Line { f: f } } }`,
  }),
  valueObjectField: (t) => ({
    body: `valueObject V { f: ${t} } aggregate H is optimisticallyConcurrent has crud { v: V }`,
  }),
  payloadField: (t) => ({
    body: `payload P { f: ${t} } aggregate H is optimisticallyConcurrent { f: ${t} } query Q { h: H id }  queryHandler Q(q: Q): P { let x = H.get(q.h) return P { f: x.f } }`,
    routes: 'route GET "/q/{h}" send C.Q',
  }),
  unionPayloadField: (t) => ({
    body: `payload Ok { f: ${t} } error Bad { why: string } aggregate H is optimisticallyConcurrent { f: ${t} operation go(): Ok or Bad { return Ok { f: f } } }`,
  }),
  eventField: (t) => ({
    body: `event E { h: H id f: ${t} } aggregate H is optimisticallyConcurrent { f: ${t} operation go() { emit E { h: id, f: f } } }`,
  }),
  operationParam: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} operation set(v: ${t}) { f := v } }`,
  }),
  operationReturn: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} operation peek(): ${t} { return f } }`,
  }),
  createParam: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} create(f: ${t}) { f := f } }`,
  }),
  domainService: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} operation set(v: ${t}) { f := v } } domainService S { operation run(v: ${t}): ${t} { return v } } command Go { h: H id }  commandHandler Go(cmd: Go) { let o = H.get(cmd.h) let r = S.run(o.f) o.set(r) }`,
    routes: 'route POST "/go/{h}" send C.Go',
  }),
  functionAndDerived: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} function same(v: ${t}): ${t} = v derived d: ${t} = same(f) }`,
  }),
  workflowParam: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} create(f: ${t}) { f := f } } command Mk { f: ${t} } commandHandler MkH(c: Mk) { let o = H.create(f: c.f) } workflow W { create(v: ${t}) { send Mk { f: v } } }`,
  }),
  workflowReturn: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} } workflow W { create(h: H id): ${t} { let o = H.get(h) return o.f } }`,
  }),
  commandField: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} operation set(v: ${t}) { f := v } } command Do { h: H id v: ${t} } commandHandler DoH(cmd: Do) { let o = H.get(cmd.h) o.set(cmd.v) }`,
    routes: 'route POST "/do" send C.Do',
  }),
  queryField: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { name: string } query Ask { v: ${t} } queryHandler AskH(q: Ask): int { return 1 }`,
    routes: 'route GET "/ask" send C.Ask',
  }),
  handlerParam: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} operation set(v: ${t}) { f := v } } command Go { h: H id v: ${t} } commandHandler G(cmd: Go) { let o = H.get(cmd.h) let v = cmd.v o.set(v) }`,
    routes: 'route POST "/g/{h}" send C.Go',
  }),
  handlerReturn: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} } query R { h: H id }  queryHandler R(q: R): ${t} { let o = H.get(q.h) return o.f }`,
    routes: 'route GET "/r/{h}" send C.R',
  }),
  foldedProjection: (t) => ({
    body: `event E { h: H id f: ${t} } aggregate H is optimisticallyConcurrent { f: ${t} operation go() { emit E { h: id, f: f } } } projection Pj key: h { h: H id f: ${t} on(e: E) { f := e.f } }`,
  }),
  queryProjection: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} } projection Pq { f: ${t} from H as x select f = x.f }`,
  }),
  workflowState: (t) => ({
    body: `event E { h: H id f: ${t} } aggregate H is optimisticallyConcurrent { f: ${t} operation go() { emit E { h: id, f: f } } } workflow W { h: H id f: ${t} create(e: E) by e.h { f := e.f } }`,
  }),
  /** A stored field handed back on: the state row's type must be the type
   *  the member it goes into takes, the id it is keyed by included. */
  workflowStateRead: (t) => ({
    body: `event E { h: H id f: ${t} } event Done { h: H id f: ${t} } aggregate H is optimisticallyConcurrent { f: ${t} operation go() { emit E { h: id, f: f } } } workflow W { h: H id f: ${t} create(e: E) by e.h { f := e.f emit Done { h: h, f: f } } }`,
  }),
  criterionParam: (t) => ({
    body: `aggregate H is optimisticallyConcurrent { f: ${t} } criterion By(v: ${t}) of H = f == v query AskL { v: ${t} } queryHandler L(q: AskL): H[] { let r = H.all(By(q.v)) return r }`,
    routes: 'route GET "/l" send C.AskL',
  }),
};

/** The positions a scaffolded React page renders. */
const REACT_POSITIONS: readonly string[] = [
  "aggregateField",
  "provenancedField",
  "partField",
  "valueObjectField",
  "unionPayloadField",
  "operationParam",
  "operationReturn",
  "workflowParam",
  "foldedProjection",
  "queryProjection",
  "workflowState",
];

/** A page needs the aggregate's list and detail reads. */
const withCrud = (p: Point): Point => ({
  ...p,
  ui: true,
  body: p.body
    .replace(/ create\(\w+: [^)]*\) \{ \w+ := \w+ \}/, "")
    .replace(
      /aggregate H is optimisticallyConcurrent \{/,
      "aggregate H is optimisticallyConcurrent has crud {",
    ),
});

/** A type stored under each non-relational shape and by the other ORM. */
const STORAGE: Readonly<Record<string, (t: string) => Point>> = {
  document: (t) => ({ body: holder(t), resource: "shape: { H: document }" }),
  embedded: (t) => ({ body: holder(t), resource: "shape: { H: embedded }" }),
  mikroorm: (t) => ({ body: holder(t), platform: "node { persistence: mikroorm }" }),
  eventLog: (t) => ({ body: stream(t), eventLog: true }),
  eventLogMikroorm: (t) => ({
    body: stream(t),
    eventLog: true,
    platform: "node { persistence: mikroorm }",
  }),
};
const stream = (t: string): string =>
  `event E { h: H id f: ${t} } aggregate H persistedAs: eventLog { f: ${t} create open(v: ${t}) { emit E { h: id, f: v } } apply(e: E) { f := e.f } destroy { } }`;
const holder = (t: string): string =>
  `aggregate H is optimisticallyConcurrent has crud { f: ${t} contains lines: Line[] entity Line { label: string } }`;

/** Entries that answer, and every kind of answer the language lets one give. */
interface Answer {
  readonly type: string;
  readonly value: string;
  /** A field of `H` the value reads. */
  readonly field?: string;
}
const RETURNS: Readonly<Record<string, Answer>> = {
  idOf: { type: "H id", value: "o.id" },
  payload: { type: "P", value: "P { n: 1 }" },
  payloadOptionalOmitted: { type: "PO", value: "PO { n: 1 }" },
  payloadHoldingValues: { type: "PV", value: "PV { cash: o.cash, colour: o.colour, all: [] }" },
  aggregate: { type: "H", value: "o" },
  aggregateResponse: { type: "HResponse", value: "o" },
  payloadOrError: { type: "P or Bad", value: "P { n: 1 }" },
  errorOfPayloadOrError: { type: "P or Bad", value: "Bad { why: o.name }" },
  valuesOrError: { type: "PV or Bad", value: "PV { cash: o.cash, colour: o.colour, all: [] }" },
  aggregateOrError: { type: "H or Bad", value: "o" },
  scalarOrError: { type: "string or Bad", value: "o.name" },
  moneyOrError: { type: "money or Bad", value: "o.cash.amount" },
  errorWithTypeField: { type: "string or Typed", value: "Typed { type: o.name }" },
  scalarList: { type: "string[]", value: "o.tags", field: "tags: string[]" },
  moneyList: { type: "money[]", value: "o.prices", field: "prices: money[]" },
  enumList: { type: "Colour[]", value: "o.colours", field: "colours: Colour[]" },
  datetime: { type: "datetime", value: "o.at", field: "at: datetime" },
  payloadList: { type: "P[]", value: "[P { n: 1 }]" },
  scalarListOrError: { type: "string[] or Bad", value: "o.tags", field: "tags: string[]" },
};
const RETURN_BODY =
  "payload P { n: int } payload PO { n: int note: string? } payload PV { cash: Cash colour: Colour all: Colour[] opt: Cash? } error Bad { why: string }";

const RETURN_ENTRIES: Readonly<Record<string, (type: string, value: string) => Point>> = {
  queryHandler: (type, value) => ({
    body: `query R { h: H id }  queryHandler R(q: R): ${type} { let o = H.get(q.h) return ${value} }`,
    routes: 'route GET "/r/{h}" send C.R',
  }),
  commandHandler: (type, value) => ({
    body: `command R { h: H id }  commandHandler R(cmd: R): ${type} { let o = H.get(cmd.h) return ${value} }`,
    routes: 'route POST "/r/{h}" send C.R',
  }),
  externHandler: (type) => ({
    body: `query R { h: H id }  queryHandler R(q: R): ${type} extern;`,
    routes: 'route GET "/r/{h}" send C.R',
  }),
  workflow: (type, value) => ({
    body: `workflow W transactional: default { create(h: H id): ${type} { let o = H.get(h) return ${value} } }`,
  }),
  /** The same workflow, started by a route that sends its record. */
  startedWorkflow: (type, value) => ({
    body: `command Go { h: H id } workflow W transactional: default { create(c: Go): ${type} { let o = H.get(c.h) return ${value} } }`,
    routes: 'route POST "/go" send C.Go',
  }),
};

/** Every store read a handler can answer with as it stands. */
const READS: Readonly<Record<string, Point>> = Object.fromEntries(
  Object.entries({
    byId: ["H", "H.get(q.h)"],
    byIdCached: ["H", "H.get(q.h)"],
    firstOrNone: ["HResponse?", 'H.all(Named("x"))', "r.firstOrNull"],
    list: ["H[]", 'H.all(Named("x"))'],
    paged: ["H paged", 'H.all(Named("x"))'],
    projectionRow: ["Overview", "Overview.get(q.h)"],
    projectionRows: ["Overview paged", "Overview.all()"],
    queryRows: ["Rows paged", "Rows.all()"],
    instance: ["int", "Saga.instance(q.h)", "r.n"],
    instances: ["SagaInstance paged", "Saga.instances()"],
    history: ["AuditEntry paged", "H.history(q.h)"],
  }).map(([kind, [type, read, answer]]) => [
    kind,
    {
      body: `event E { h: H id n: int } aggregate H is changeAudited, optimisticallyConcurrent { name: string n: int operation go() { emit E { h: id, n: n } } operation tag(v: string) { name := v } } criterion Named(v: string) of H = name == v projection Overview key: h { h: H id n: int on(e: E) { n := e.n } } projection Rows { name: string c: int from H as x group by x.name select name = x.name, c = count() } workflow Saga { h: H id n: int create(e: E) by e.h { n := e.n } } query R { h: H id }  queryHandler R(q: R): ${type} { let r = ${read} return ${answer ?? "r"} }`,
      routes: 'route GET "/r/{h}" send C.R',
      cached: kind === "byIdCached",
    },
  ]),
);

/** One bare name declared by two contexts of a deployable, each serving it. */
const TWO_CONTEXTS: Readonly<Record<string, (field: string) => Point["body"]>> = {
  valueObject: (f) =>
    `valueObject Same { ${f} } aggregate @ is optimisticallyConcurrent has crud { v: Same }`,
  enum: (f) =>
    `enum Same { Red, ${f.split(":")[0]!.toUpperCase()} } aggregate @ is optimisticallyConcurrent has crud { v: Same }`,
  aggregate: (f) => `aggregate Same is optimisticallyConcurrent has crud { ${f} }`,
  entityPart: (f) =>
    `aggregate @ is optimisticallyConcurrent { name: string contains lines: Same[] entity Same { ${f} } create(name: string) { name := name } }`,
  event: (f) =>
    `event Same { ${f} } aggregate @ is optimisticallyConcurrent { n: int operation go() { emit Same { ${f.split(":")[0]}: n } } }`,
  payload: (f) =>
    `aggregate @ is optimisticallyConcurrent { n: int } payload Same { ${f} } query Ask@ { } queryHandler Q@(q: Ask@): Same { return Same { ${f.split(":")[0]}: 1 } }`,
  error: (f) =>
    `error Same { ${f} } query Ask@ { } queryHandler Q@(q: Ask@): string or Same { return Same { ${f.split(":")[0]}: 1 } }`,
  command: (f) => `command Same { ${f} } commandHandler Do@(c: Same) { }`,
  projection: (f) =>
    `aggregate @ is optimisticallyConcurrent { n: int } projection Same { ${f} from @ as x select ${f.split(":")[0]} = x.n }`,
  foldedProjection: (f) =>
    `event E@ { h: @ id n: int } aggregate @ is optimisticallyConcurrent { n: int operation go() { emit E@ { h: id, n: n } } } projection Same key: h { h: @ id ${f} on(e: E@) { ${f.split(":")[0]} := e.n } }`,
  handler: (f) =>
    `aggregate @ is optimisticallyConcurrent { n: int } payload P@ { ${f} } query Same { }  queryHandler Same(q: Same): P@ { return P@ { ${f.split(":")[0]}: 1 } }`,
  workflow: (f) =>
    `aggregate @ is optimisticallyConcurrent { n: int create(n: int) { n := n } } command Mk@ { n: int } commandHandler MkH@(c: Mk@) { let o = @.create(n: c.n) } workflow Same { create(${f}) { send Mk@ { n: ${f.split(":")[0]} } } }`,
  criterion: (f) =>
    `aggregate @ is optimisticallyConcurrent { n: int } criterion Same(${f}) of @ = n == ${f.split(":")[0]} query Ask@ { } queryHandler L@(q: Ask@): @[] { let r = @.all(Same(1)) return r }`,
  domainService: (f) =>
    `aggregate @ is optimisticallyConcurrent { n: int } domainService Same { operation run(${f}): int { return ${f.split(":")[0]} } } query Ask@ { } queryHandler Q@(q: Ask@): int { return Same.run(1) }`,
};

const CRITERIA =
  "criterion Mine(u: guid) of H = owner == u criterion Own of H = owner == currentUser.id";

/** `currentUser` in each place that can read it. */
const PRINCIPAL: Readonly<Record<string, Point>> = {
  pagedArgument: {
    body: `${CRITERIA} query L { }  queryHandler L(q: L): H paged { let r = H.all(Mine(currentUser.id)) return r }`,
    routes: 'route GET "/l" send C.AskL',
  },
  pagedCriterion: {
    body: `${CRITERIA} query L { }  queryHandler L(q: L): H paged { let r = H.all(Own) return r }`,
    routes: 'route GET "/l" send C.AskL',
  },
  listArgument: {
    body: `${CRITERIA} query L { }  queryHandler L(q: L): H[] { let r = H.all(Mine(currentUser.id)) return r }`,
    routes: 'route GET "/l" send C.AskL',
  },
  listCriterion: {
    body: `${CRITERIA} query L { }  queryHandler L(q: L): H[] { let r = H.all(Own) return r }`,
    routes: 'route GET "/l" send C.AskL',
  },
  unroutedCriterion: {
    body: `${CRITERIA} query AskL { x: int } queryHandler L(q: AskL): int { let r = H.all(Own) return r.count }`,
  },
  handlerReturn: {
    body: "query Who { }  queryHandler Who(q: Who): string { return currentUser.name }",
    routes: 'route GET "/w" send C.Who',
  },
  handlerTernary: {
    body: 'query Who { }  queryHandler Who(q: Who): string { return currentUser.permissions.contains(permissions.manage) ? currentUser.name : "x" }',
    routes: 'route GET "/w" send C.Who',
  },
  serviceArgument: {
    body: "domainService S { operation f(n: string): string { return n } } query Who { }  queryHandler Who(q: Who): string { return S.f(currentUser.name) }",
    routes: 'route GET "/w" send C.Who',
  },
  commandHandler: {
    body: "command Do { h: H id } commandHandler DoH(cmd: Do) { let x = H.get(cmd.h) x.rename(currentUser.name) }",
    routes: 'route POST "/do" send C.Do',
  },
  projectionSelect: {
    body: "projection P { n: string who: string from H as h select n = h.name, who = currentUser.name }",
  },
  projectionWhere: {
    body: "projection P { n: string from H as h where h.owner == currentUser.id select n = h.name }",
  },
  projectionWhereAggregated: {
    body: "projection P { n: int from H as h where h.owner == currentUser.id select n = count() }",
  },
  projectionWhereGrouped: {
    body: "projection P { name: string n: int from H as h where h.owner == currentUser.id group by h.name select name = h.name, n = count() }",
  },
  projectionGate: {
    body: "projection P requires currentUser.permissions.contains(permissions.manage) { n: string from H as h select n = h.name }",
  },
  operationBody: {
    body: "aggregate K is optimisticallyConcurrent { who: string operation sign() { who := currentUser.name } }",
  },
  operationGate: {
    body: 'aggregate K is optimisticallyConcurrent { who: string operation sign() requires currentUser.permissions.contains(permissions.manage) { who := "x" } }',
  },
  operationStateGate: {
    body: 'aggregate K is optimisticallyConcurrent { who: string operation sign() when currentUser.name != "x" { who := "x" } }',
  },
  operationEmit: {
    body: "event E { by: string } aggregate K is optimisticallyConcurrent { n: int operation sign() { emit E { by: currentUser.name } } }",
  },
  fieldDefault: {
    body: "aggregate K is optimisticallyConcurrent has crud { who: string = currentUser.name }",
  },
  createStamp: {
    body: "aggregate K is optimisticallyConcurrent has crud { stamped who: string n: int stamp onCreate { who := currentUser.name } }",
  },
  fieldMask: {
    body: "aggregate K is optimisticallyConcurrent has crud { pay: int mask unless currentUser.permissions.contains(permissions.manage) }",
  },
  rowFilter: {
    body: "aggregate K is optimisticallyConcurrent has crud { owner: guid filter this.owner == currentUser.id }",
  },
  workflowBody: {
    body: "command Ren { h: H id v: string } commandHandler RenH(c: Ren) { let o = H.get(c.h) o.rename(c.v) } workflow W { create(h: H id) { send Ren { h: h, v: currentUser.name } } }",
  },
  workflowReturn: { body: "workflow W { create(h: H id): string { return currentUser.name } }" },
};
const PRINCIPAL_HOST =
  "aggregate H is optimisticallyConcurrent { name: string owner: guid operation rename(v: string) { name := v } }";

const typed = (
  sweep: string,
  positions: Readonly<Record<string, (t: string) => Point>>,
  shape: (p: Point) => Point = (p) => p,
): Cell[] =>
  Object.entries(positions).flatMap(([pos, point]) =>
    Object.entries(TYPES).flatMap(([type, t]) =>
      Object.entries(FORMS).map(([form, suffix]) => ({
        id: `${sweep}/${pos}.${type}.${form}`,
        source: system(shape(point(`${t}${suffix}`))),
      })),
    ),
  );

export const nodeTypeCells = (): Cell[] => typed("type", NODE_POSITIONS);

export const reactTypeCells = (): Cell[] =>
  typed("react", Object.fromEntries(REACT_POSITIONS.map((p) => [p, NODE_POSITIONS[p]!])), withCrud);

/** A place on a page that holds one child, given `x`: bare text, or a read. */
const PAGE_SLOTS: Readonly<Record<string, (x: string) => string>> = {
  root: (x) => `body: ${x}`,
  stack: (x) => `body: Stack { ${x} }`,
  ternary: (x) => `body: Stack { a == "q" ? ${x} : "other" }`,
  match: (x) => `body: Stack { match { a == "q" => ${x}, else => Text { "other" } } }`,
  queryData: (x) => `body: QueryView { of: A.getHById(id: id), data: r => ${x} }`,
  queryEmpty: (x) =>
    `body: QueryView { of: A.getHById(id: id), loading: ${x}, error: ${x}, empty: ${x}, data: r => Text { r.name } }`,
  forEach: (x) => `body: QueryView { of: A.listHs(), data: rows => For { each: rows, r => ${x} } }`,
  slotParam: (x) => `body: Stack { Framed { inside: ${x} } }`,
  column: (x) =>
    `body: QueryView { of: A.listHs(), paged: true, data: rows => Table { rows: rows.items, Column { "N", r => ${x} } } }`,
  keyValue: (x) => `body: KeyValueRow { "k", ${x} }`,
};

/** What an action does with a page state nothing else reads. */
const PAGE_ACTIONS: Readonly<Record<string, string>> = {
  write: 'state { n: int = 1 } action go() { n := 2 } body: Button { "x", onClick: go }',
  writeParam:
    'state { n: int = 1 } action go(x: int) { n := x } body: Button { "x", onClick: go(2) }',
  recordOperation:
    'body: QueryView { of: A.getHById(id: id), data: r => Renames { h: r } } } component Renames(h: H) { action go() { h.rename("k") } body: Button { "x", onClick: go }',
  matchBinding:
    'state { m: string = "" } action go(h: H id) { match await A.renameH(id: h, to: "k") { H o => { m := o.name } Taken e => { m := e.why } } } body: QueryView { of: A.getHById(id: id), data: r => Button { "x", onClick: go(r.id) } }',
};

export function pageCells(): Cell[] {
  const cell = (
    id: string,
    pages: string,
    field = "",
    more: { body?: string; routes?: string } = {},
  ): Cell => ({
    id: `page/${id}`,
    source: `${system({
      ui: true,
      pages,
      body: `error Taken { why: string } aggregate H is optimisticallyConcurrent has crud { name: string ${field} operation rename(to: string): H or Taken { if to == "" { fail Taken { why: "empty" } } name := to return this } } ${more.body ?? ""}`,
      ...(more.routes ? { routes: more.routes } : {}),
    })}\nlanguage L { term H { plural: Hs } }`,
  });
  const at = (body: string): string => `page P(id: H id) { route: "/p/:id" ${body} }`;
  const slots = Object.entries(PAGE_SLOTS).flatMap(([slot, body]) =>
    Object.entries({ text: '"plain"', read: "a" }).map(([what, x]) =>
      cell(
        `${slot}.${what}`,
        `component Framed(inside: slot) { body: Stack { inside } } ${at(`state { a: string = "q" } ${body(x)}`)}`,
      ),
    ),
  );
  const actions = Object.entries(PAGE_ACTIONS).map(([k, body]) => cell(`action.${k}`, at(body)));
  // A component's parameter of each type, given an aggregate's field; an optional
  // one is also left out, and its absence is what the body tests.
  const props = Object.entries(TYPES).flatMap(([type, t]) =>
    Object.entries(FORMS).map(([form, suffix]) => {
      const shown =
        form === "opt" ? 'v == null ? Text { "none" } : Text { "some" }' : 'Text { "x" }';
      const calls = form === "opt" ? "Shown { v: r.f }, Shown {}" : "Shown { v: r.f }";
      return cell(
        `prop.${type}.${form}`,
        `component Shown(v: ${t}${suffix}) { body: Stack { ${shown} } } ${at(`body: QueryView { of: A.getHById(id: id), data: r => Stack { ${calls} } }`)}`,
        `f: ${t}${suffix}`,
      );
    }),
  );
  // A body that is a value or a list, with no layout around it, on a page and in a component.
  const bodies = Object.entries({
    list: "For { each: xs, x => Text { x } }",
    text: '"plain"',
    template: "`n {n}`",
    number: "n",
    sum: "n + 1",
    flag: "lit",
    absent: "s",
    choice: 'lit ? "x" : "y"',
    count: "xs.count",
    money: 'money("1.5")',
    clock: "now()",
    nothing: "null",
  }).map(([k, body]) => {
    const state = "state { xs: string[] = []  n: int = 1  lit: bool = true  s: string? }";
    return cell(
      `body.${k}`,
      `component Bare() { ${state} body: ${body} } ${at(`${state} body: ${body}`)} page Q { route: "/q" body: Stack { Bare() } }`,
    );
  });
  // The setter of `state { n }` stands aside for a page's or a component's own `setN`.
  const setters = cell(
    "names.setter",
    `component Pick(setM: int) { state { m: int = 0 } action go() { m := m + setM } body: Button { "p", onClick: go } }
     ${at(`state { n: int = 0  setT: int = 0  s: string = ""  lit: bool = false  pw: string = ""  memo: string = ""  open: bool = false }
       derived setPw: int = n + 1
       action setN(v: int) { n := v }
       action setLit() { lit := not lit  setT := setT + 1  open := true }
       action keep(setMemo: string) { memo := setMemo }
       action all() { setN(setPw)  keep("x") }
       body: Stack { NumberField { "N", bind: n }, Field { "S", bind: s }, Toggle { "On", bind: lit }, PasswordField { "Pw", bind: pw }, MultilineField { "M", bind: memo }, Button { "a", onClick: setLit }, Button { "b", onClick: all }, Pick { setM: 3 }, Modal { open: open, title: "x", Text { "in" } } }`)}`,
  );
  // What a page holds for a slot of a route's URL, a page's own parameter included.
  const routed = ["int", "long", "decimal", "money", "bool", "string", "guid", "date"].map((type) =>
    cell(
      `route.${type}`,
      `page Own(k: ${type}) { route: "/own/:k" body: QueryView { of: A.byPath(k: k), data: n => Text { \`{n}\` } } }
       component Read(k: ${type}, h: H id) { body: Stack { QueryView { of: A.byPath(k: k), data: n => Text { \`{n}\` } }, QueryView { of: A.byQuery(h: h, k: k), data: n => Text { \`{n}\` } } } }
       ${at("body: QueryView { of: A.getHById(id: id), data: r => Read { k: r.f, h: r.id } }")}`,
      `f: ${type}`,
      {
        body: `query ByPath { k: ${type} } queryHandler ByPath(q: ByPath): int { return 1 } query ByQuery { h: H id  k: ${type} } queryHandler ByQuery(q: ByQuery): int { return 1 }`,
        routes: 'route GET "/by-path/{k}" send C.ByPath route GET "/by-query/{h}" send C.ByQuery',
      },
    ),
  );
  // The built-in records of two contexts, each read through its own operation.
  const kept = (a: string): string =>
    `event ${a}Done { row: ${a} id } channel ${a}Bus { carries: ${a}Done delivery: queue retention: work } aggregate ${a} is optimisticallyConcurrent, changeAudited has crud { name: string operation go() { emit ${a}Done { row: id } } } policy { read AuditEntry requires true read DeadLetter requires true }`;
  const table = (read: string, column: string): string =>
    `QueryView { of: A.${read}(page: n), paged: true, data: rows => Table { rows: rows.items, page: n, serverPaged: true, totalPages: rows.totalPages, Column { "x", e => e.${column} } } }`;
  const held: Cell = {
    id: "page/builtinsOfTwoContexts",
    source: system({
      ui: true,
      body: kept("H"),
      other: kept("K"),
      plurals: { H: "Hs", K: "Ks" },
      pages: `page P { route: "/p" state { n: int = 1 } body: Stack { ${[table("listCAuditEntries", "action"), table("listC2AuditEntries", "action"), table("listCDeadLetters", "type"), table("listC2DeadLetters", "type")].join(", ")} } }`,
    }),
  };
  // `loom.api-call-argument` sends a call that takes a row's value into a component of its own: a
  // read and a probe there, for a loaded record and for each row of a list.
  const rowCalls = cell(
    "rowCalls",
    `component Quote(h: H id, k: string) { body: Stack { QueryView { of: A.byPath(k: k), data: n => Text { \`{n}\` } }, match { can A.shipH(id: h, c: k) => Text { "yes" } else => Text { "no" } } } }
     ${at("body: QueryView { of: A.getHById(id: id), data: r => Quote { h: r.id, k: r.f } }")}
     page L { route: "/l" body: QueryView { of: A.listHs(), data: rows => Stack { For { each: rows, r => Quote { h: r.id, k: r.f } } } } }`,
    'f: string operation ship(c: string) when f != "z" { f := c }',
    {
      body: "query ByPath { k: string } queryHandler ByPath(q: ByPath): int { return 1 }",
      routes: 'route GET "/by-path/{k}" send C.ByPath',
    },
  );
  // What a page may ask of a record it holds, in each place that takes a value or a handler.
  const uses = Object.entries({
    field: "h.name",
    derived: "h.loud",
    lifecycleName: "h.create",
    operation: "h.close",
    operationCall: "h.close()",
    function: "h.shout()",
    valueFunction: "h.p.twice()",
    valueDerived: "h.p.dbl",
    partFunction: "h.ls.first.fn()",
  }).flatMap(([use, x]) =>
    Object.entries({
      text: `body: Text { ${x} }`,
      handler: `body: Button { "x", onClick: ${x} }`,
      lambda: `body: For { each: [1], n => Text { ${x} } }`,
      derived: `derived d: string = ${x} body: Text { d }`,
      action: `state { s: string = "" } action go() { s := ${x} } body: Button { s, onClick: go }`,
    }).map(([place, body]) =>
      cell(
        `record.${place}.${use}`,
        `component Bar(h: H) { ${body} } ${at("body: QueryView { of: A.getHById(id: id), data: r => Bar { h: r } }")}`,
        "p: P contains ls: L[] entity L { s: string function fn(): string = s } create: string destroy: string derived loud: string = name function shout(): string = name operation close() { name := name }",
        {
          body: "valueObject P { a: string derived dbl: string = a + a function twice(): string = a }",
        },
      ),
    ),
  );
  return [...slots, ...actions, ...props, ...uses, setters, ...routed, held, rowCalls, ...bodies];
}

export const storageCells = (): Cell[] => typed("storage", STORAGE);

export function returnCells(): Cell[] {
  const cells = Object.entries(RETURN_ENTRIES).flatMap(([entry, point]) =>
    Object.entries(RETURNS).map(([kind, r]) => {
      const p = point(r.type, r.value);
      const typedError = kind === "errorWithTypeField" ? "error Typed { type: string }" : "";
      return {
        id: `return/${entry}.${kind}`,
        source: system({
          ...p,
          body: `aggregate H is optimisticallyConcurrent { name: string cash: Cash colour: Colour ${r.field ?? ""} } ${RETURN_BODY} ${typedError} ${p.body}`,
        }),
      };
    }),
  );
  const reads = Object.entries(READS).map(([kind, p]) => ({
    id: `return/read.${kind}`,
    source: system(p),
  }));
  /** A deployable that stores nothing. */
  const noTable = {
    id: "return/noTable.queryHandler",
    source: system({
      body: "query R { }  queryHandler R(q: R): int { return 1 }",
      routes: 'route GET "/r" send C.R',
    }),
  };
  // `--trace` logs each answer of a route, so it reads every one of them.
  const traced = [...cells, ...reads]
    .filter((c) => /^return\/(queryHandler|read)\./.test(c.id))
    .map((c): Cell => ({ ...c, id: c.id.replace("return/", "trace/"), trace: true }));
  return [...cells, ...reads, noTable, ...traced];
}

/** What a body waits for, given to an operation of a port. */
const PORT_ARGUMENTS: Readonly<Record<string, string>> = {
  plain: "cmd.n",
  port: "Far.ask(n: cmd.n)",
  portTwice: "Far.ask(n: Far.ask(n: cmd.n))",
  portInChoice: "cmd.n > 1 ? Far.ask(n: cmd.n) : 2",
  portInSum: "Far.ask(n: cmd.n) + 1",
  readingService: "Count.named(cmd.name)",
};

/** A call on a port as the argument of another, and every other argument that waits. */
export const portCells = (): Cell[] =>
  Object.entries(PORT_ARGUMENTS).flatMap(([what, x]) =>
    Object.entries({
      effect: `Far.send(n: ${x}, c: Red)`,
      read: `Far.ask(n: ${x})`,
      record: `Far.pay(o: Order { n: ${x}, c: Red })`,
    }).map(([op, call]) => ({
      id: `port/${op}.${what}`,
      source: system({
        body: `payload Order { n: int c: Colour } aggregate H is optimisticallyConcurrent { name: string } criterion Named(v: string) of H = name == v domainService Count { operation named(v: string): int { let r = H.all(Named(v)) return r.count } } port Far { read ask(n: int): int effect send(n: int, c: Colour): int effect pay(o: Order): int } command Go { n: int name: string } commandHandler GoH(cmd: Go): int { let r = ${call} return r }`,
        routes: 'route POST "/go" send C.Go',
        adapters: ["FarAway for C.Far"],
      }),
    })),
  );

/** Every call that waits for an answer, given the element `x` of a list or nothing of it. */
const WAITING_CALLS: Readonly<Record<string, string>> = {
  port: "Far.ask(n: x.n)",
  portConstant: "Far.ask(n: 1)",
  resource: "fs.list(x.name).count",
  service: "Count.named(x.name)",
  pure: "Count.next(x.n)",
};

/** A place a lambda stands in, given what it calls. */
const LAMBDA_PLACES: Readonly<Record<string, (call: string) => string>> = {
  map: (c) => `let z = r.map(x => ${c}).count return z`,
  where: (c) => `let z = r.where(x => ${c} > 1).count return z`,
  sum: (c) => `let z = r.sum(x => ${c}) return z`,
  precondition: (c) => `precondition r.all(x => ${c} > 1) return 1`,
  choice: (c) => `let z = r.any(x => ${c} > 1) ? 1 : 2 return z`,
  nested: (c) => `let z = r.map(y => r.map(x => ${c}).count).count return z`,
  answer: (c) => `return r.map(x => ${c}).count`,
  copy: (c) =>
    `for x in r { let v = Count.pair(1) with { k: ${c} } precondition v.k > 0 } return 1`,
  containsNumber: (c) => `for x in r { precondition [1, 2].contains(${c}) } return 1`,
  containsMoney: (c) =>
    `for x in r { precondition [money("1.5")].contains(money("1.5") * ${c}) } return 1`,
  containsValue: (c) =>
    `for x in r { precondition [V { s: "a", k: 1 }].contains(V { s: "a", k: ${c} }) } return 1`,
  containsEnum: (c) => `for x in r { precondition [Red].contains(${c} > 1 ? Red : Blue) } return 1`,
  loop: (c) => `for x in r { let y = ${c} precondition y > 0 } return 1`,
};

/** A call that waits, in a lambda of a handler and of a domain service, beside one that
 *  does not. */
export function lambdaCells(): Cell[] {
  const at = (id: string, two: string, handler: string): Cell => ({
    id: `lambda/${id}`,
    source: system({
      body: `enum Hue { Red, Blue } valueObject V { s: string k: int } aggregate H is optimisticallyConcurrent { name: string n: int } criterion Named(v: string) of H = name == v domainService Count { operation named(v: string): int { let r = H.all(Named(v)) return r.count } operation next(n: int): int { return n + 1 } operation pair(n: int): V { return V { s: "a", k: n } } ${two} } port Far { read ask(n: int): int } command Go { name: string f: File } commandHandler GoH(cmd: Go): int { let r = H.all(Named(cmd.name)) ${handler} }`,
      routes: 'route POST "/go" send C.Go',
      adapters: ["FarAway for C.Far"],
    }),
  });
  const handlers = Object.entries(WAITING_CALLS).flatMap(([what, call]) =>
    Object.entries(LAMBDA_PLACES).map(([place, body]) => at(`${place}.${what}`, "", body(call))),
  );
  const services = Object.entries({
    service: "Count.named(x.name)",
    sibling: "named(x.name)",
    read: "H.all(Named(x.name))",
    pure: "next(x.n)",
  }).map(([what, call]) =>
    at(
      `inService.${what}`,
      `operation two(v: string): int { let r = H.all(Named(v)) let z = r.map(x => ${call}) return z.count }`,
      "let z = Count.two(cmd.name) return z",
    ),
  );
  const contains = at(
    "inService.contains",
    "operation two(v: string): bool { return [1, 2].contains(named(v)) }",
    "precondition Count.two(cmd.name) return 1",
  );
  return [...handlers, ...services, contains];
}

/** A value object that fills in what a construction leaves out. */
const FILLED: Readonly<Record<string, { readonly decl: string; readonly built: string }>> = {
  empty: { decl: 'valueObject S { w: string = "a" n: int = 1 }', built: "S { }" },
  emptyOptional: { decl: "valueObject S { w: string? }", built: "S { }" },
  some: { decl: 'valueObject S { w: string = "a" n: int }', built: "S { n: 2 }" },
  nested: {
    decl: 'valueObject I { w: string = "a" } valueObject S { i: I = I { } n: int = 1 }',
    built: "S { }",
  },
  nestedSome: {
    decl: 'valueObject I { w: string = "a" n: int } valueObject S { i: I = I { n: 1 } n: int }',
    built: "S { n: 2 }",
  },
};

/** Where a value is built, given its text. */
const BUILT_IN: Readonly<Record<string, (built: string) => Point>> = {
  operation: (v) => ({
    body: `aggregate H is optimisticallyConcurrent has crud { s: S operation mk() { s := ${v} } }`,
  }),
  fieldDefault: (v) => ({
    body: `aggregate H is optimisticallyConcurrent has crud { name: string s: S = ${v} }`,
  }),
  partDefault: (v) => ({
    body: `aggregate H is optimisticallyConcurrent has crud { name: string contains ls: L[] entity L { n: int s: S = ${v} } operation mk() { ls += L { n: 1 } } }`,
  }),
  valueDefault: (v) => ({
    body: `valueObject O { n: int s: S = ${v} } aggregate H is optimisticallyConcurrent has crud { o: O operation mk() { o := O { n: 1 } } }`,
  }),
  payloadDefault: (v) => ({
    body: `payload R { n: int s: S = ${v} } query Q { n: int } queryHandler Q(q: Q): R { return R { n: q.n } }`,
    routes: 'route GET "/q" send C.Q',
  }),
  commandDefault: (v) => ({
    body: `command R { n: int s: S = ${v} } commandHandler R(r: R): int { return r.n }`,
    routes: 'route POST "/r" send C.R',
  }),
  handler: (v) => ({
    body: `aggregate H is optimisticallyConcurrent { s: S create(s: S) { s := s } } command Go { n: int } commandHandler Go(c: Go): int { let h = H.create(s: ${v}) return 1 }`,
    routes: 'route POST "/go" send C.Go',
  }),
};

export const filledCells = (): Cell[] =>
  Object.entries(FILLED).flatMap(([what, { decl, built }]) =>
    Object.entries(BUILT_IN).map(([place, point]) => {
      const p = point(built);
      return { id: `filled/${place}.${what}`, source: system({ ...p, body: `${decl} ${p.body}` }) };
    }),
  );

/** Two contexts with one name, whose declarations agree or differ. */
export const contextCells = (): Cell[] =>
  Object.entries(TWO_CONTEXTS).flatMap(([kind, body]) =>
    Object.entries({ same: "a: int", different: "b: int" }).map(([form, field]) => {
      const one = body("a: int").replaceAll("@", "Left");
      const two = body(field).replaceAll("@", "Right");
      const route = (text: string, context: string): string => {
        const record = /(?:query|command)Handler \w+\(\w+: (\w+)\)/.exec(text)?.[1];
        const verb = text.includes("commandHandler") ? "POST" : "GET";
        return record ? `route ${verb} "/${context}/${record}" send ${context}.${record}` : "";
      };
      return {
        id: `contexts/${kind}.${form}`,
        source: system({
          body: one,
          other: two,
          routes: `${route(one, "C")}\n${route(two, "C2")}`,
        }),
      };
    }),
  );

export const principalCells = (): Cell[] =>
  Object.entries(PRINCIPAL).map(([place, p]) => ({
    id: `currentUser/${place}`,
    source: system({ ...p, user: true, body: `${PRINCIPAL_HOST} ${p.body}` }),
  }));
