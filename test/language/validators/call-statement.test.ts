import { describe, expect, it } from "vitest";
import { bindUiApis } from "../../_helpers/bind-ui-apis.js";
import { validate } from "../../_helpers/versioned.js";

// A call statement (`<head>.<member>(…)` on a line of its own) is an `LValue`,
// not an expression.  The matrix below is every statement position against every
// kind of head: each cell is either a named refusal or a model that validates,
// and none is an internal error (`loom.ir-ill-formed`).

const HEADS = {
  undeclared: "Zork.bogus(k)",
  aggBogus: "Item.bogus(k)",
  aggGet: "Item.get(k)",
  aggAll: "Item.all()",
  aggCreate: 'Item.create(name: "a")',
  aggRemove: "Item.remove(k)",
  repoGet: "Items.get(k)",
  criterion: "Named.bogus(k)",
  enumName: "Color.bogus(k)",
  enumValue: "Red.bogus(k)",
  valueObject: "Money2.bogus(k)",
  event: "Happened.bogus(k)",
  projection: "Overview.bogus(k)",
  workflow: "Other.bogus(k)",
  command: "Cmd.bogus(k)",
  serviceBogus: "Svc.bogus(k)",
  serviceOp: "Svc.calc(k)",
  param: "k.bogus(k)",
  bare: "zork(k)",
} as const;
type Head = keyof typeof HEADS;

const POSITIONS = [
  "commandHandler",
  "queryHandler",
  "workflowCreate",
  "workflowOn",
  "workflowIf",
  "operation",
  "domainService",
  "pageAction",
  "unitTest",
  "contextTest",
] as const;
type Position = (typeof POSITIONS)[number];

/** A handler reads `k` off its request record. */
const recordRead = (s: string, record: string): string => s.replace(/\bk\b/g, `${record}.k`);

function model(pos: Position, s: string): string {
  const inContext: Partial<Record<Position, string>> = {
    commandHandler: `command H { k: Item id }  commandHandler H(cmd: H) { ${recordRead(s, "cmd")} }`,
    queryHandler: `query Q { k: Item id }  queryHandler Q(q: Q): int { ${recordRead(s, "q")} return 1 }`,
    workflowCreate: `workflow Flow { create(k: Item id) { ${s} } }`,
    workflowOn: `workflow Flow { owner: Item id  on(e: Happened) by e.k { let k = e.k ${s} } create(x: Item id) { owner := x } }`,
    workflowIf: `workflow Flow { create(k: Item id) { if true { ${s} } } }`,
    domainService: `domainService Calc { operation run(k: Item id) { ${s} } }`,
    contextTest: `test "c" { let k = "x" ${s} }`,
  };
  const operation = pos === "operation" ? `operation probe(k: Item id) { ${s} }` : "";
  const unit = pos === "unitTest" ? `test "u" { let k = "x" ${s} }` : "";
  const page =
    pos === "pageAction"
      ? `page P { route: "/p"  state { k: string = "a" }  action go() { ${s} }  body: Button { "Go", onClick: go } }`
      : `page P { route: "/p"  body: Button { "Go" } }`;
  return bindUiApis(`system S { subdomain D { context C has handlers {
    enum Color { Red, Green }
    valueObject Money2 { amount: int }
    event Happened { k: Item id }
    channel Ch { carries: Happened  retention: ephemeral }
    criterion Named(n: string) of Item = name == n
    command Cmd { id: Item id }
    aggregate Item has crud { name: string  derived display: string = name  ${operation}  ${unit} }
    projection Overview keyed by k { k: Item id  n: int  on(e: Happened) by e.k { n := 1 } }
    workflow Other { create(x: Item id) { let y = Item.get(x) } }
    domainService Svc { operation calc(x: Item id): int { return 1 } }
    ${inContext[pos] ?? ""}
  } }
  api A has routes(of: D)
  ui W { ${page} }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
  deployable w { platform: web targets: d ui: W design: shadcn port: 3000 } }`);
}

async function errors(src: string): Promise<{ code: string; message: string }[]> {
  const report = await validate(src);
  return report.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: String(d.code), message: d.message }));
}

const STMT = "loom.statement-receiver";
const NAME = "loom.unknown-name";
const VERB = "loom.repo-unknown-call";
const MEMBER = "loom.unresolved-member";
const PAGE_RECEIVER = "loom.method-call-unresolved-receiver";
const PAGE_OP = "loom.ui-api-operation-unknown";

