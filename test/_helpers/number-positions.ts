// Every position where a bare number may stand for a `money`, a `decimal` or a `long`.
//
// One table for the two sides that have to agree: the validators admit the number
// (`canPromoteLiteralTo`), and the lowering writes it as a literal of the declared type.
// A position admitted and not converted reaches the generated code as a plain number where
// a decimal object is called.  `admittedBy` names the validator that admits it, and
// `test/language/typing/number-positions.test.ts` holds every one of them to a row here.

export interface NumberPosition {
  readonly what: string;
  /** The check of `src/language/validators/` that admits the number. */
  readonly admittedBy?: string;
  /** Members, by where they go.  `T` is the type and `N` the number. */
  readonly root?: string;
  readonly agg?: string;
  readonly ctx?: string;
  readonly routes?: string;
  readonly page?: string;
  readonly ui?: string;
  readonly deployable?: string;
  /** The types the position can declare, where a rule of its own refuses another. */
  readonly types?: readonly string[];
  /** The issue for a position that admits any value, a text too. */
  readonly unjudged?: string;
}

const FN = "function own(m: T): T = m";
const handler = (body: string): Pick<NumberPosition, "ctx" | "routes"> => ({
  ctx: `command Run { h: H id }  commandHandler Run(cmd: Run): int { let r = H.get(cmd.h) ${body} return 1 }`,
  routes: 'route POST "/run/{h}" send C.Run',
});

