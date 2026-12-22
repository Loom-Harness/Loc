// The axes of the compile sweeps, and the model each cell is.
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
}

/** A context body, and what the system around it adds. */
export interface Point {
  readonly body: string;
  readonly routes?: string;
  /** `shape:` / `persistedAs:` of the resource, etc. */
  readonly resource?: string;
  readonly platform?: string;
  readonly eventLog?: boolean;
  readonly ui?: boolean;
  readonly user?: boolean;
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
        ? "aggregate Ref has crud { label: string derived display: string = label }"
        : "aggregate Ref { label: string }",
    );
  return out.join("\n    ");
}

export function system(p: Point): string {
  const files = /\bFile\b/.test(p.body);
  const sources = ["st", ...(p.eventLog ? ["ev"] : []), ...(files ? ["fs"] : [])];
  return `system M {
  ${p.user ? "user { id: guid name: string permissions: string[] }" : ""}
  subdomain D { ${p.user ? "permissions { manage }" : ""} context C has handlers {
    ${vocabulary(p.body, p.ui ?? false)}
    ${p.body}
  } }
  api A has routes(of: D) { ${p.routes ?? ""} }
  ${p.ui ? "ui W has scaffold(subdomains: [D], api: [A]) { }" : ""}
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg${p.resource ? `, ${p.resource}` : ""} }
  ${p.eventLog ? "resource ev { for: C, kind: eventLog, use: pg }" : ""}
  ${files ? "storage up { type: localDisk } resource fs { for: C, kind: objectStore, use: up }" : ""}
  deployable d { platform: ${p.platform ?? "node"} contexts: [C] dataSources: [${sources.join(", ")}] serves: A port: 4000 ${p.user ? "auth: required" : ""} }
  ${p.ui ? "deployable web { platform: web targets: d ui: W design: shadcn port: 3000 }" : ""}
}
`;
}

/** Each position a type can stand in on a backend. */
const NODE_POSITIONS: Readonly<Record<string, (t: string) => Point>> = {
  aggregateField: (t) => ({ body: `aggregate H has crud { f: ${t} }` }),
  partField: (t) => ({
    body: `aggregate H { name: string contains lines: Line[] entity Line { f: ${t} } create(name: string) { name := name } operation add(f: ${t}) { lines += Line { f: f } } }`,
  }),
  valueObjectField: (t) => ({
    body: `valueObject V { f: ${t} } aggregate H has crud { v: V }`,
  }),
  payloadField: (t) => ({
    body: `payload P { f: ${t} } aggregate H { f: ${t} } queryHandler Q(h: H id): P { let x = H.get(h) return P { f: x.f } }`,
    routes: 'route GET "/q/{h}" -> C.Q',
  }),
  unionPayloadField: (t) => ({
    body: `payload Ok { f: ${t} } error Bad { why: string } aggregate H { f: ${t} operation go(): Ok or Bad { return Ok { f: f } } }`,
  }),
  eventField: (t) => ({
    body: `event E { h: H id f: ${t} } aggregate H { f: ${t} operation go() { emit E { h: id, f: f } } }`,
  }),
  operationParam: (t) => ({
    body: `aggregate H { f: ${t} operation set(v: ${t}) { f := v } }`,
  }),
  operationReturn: (t) => ({
    body: `aggregate H { f: ${t} operation peek(): ${t} { return f } }`,
  }),
  createParam: (t) => ({ body: `aggregate H { f: ${t} create(f: ${t}) { f := f } }` }),
  domainService: (t) => ({
    body: `aggregate H { f: ${t} operation set(v: ${t}) { f := v } } domainService S { operation run(v: ${t}): ${t} { return v } } commandHandler Go(h: H id) { let o = H.get(h) let r = S.run(o.f) o.set(r) }`,
    routes: 'route POST "/go/{h}" -> C.Go',
  }),
  functionAndDerived: (t) => ({
    body: `aggregate H { f: ${t} function same(v: ${t}): ${t} = v derived d: ${t} = same(f) }`,
  }),
  workflowParam: (t) => ({
    body: `aggregate H { f: ${t} create(f: ${t}) { f := f } } workflow W { create(v: ${t}) { let o = H.create(f: v) } }`,
  }),
  workflowReturn: (t) => ({
    body: `aggregate H { f: ${t} } workflow W { create(h: H id): ${t} { let o = H.get(h) return o.f } }`,
  }),
  commandField: (t) => ({
    body: `aggregate H { f: ${t} operation set(v: ${t}) { f := v } } command Do { h: H id v: ${t} } commandHandler DoH(cmd: Do) { let o = H.get(cmd.h) o.set(cmd.v) }`,
    routes: 'route POST "/do" -> C.DoH',
  }),
  queryField: (t) => ({
    body: `aggregate H { name: string } query Ask { v: ${t} } queryHandler AskH(q: Ask): int { return 1 }`,
    routes: 'route GET "/ask" -> C.AskH',
  }),
  handlerParam: (t) => ({
    body: `aggregate H { f: ${t} operation set(v: ${t}) { f := v } } commandHandler G(h: H id, v: ${t}) { let o = H.get(h) o.set(v) }`,
    routes: 'route POST "/g/{h}" -> C.G',
  }),
  handlerReturn: (t) => ({
    body: `aggregate H { f: ${t} } queryHandler R(h: H id): ${t} { let o = H.get(h) return o.f }`,
    routes: 'route GET "/r/{h}" -> C.R',
  }),
  foldedProjection: (t) => ({
    body: `event E { h: H id f: ${t} } aggregate H { f: ${t} operation go() { emit E { h: id, f: f } } } projection Pj keyed by h { h: H id f: ${t} on(e: E) { f := e.f } }`,
  }),
  queryProjection: (t) => ({
    body: `aggregate H { f: ${t} } projection Pq { f: ${t} from H as x select f = x.f }`,
  }),
  workflowState: (t) => ({
    body: `event E { h: H id f: ${t} } aggregate H { f: ${t} operation go() { emit E { h: id, f: f } } } workflow W { h: H id f: ${t} create(e: E) by e.h { f := e.f } }`,
  }),
  criterionParam: (t) => ({
    body: `aggregate H { f: ${t} } criterion By(v: ${t}) of H = f == v queryHandler L(v: ${t}): H[] { let r = H.all(By(v)) return r }`,
    routes: 'route GET "/l" -> C.L',
  }),
};