/** The code a cell must carry, or `ok` for a statement the position accepts. */
function expected(pos: Position, head: Head): string {
  if (pos === "pageAction") {
    if (["workflow", "serviceBogus", "serviceOp"].includes(head)) return STMT;
    if (["aggBogus", "aggGet", "aggRemove"].includes(head)) return PAGE_OP;
    if (head === "aggCreate") return "loom.missing-effect-marker";
    // The ui is React on `shadcn`, where a page calls the api, not the aggregate.
    if (head === "aggAll") return "loom.ui-call-api-shaped";
    if (head === "param") return MEMBER;
    if (head === "bare") return "loom.unresolved-action-ref";
    return PAGE_RECEIVER;
  }
  const test = pos === "unitTest" || pos === "contextTest";
  const handler = ["commandHandler", "queryHandler"].includes(pos) || pos.startsWith("workflow");
  switch (head) {
    case "undeclared":
    case "repoGet":
      return NAME;
    case "aggBogus":
      return VERB;
    case "aggGet":
    case "aggAll":
      if (pos === "contextTest") return "ok";
      if (pos === "unitTest") return VERB;
      if (pos === "operation") return "loom.repository-access-outside-workflow";
      if (pos === "domainService") return "loom.domain-service-read-unsupported";
      return STMT;
    case "aggCreate":
      if (test) return "ok";
      // An operation and a domain service refuse a `create` by position.
      if (!handler) return "loom.workflow-create-position";
      return STMT;
    case "aggRemove":
      if (test) return VERB;
      if (pos === "operation") return "loom.repository-access-outside-workflow";
      if (pos === "domainService") return "loom.domain-service-no-repo-write";
      // `Item` has `crud`, so a command handler may delete.
      if (pos.startsWith("workflow")) return "loom.workflow-changes-aggregate";
      return pos === "queryHandler" ? "loom.query-handler-saves" : "ok";
    case "workflow":
      if (pos === "domainService") return "loom.domain-service-no-workflow-start";
      return handler ? "loom.handler-starts-workflow" : STMT;
    case "serviceOp":
      return "ok";
    case "param":
      return MEMBER;
    case "bare":
      if (pos === "operation") return "loom.unresolved-call";
      if (pos === "unitTest") return "loom.aggregate-test-context";
      if (pos === "contextTest") return "loom.test-statement-invalid";
      if (pos === "domainService") return STMT;
      return pos.startsWith("workflow")
        ? "loom.workflow-unrecognised-statement"
        : "loom.handler-unrecognised-statement";
    default:
      return STMT;
  }
}

describe("call statements — every position against every head", () => {
  it.each(POSITIONS)("%s", async (pos) => {
    expect(await errors(model(pos, ""))).toEqual([]);
    const wrong: string[] = [];
    for (const head of Object.keys(HEADS) as Head[]) {
      const codes = (await errors(model(pos, HEADS[head]))).map((e) => e.code);
      const want = expected(pos, head);
      const ok = want === "ok" ? codes.length === 0 : codes.includes(want);
      const internal = codes.some((c) => c === "loom.ir-ill-formed" || c === "loom.ir-internal");
      if (!ok || internal) wrong.push(`${head}: wanted ${want}, got ${codes.join(", ") || "ok"}`);
    }
    expect(wrong).toEqual([]);
  }, 180_000);

  it.each([
    ["commandHandler", "let x = Item.get(k)"],
    ["commandHandler", "let x = Item.find(k)"],
    ["commandHandler", 'let x = Item.all(Named("a"))'],
    ["commandHandler", 'let x = Item.create(name: "a")'],
    ["workflowCreate", 'send CreateItem { name: "a" }'],
    ["workflowIf", "let o = Item.get(k) send UpdateItem { id: k, name: o.name }"],
    ["contextTest", 'let x = Item.get("00000000-0000-0000-0000-000000000001")'],
    ["unitTest", 'let x = Item.create(name: "a")'],
  ] as const)("the fix the message recommends validates: %s `%s`", async (pos, s) => {
    expect(await errors(model(pos, s))).toEqual([]);
  });

  it("names the aggregate the author wrote, and the binding to write", async () => {
    const errs = await errors(model("workflowOn", "Item.get(k)"));
    expect(errs.map((e) => e.code)).toEqual([STMT]);
    expect(errs[0]!.message).toContain("`let x = Item.get(…)`");
    expect(errs[0]!.message).not.toContain("Items");
  });

  it("refuses a value's missing operation inside a workflow's nested block", async () => {
    const errs = await errors(model("workflowIf", "let o = Item.get(k) o.bogus()"));
    expect(errs.map((e) => e.code)).toEqual([MEMBER]);
  });

  it.each([
    'let a = Item.get("x")',
    'let a = Item.find("x")',
    "let a = Item.all()",
    'let a = Item.getBy(name: "x")',
    'let a = Item.findBy(name: "x")',
    'Item.remove("x")',
  ])("a unit test reads no repository: `%s`", async (s) => {
    const errs = await errors(model("unitTest", s));
    const unit = errs.filter((e) => e.code === VERB);
    expect(unit).toHaveLength(1);
    expect(unit[0]!.message).toContain("a unit test has none");
  });
});