export const NUMBER_POSITIONS: readonly NumberPosition[] = [
  // Declarations.
  { what: "a field's default", admittedBy: "checkPropertyDefault", agg: "f: T = N" },
  {
    what: "a parameter's default",
    admittedBy: "checkParameterDefault",
    agg: "operation go(m: T = N) { amt := m }",
  },
  { what: "a derived value", admittedBy: "checkDerived", agg: "derived d: T = N" },
  { what: "a function's body", admittedBy: "checkFunction", agg: "function f(): T = N" },
  {
    what: "a root function's body",
    admittedBy: "checkTopLevelFunctions",
    root: "function top(): T = N",
    agg: "derived d: T = top()",
  },
  {
    what: "a typed `let`",
    admittedBy: "checkLetAnnotations",
    agg: "operation go() { let z: T = N  amt := z }",
  },
  {
    what: "a page's state",
    admittedBy: "checkStateInit",
    page: "state { m: T = N } body: Text { `{m}` }",
  },
  // Answers.
  {
    what: "a function block's `return`",
    admittedBy: "checkFunctionBlock",
    agg: "function f(b: bool): T { if b { return amt } return N }",
  },
  {
    what: "an operation's `return`",
    admittedBy: "checkReturns",
    agg: "operation go(b: bool): T { if b { return amt } return N }",
  },
  {
    what: "a service's `return`",
    admittedBy: "checkReturns",
    ctx: "domainService Svc { operation s(b: bool): T { return N } }",
  },
  {
    what: "a query handler's `return`",
    admittedBy: "checkReturns",
    ctx: "query Q { h: H id }  queryHandler Q(q: Q): T { return N }",
    routes: 'route GET "/q/{h}" send C.Q',
  },
  {
    what: "a workflow starter's `return`",
    admittedBy: "checkWorkflowCreateReturn",
    // Its route answers no money and no decimal.
    types: ["long"],
    ctx: "workflow W { create(h: H id): T { let r = H.get(h)  send Do { h: r.id, amt: r.amt }  return N } }",
  },
  {
    what: "an arm beside one of the type",
    admittedBy: "checkFunction",
    agg: "function f(b: bool): T = match { b => amt else => N }",
  },
  // Arguments.
  {
    what: "a function's argument",
    admittedBy: "checkCallChain",
    agg: `${FN} derived d: T = own(N)`,
  },
  {
    what: "a function's argument, by name",
    admittedBy: "checkCallChain",
    agg: `${FN} derived d: T = this.own(m: N)`,
  },
  {
    what: "a root function's argument",
    admittedBy: "checkCallChain",
    root: "function same(m: T): T = m",
    agg: "derived d: T = same(N)",
  },
  {
    what: "a private operation's argument",
    admittedBy: "checkCallStmt",
    agg: "private operation inner(m: T) { amt := m } operation go() { inner(N) }",
  },
  {
    what: "an operation's argument",
    admittedBy: "checkLocalMemberCallStmt",
    ...handler("r.set(N)"),
  },
  {
    what: "an operation's argument, by name",
    admittedBy: "checkLocalMemberCallStmt",
    ...handler("r.set(to: N)"),
  },
  {
    what: "an argument of a call in an expression",
    admittedBy: "checkCallChain",
    agg: FN,
    ...handler("let z = r.own(N)  r.set(z)"),
  },
  {
    what: "a service's argument",
    admittedBy: "checkDeclarationCall",
    ctx: `domainService Svc { operation s(m: T): T { return m } } ${handler("let z = Svc.s(N)  r.set(z)").ctx}`,
    routes: handler("").routes!,
  },
  {
    what: "a criterion's argument",
    admittedBy: "checkCallChain",
    ctx: "criterion Over(m: T) of H = this.amt > m query Q { h: H id }  queryHandler Q(q: Q): int { return H.all(Over(N)).count }",
    routes: 'route GET "/q/{h}" send C.Q',
  },
  {
    what: "a policy's argument",
    admittedBy: "checkCallChain",
    ctx: "policy Rich(m: T): bool = m > 5",
    agg: "operation go() requires Rich(N) { amt := amt }",
  },
  {
    what: "a port's argument",
    admittedBy: "checkDeclarationCall",
    ctx: `port Bank { read quote(m: T): T } ${handler("let z = Bank.quote(N)  r.set(z)").ctx}`,
    deployable: "adapters: [Desk],",
    routes: handler("").routes!,
  },
  {
    what: "a port's argument, in a call of its own",
    admittedBy: "checkDeclarationCall",
    ctx: `port Bank { effect ping(m: T) } ${handler("Bank.ping(N)").ctx}`,
    deployable: "adapters: [Desk],",
    routes: handler("").routes!,
  },
  {
    what: "a service's argument, in a call of its own",
    admittedBy: "checkDeclarationCall",
    ctx: `domainService Svc { operation s(m: T): T { return m } } ${handler("Svc.s(N)").ctx}`,
    routes: handler("").routes!,
  },
  {
    what: "a scalar function's argument",
    admittedBy: "checkIntrinsicCalls",
    agg: "derived d: T = amt.max(N)",
  },
  {
    what: "a collection function's argument",
    admittedBy: "checkCollectionCall",
    agg: "all: T[] derived d: bool = all.contains(N)",
  },
  {
    what: "a matcher's argument",
    admittedBy: "checkMatcherArgTypes",
    agg: 'test "t" { let h = H.create(amt: 1)  expect(h.amt).toBe(N) }',
  },
  {
    what: "a component's argument",
    admittedBy: "checkComponentPropTypes",
    ui: "component Tag(m: T) { body: Text { `{m}` } }",
    page: "body: Tag { m: N }",
  },
  {
    what: "a page's argument in a link",
    admittedBy: "checkPageLinks",
    ui: 'page Q(m: T) { route: "/q/:m" body: Text { `{m}` } }',
    page: 'body: Anchor { "go", to: Q(N) }',
  },
  {
    what: "a store action's argument",
    admittedBy: "checkStoreActionCallArgs",
    ui: "store Cart { state { m: T = 1 } action put(v: T) { m := v } }",
    page: 'action go() { Cart.put(N) } body: Button { "b", onClick: go }',
  },
  {
    what: "what a component fires",
    admittedBy: "checkFiredAction",
    ui: 'component Pick(done: action(T)) { action go() { done(N) } body: Button { "p", onClick: go } }',
    page: "state { m: T = 1 } action put(v: T) { m := v } body: Pick { done: put }",
  },
  {
    what: "a page action's argument",
    admittedBy: "checkFiredAction",
    page: 'state { m: T = 1 } action put(v: T) { m := v } action go() { put(N) } body: Button { "b", onClick: go }',
  },
  {
    what: "a key's value",
    admittedBy: "checkRepositoryRead",
    agg: "code: T unique (code)",
    ctx: "query Q { h: H id }  queryHandler Q(q: Q): int { let r = H.getBy(code: N) return 1 }",
    routes: 'route GET "/q/{h}" send C.Q',
  },
  // Fields of a record built or changed.
  {
    what: "a new row's field",
    admittedBy: "checkFactoryCreateFieldTypes",
    ...handler("let n = H.create(amt: N)"),
  },
  {
    what: "a value object's field",
    admittedBy: "checkConstruction",
    root: "valueObject V { a: T }",
    agg: "derived v: V = V { a: N }",
  },
  {
    what: "a changed copy's field",
    admittedBy: "checkWith",
    root: "valueObject V { a: T  b: int }",
    agg: "v: V operation go() { v := v with { a: N } }",
  },
  { what: "an assignment", admittedBy: "checkAssignment", agg: "operation go() { amt := N }" },
  {
    what: "a sum into a fold's total",
    admittedBy: "checkAssignment",
    ctx: "projection Pr keyed by h { h: H id  t: T = 0  on(e: Paid) { t += N } }",
  },
  {
    what: "an event's field",
    admittedBy: "checkEmit",
    agg: "operation go() { emit Paid { h: id, amt: N } }",
  },
  {
    what: "a sent command's field",
    admittedBy: "checkSendFields",
    ctx: "workflow W { h: H id create(e: Paid) by e.h { send Do { h: e.h, amt: N } } }",
  },
  {
    what: "a projection's column",
    admittedBy: "checkProjectionSelects",
    ctx: "projection Pr { a: T from H as h select a = N }",
  },
  {
    what: "a seed row's field",
    admittedBy: "checkSeedRow",
    ctx: "seed default { H { amt: N } }",
  },
  {
    what: "an optional field of a seed row",
    admittedBy: "checkSeedRow",
    agg: "o: T?",
    ctx: "seed default { H { amt: 1, o: N } }",
  },
];

/** The model that holds `p`, with `number` where it stands. */
export function numberModel(p: NumberPosition, type: string, number: string): string {
  const put = (text = ""): string => text.replace(/\bT\b/g, type).replace(/\bN\b/g, number);
  const ui = p.page !== undefined;
  return `${put(p.root)}
system S {
  user { id: guid }
  auth { provider: keycloak  enforcement: opt }
  subdomain D { context C has handlers {
    event Paid { h: H id  amt: ${type} }
    command Do { h: H id  amt: ${type} }
    commandHandler DoH(c: Do) { let r = H.get(c.h)  r.set(c.amt) }
    aggregate H has crud { amt: ${type}  operation set(to: ${type}) { amt := to } ${put(p.agg)} }
    ${put(p.ctx)}
  } }
  api A has routes(of: D) { route POST "/do" send C.Do ${put(p.routes)} }
  ${p.deployable ? "adapter Desk for C.Bank" : ""}
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ${ui ? `ui Web { ${put(p.ui)} page P { route: "/p" ${put(p.page)} } }` : ""}
  deployable d { platform: node, ${put(p.deployable)} contexts: [C], dataSources: [st], serves: A, port: 4000, auth: required }
  ${ui ? "deployable w { platform: web, targets: d, ui: Web, port: 3000, design: shadcn }" : ""}
}
language L { term H { plural: Hs } }`;
}