/** The positions a scaffolded React page renders. */
const REACT_POSITIONS: readonly string[] = [
  "aggregateField",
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
    .replace(/aggregate H \{/, "aggregate H has crud {"),
});

/** A type stored under each non-relational shape and by the other ORM. */
const STORAGE: Readonly<Record<string, (t: string) => Point>> = {
  document: (t) => ({ body: holder(t), resource: "shape: { H: document }" }),
  embedded: (t) => ({ body: holder(t), resource: "shape: { H: embedded }" }),
  mikroorm: (t) => ({ body: holder(t), platform: "node { persistence: mikroorm }" }),
  eventLog: (t) => ({
    body: `event E { h: H id f: ${t} } aggregate H persistedAs: eventLog { f: ${t} create open(v: ${t}) { emit E { h: id, f: v } } apply(e: E) { f := e.f } }`,
    eventLog: true,
  }),
};
const holder = (t: string): string =>
  `aggregate H has crud { f: ${t} contains lines: Line[] entity Line { label: string } }`;

/** Entries that answer, and every kind of answer the language lets one give. */
const RETURNS: Readonly<Record<string, { readonly type: string; readonly value: string }>> = {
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
};
const RETURN_BODY =
  "payload P { n: int } payload PO { n: int note: string? } payload PV { cash: Cash colour: Colour all: Colour[] opt: Cash? } error Bad { why: string }";

const RETURN_ENTRIES: Readonly<Record<string, (type: string, value: string) => Point>> = {
  queryHandler: (type, value) => ({
    body: `queryHandler R(h: H id): ${type} { let o = H.get(h) return ${value} }`,
    routes: 'route GET "/r/{h}" -> C.R',
  }),
  commandHandler: (type, value) => ({
    body: `commandHandler R(h: H id): ${type} { let o = H.get(h) return ${value} }`,
    routes: 'route POST "/r/{h}" -> C.R',
  }),
  externHandler: (type) => ({
    body: `queryHandler R(h: H id): ${type} extern;`,
    routes: 'route GET "/r/{h}" -> C.R',
  }),
  workflow: (type, value) => ({
    body: `workflow W transactional { create(h: H id): ${type} { let o = H.get(h) return ${value} } }`,
  }),
};

/** A record, a union or an event as what a hand-written handler receives. */
const EXTERN_PARAMS: Readonly<Record<string, string>> = {
  payload: "P1",
  namedUnion: "Either",
  event: "Placed",
};

const CRITERIA =
  "criterion Mine(u: guid) of H = owner == u criterion Own of H = owner == currentUser.id";

/** `currentUser` in each place that can read it. */
const PRINCIPAL: Readonly<Record<string, Point>> = {
  pagedArgument: {
    body: `${CRITERIA} queryHandler L(): H paged { let r = H.all(Mine(currentUser.id)) return r }`,
    routes: 'route GET "/l" -> C.L',
  },
  pagedCriterion: {
    body: `${CRITERIA} queryHandler L(): H paged { let r = H.all(Own) return r }`,
    routes: 'route GET "/l" -> C.L',
  },
  listArgument: {
    body: `${CRITERIA} queryHandler L(): H[] { let r = H.all(Mine(currentUser.id)) return r }`,
    routes: 'route GET "/l" -> C.L',
  },
  listCriterion: {
    body: `${CRITERIA} queryHandler L(): H[] { let r = H.all(Own) return r }`,
    routes: 'route GET "/l" -> C.L',
  },
  unroutedCriterion: {
    body: `${CRITERIA} query AskL { x: int } queryHandler L(q: AskL): int { let r = H.all(Own) return r.count }`,
  },
  handlerReturn: {
    body: "queryHandler Who(): string { return currentUser.name }",
    routes: 'route GET "/w" -> C.Who',
  },
  handlerTernary: {
    body: 'queryHandler Who(): string { return currentUser.permissions.contains(permissions.manage) ? currentUser.name : "x" }',
    routes: 'route GET "/w" -> C.Who',
  },
  serviceArgument: {
    body: "domainService S { operation f(n: string): string { return n } } queryHandler Who(): string { return S.f(currentUser.name) }",
    routes: 'route GET "/w" -> C.Who',
  },
  commandHandler: {
    body: "command Do { h: H id } commandHandler DoH(cmd: Do) { let x = H.get(cmd.h) x.rename(currentUser.name) }",
    routes: 'route POST "/do" -> C.DoH',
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
    body: "aggregate K { who: string operation sign() { who := currentUser.name } }",
  },
  operationGate: {
    body: 'aggregate K { who: string operation sign() requires currentUser.permissions.contains(permissions.manage) { who := "x" } }',
  },
  operationEmit: {
    body: "event E { by: string } aggregate K { n: int operation sign() { emit E { by: currentUser.name } } }",
  },
  fieldDefault: { body: "aggregate K has crud { who: string = currentUser.name }" },
  createStamp: {
    body: "aggregate K has crud { who: string managed n: int stamp onCreate { who := currentUser.name } }",
  },
  fieldMask: {
    body: "aggregate K has crud { pay: int mask unless currentUser.permissions.contains(permissions.manage) }",
  },
  rowFilter: { body: "aggregate K has crud { owner: guid filter this.owner == currentUser.id }" },
  workflowBody: {
    body: "workflow W { create(h: H id) { let o = H.get(h) o.rename(currentUser.name) } }",
  },
  workflowReturn: { body: "workflow W { create(h: H id): string { return currentUser.name } }" },
};
const PRINCIPAL_HOST =
  "aggregate H { name: string owner: guid operation rename(v: string) { name := v } }";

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

export const storageCells = (): Cell[] => typed("storage", STORAGE);

export function returnCells(): Cell[] {
  const host = "aggregate H { name: string cash: Cash colour: Colour }";
  const cells = Object.entries(RETURN_ENTRIES).flatMap(([entry, point]) =>
    Object.entries(RETURNS).map(([kind, r]) => {
      const p = point(r.type, r.value);
      const typedError = kind === "errorWithTypeField" ? "error Typed { type: string }" : "";
      return {
        id: `return/${entry}.${kind}`,
        source: system({
          ...p,
          body: `${host} ${RETURN_BODY} ${typedError} ${p.body}`,
        }),
      };
    }),
  );
  const params = Object.entries(EXTERN_PARAMS).map(([kind, type]) => ({
    id: `return/externParam.${kind}`,
    source: system({
      body: `aggregate H { name: string } payload P1 { a: int } payload P2 { b: int } payload Either = P1 or P2 event Placed { h: H id } queryHandler On(e: ${type}): string extern;`,
      routes: 'route POST "/on" -> C.On',
    }),
  }));
  return [...cells, ...params];
}

export const principalCells = (): Cell[] =>
  Object.entries(PRINCIPAL).map(([place, p]) => ({
    id: `currentUser/${place}`,
    source: system({ ...p, user: true, body: `${PRINCIPAL_HOST} ${p.body}` }),
  }));
