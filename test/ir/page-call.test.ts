// ---------------------------------------------------------------------------
// A page's call on an api operation (`NotesApi.createNote(title: "x")`).
//
// The call resolves against the operation set of the named api, so the IR
// carries its method, path and parameters; `loom.api-call-*` refuses an
// unknown operation, an argument that fills no parameter, and an api the
// page's backend does not serve.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { pageCallsOf } from "../../src/ir/plan/page-calls.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { diagCodes } from "../_helpers/diagnostics.js";
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const system = (call: string, frontend = "react") =>
  bindUiApis(`
system S {
  subdomain Notes {
    context NotesCtx has handlers {
      aggregate Note has crud { title: string }
    }
  }
  subdomain Tasks {
    context TasksCtx has handlers {
      aggregate Task has crud { name: string }
    }
  }
  api NotesApi has routes(of: Notes)
  api TasksApi has routes(of: Tasks)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  resource tasksState { for: TasksCtx, kind: state, use: db }
  deployable api {
    platform: node
    contexts: [NotesCtx]
    resources: [notesState]
    serves: NotesApi
    port: 3000
  }
  deployable tasksApi {
    platform: node
    contexts: [TasksCtx]
    resources: [tasksState]
    serves: TasksApi
    port: 3002
  }
  ui Web {
    framework: ${frontend}
    page Board {
      route: "/board"
      action go() { match await ${call} { } }
      body: Stack { Button { "Go", onClick: go } }
    }
  }
  deployable web { platform: web${designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
}
language Domain { term Note { plural: Notes } term Task { plural: Tasks } }
`);

async function lowered(src: string) {
  const { model, errors } = await parseString(src);
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return enrichLoomModel(lowerModel(model));
}

const codes = async (call: string) =>
  diagCodes(validateLoomModel(await lowered(system(call)))).filter((c) =>
    c.startsWith("loom.api-call-"),
  );

describe("a page's call on an api operation", () => {
  it("resolves against the api's operation set", async () => {
    const m = await lowered(system('NotesApi.createNote(title: "x")'));
    const ui = m.systems[0]!.uis[0]!;
    const [call] = pageCallsOf(ui, m.systems[0]!);
    expect(call?.api).toBe("NotesApi");
    expect(call?.resolved?.pageApiOp).toMatchObject({
      operationId: "createNote",
      method: "post",
      path: "/api/notes",
    });
    expect(await codes('NotesApi.createNote(title: "x")')).toEqual([]);
  });

  it("refuses an operation the api routes no such name for", async () => {
    expect(await codes('NotesApi.createNot(title: "x")')).toEqual([
      "loom.api-call-unknown-operation",
    ]);
  });

  it("answers the list read's emitted token with the name a caller writes", async () => {
    const diags = validateLoomModel(await lowered(system("NotesApi.allNote()")));
    const hit = diags.find((d) => d.code === "loom.api-call-unknown-operation");
    expect(hit?.message).toContain("The list read is `NotesApi.listNotes(");
  });

  it("serves a page only what a hand-written api routes", async () => {
    const byHand = system('NotesApi.createNote(title: "x")').replace(
      "api NotesApi has routes(of: Notes)",
      'api NotesApi { route GET "/notes" send NotesCtx.ListNotes }',
    );
    const diags = validateLoomModel(await lowered(byHand));
    expect(diagCodes(diags).filter((c) => c.startsWith("loom.api-call-"))).toEqual([
      "loom.api-call-unknown-operation",
    ]);
    const list = byHand.replace('createNote(title: "x")', "listNotes()");
    expect(
      diagCodes(validateLoomModel(await lowered(list))).filter((c) =>
        c.startsWith("loom.api-call-"),
      ),
    ).toEqual([]);
  });

  it("refuses a positional argument, an unknown name and a missing parameter", async () => {
    expect(await codes('NotesApi.createNote("x")')).toContain("loom.api-call-argument");
    expect(await codes('NotesApi.createNote(title: "x", colour: "r")')).toEqual([
      "loom.api-call-argument",
    ]);
    expect(await codes("NotesApi.createNote()")).toEqual(["loom.api-call-argument"]);
  });

  it("takes the paging controls on a paged find, and only there", async () => {
    expect(await codes('NotesApi.listNotes(page: 2, pageSize: 10, sortKey: "title")')).toEqual([]);
    expect(await codes('NotesApi.getNoteById(id: "n-1", page: 2)')).toEqual([
      "loom.api-call-argument",
    ]);
  });

  it("refuses a write whose result the action drops", async () => {
    const src = system('NotesApi.createNote(title: "x")').replace(
      'action go() { match await NotesApi.createNote(title: "x") { } }',
      'action go() { NotesApi.createNote(title: "x") }',
    );
    const found = validateLoomModel(await lowered(src)).map((d) => d.code);
    expect(found).toContain("loom.api-call-unmatched");
    // The same call as the subject of a `match await` is matched.
    expect(await codes('NotesApi.createNote(title: "x")')).not.toContain("loom.api-call-unmatched");
  });

  it("refuses a write in every position that sends nothing", async () => {
    const write = 'NotesApi.createNote(title: "x")';
    const matched = `action go() { match await ${write} { } }`;
    const positions: Record<string, [string, string]> = {
      "bound to a let": [`action go() { let r = ${write} }`, "go"],
      "bound to a let inside an arm": [
        `action go() { match await ${write} { Ok => { let r = ${write} } } }`,
        "go",
      ],
      "an argument": [`action go() { toast(${write}) }`, "go"],
      "a handler written in the body": [matched, `e => { let r = ${write} }`],
    };
    for (const [position, [action, onClick]] of Object.entries(positions)) {
      const src = system(write)
        .replace(matched, action)
        .replace("onClick: go", `onClick: ${onClick}`);
      const found = validateLoomModel(await lowered(src)).map((d) => d.code);
      expect(found, position).toContain("loom.api-call-unmatched");
    }
    const read = system(write).replace(
      matched,
      'action go() { let r = NotesApi.getNoteById(id: "n-1") }',
    );
    expect(diagCodes(validateLoomModel(await lowered(read)))).not.toContain(
      "loom.api-call-unmatched",
    );
  });

  it("refuses an api the page's backend does not serve (the planted leak)", async () => {
    // Said once, at the binding: the call itself adds nothing to it.
    const { errors } = await parseString(system('TasksApi.createTask(name: "x")'));
    expect(errors.join("\n")).toContain("Deployable 'api' does not 'serves: TasksApi'");
  });

  it("refuses the call on every frozen frontend", async () => {
    for (const frontend of ["vue", "svelte", "angular"]) {
      const found = validateLoomModel(
        await lowered(system('NotesApi.createNote(title: "x")', frontend)),
      ).filter((d) => d.code === "loom.target-frozen-unsupported");
      expect(found.map((d) => d.message).join("\n"), frontend).toContain("api operation");
    }
  });
});

describe("an api operation named as an OperationForm operand", () => {
  const form = (body: string) =>
    bindUiApis(`
system S {
  subdomain Sales {
    context SalesCtx has handlers {
      aggregate Order is optimisticallyConcurrent, has crud {
        status: string
        operation ship(carrier: string) { status := carrier }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], resources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: react
    page Board(id: Order id) {
      route: "/board/:id"
      body: ${body}
    }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } }
`);
  const problems = async (body: string) =>
    validateLoomModel(await lowered(form(body)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("takes the operation by name", async () => {
    expect(await problems("Stack { OperationForm { SalesApi.shipOrder(id: id) } }")).toEqual([]);
  });

  it("refuses an aggregate's operation that names no record", async () => {
    expect(await problems("Stack { OperationForm { SalesApi.shipOrder } }")).toEqual([
      "loom.api-call-argument",
    ]);
  });

  it("refuses a destroy that names no record, and takes one that does", async () => {
    expect(await problems("Stack { DestroyForm { SalesApi.destroyOrder } }")).toEqual([
      "loom.api-call-argument",
    ]);
    expect(await problems("Stack { DestroyForm { SalesApi.destroyOrder(id: id) } }")).toEqual([]);
  });

  it.each([
    [
      "names the form that was written",
      "OperationForm { SalesApi.destroyOrder }",
      /`OperationForm \{ SalesApi\.destroyOrder\(id: id\) \}` for the record at the page's `:id`/,
    ],
    [
      "says once that an id has no name",
      "DestroyForm { SalesApi.destroyOrder(id) }",
      /with a positional argument/,
    ],
  ])("%s", async (_, body, text) => {
    const found = validateLoomModel(await lowered(form(`Stack { ${body} }`)))
      .filter((d) => d.severity === "error")
      .map((d) => d.message);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(text);
  });

  it.each([
    ["DestroyForm", "SalesApi.shipOrder(id: id)"],
    ["CreateForm", "SalesApi.shipOrder(id: id)"],
    ["WorkflowForm", "SalesApi.shipOrder(id: id)"],
  ])("a %s over another write is refused once, with the form that takes it", async (name, call) => {
    const messages = async (body: string) =>
      validateLoomModel(await lowered(form(`Stack { ${body} }`)))
        .filter((d) => d.severity === "error")
        .map((d) => d.message);
    const found = await messages(`${name} { ${call} }`);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`Write \`OperationForm { ${call} }\``);
    expect(await messages(`OperationForm { ${call} }`)).toEqual([]);
  });

  it.each([
    "CreateForm { SalesApi.createOrder, then: THEN }",
    "OperationForm { SalesApi.shipOrder(id: id), then: THEN }",
    "DestroyForm { SalesApi.destroyOrder(id: id), then: THEN }",
  ])("takes one effect after the write: %s", async (written) => {
    const found = async (then: string) =>
      validateLoomModel(await lowered(form(`Stack { ${written.replace("THEN", then)} }`)))
        .filter((d) => d.severity === "error")
        .map((d) => d.message);
    expect(await found('toast("done")')).toEqual([]);
    expect(await found('navigate("/")')).toEqual([]);
    for (const other of ['Text { "x" }', '"x"', "id"]) {
      expect(await found(other)).toEqual([
        expect.stringContaining("`navigate(<Page>)`, `toast(<text>)`"),
      ]);
    }
  });

  it("tells a component to take the id as a parameter", async () => {
    const component = (params: string, id: string) =>
      form(
        "QueryView { of: SalesApi.getOrderById(id: id), single: true, data: o => Text { o.status } }",
      ).replace(
        "    page Board",
        `    component Tools(${params}) { body: DestroyForm { SalesApi.destroyOrder${id} } }\n    page Board`,
      );
    const errors = async (src: string) =>
      validateLoomModel(await lowered(src))
        .filter((d) => d.severity === "error")
        .map((d) => d.message);
    const found = await errors(component("note: string", ""));
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("an `id: Order id` the component takes as a parameter");
    expect(await errors(component("id: Order id", "(id: id)"))).toEqual([]);
  });

  it("refuses the page's id on a page whose route has none", async () => {
    const src = form("Stack { OperationForm { SalesApi.shipOrder(id: id) } }")
      .replace("page Board(id: Order id)", "page Board")
      .replace('"/board/:id"', '"/board"');
    const found = validateLoomModel(await lowered(src)).filter((d) => d.severity === "error");
    expect(found.map((d) => d.code)).toEqual(["loom.op-form-needs-route-id"]);
  });

  it("refuses the same name anywhere else", async () => {
    expect(await problems("Stack { Text { SalesApi.shipOrder } }")).toContain(
      "loom.api-call-argument",
    );
  });

  it("refuses a name that is not a write on an aggregate", async () => {
    expect(await problems("Stack { OperationForm { SalesApi.getOrderById } }")).toEqual([
      "loom.page-primitive-arg-invalid",
    ]);
  });
});

describe("an explicit permission probe on an api write", () => {
  const page = (cond: string, frontend = "react") =>
    bindUiApis(`
system S {
  subdomain Sales {
    context SalesCtx has handlers {
      aggregate Order has crud {
        status: string
        operation ship(carrier: string) when status == "new" { status := carrier }
        operation note(text: string) { status := text }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], resources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: ${frontend}
    page Board(id: Order id) {
      route: "/board/:id"
      body: Button { "Ship", disabled: ${cond} }
    }
  }
  deployable web { platform: web${frontend === "react" ? ", design: shadcn" : designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } }
`);
  const problems = async (cond: string, frontend?: string) =>
    validateLoomModel(await lowered(page(cond, frontend)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("reads the api's routed probe", async () => {
    expect(await problems('not (can SalesApi.shipOrder(id: "o-1"))')).toEqual([]);
  });

  it("refuses a write the api routes no probe for", async () => {
    expect(await problems('not (can SalesApi.noteOrder(id: "o-1"))')).toEqual([
      "loom.api-call-unrouted-probe",
    ]);
  });

  it("refuses the probe on a frozen frontend", async () => {
    expect(await problems('not (can SalesApi.shipOrder(id: "o-1"))', "vue")).toContain(
      "loom.target-frozen-unsupported",
    );
  });
});

describe("an OperationForm's onResult arms", () => {
  const form = (formArgs: string) =>
    bindUiApis(`
system S {
  subdomain Sales {
    context SalesCtx has handlers {
      error Rejected { reason: string }
      aggregate Order is optimisticallyConcurrent, has crud {
        status: string
        operation ship(carrier: string): Order or Rejected {
          status := carrier
          return this
        }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], resources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: react
    page Board(id: Order id) {
      route: "/board/:id"
      body: Stack { OperationForm { ${formArgs} } }
    }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } }
`);
  const problems = async (formArgs: string) =>
    validateLoomModel(await lowered(form(formArgs)))
      .filter((d) => d.severity === "error")
      .map((d) => `${d.code}: ${d.message}`);

  it("takes a toast for the success and the error variant", async () => {
    expect(
      await problems(
        'SalesApi.shipOrder(id: id), onResult: r => match r { Order o => toast("Shipped"), Rejected e => toast(e.reason) }',
      ),
    ).toEqual([]);
  });

  it("refuses a toast that reads a page state", async () => {
    // The arm runs inside the form's dialog, a component of its own.
    const src = form(
      "SalesApi.shipOrder(id: id), onResult: r => match r { Order o => toast(who), Rejected e => toast(e.reason) }",
    ).replace('route: "/board/:id"', 'route: "/board/:id"\n      state { who: string = "me" }');
    const found = validateLoomModel(await lowered(src))
      .filter((d) => d.severity === "error")
      .map((d) => d.message);
    expect(found.join("\n")).toMatch(/cannot read 'who'/);
  });

  it("refuses an arm that is not a form effect", async () => {
    const found = await problems(
      "SalesApi.shipOrder(id: id), onResult: r => match r { Order o => 1, Rejected e => toast(e.reason) }",
    );
    expect(found.join("\n")).toMatch(/loom\.api-call-argument: .*neither/);
  });

  it("warns, and does not refuse, when no arm answers the error variant", async () => {
    const src = form(
      'SalesApi.shipOrder(id: id), onResult: r => match r { Order o => toast("Shipped") }',
    );
    const found = validateLoomModel(await lowered(src)).filter(
      (d) => d.code === "loom.match-non-exhaustive",
    );
    expect(found.map((d) => d.severity)).toEqual(["warning"]);
  });

  it("refuses a form over a T-or-E write that leaves the result unmatched", async () => {
    const found = await problems("SalesApi.shipOrder(id: id)");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^loom\.unhandled-result: .*drops its Rejected case/);
    // The aggregate-shaped form is refused on the reference pair, not for its result.
    const shaped = await problems("of: Order, op: ship");
    expect(shaped).toHaveLength(1);
    expect(shaped[0]).toMatch(/^loom\.ui-call-api-shaped/);
  });

  it("refuses onResult on a form that names no api operation", async () => {
    const found = await problems(
      'of: Order, op: ship, onResult: r => match r { Order o => toast("x") }',
    );
    expect(found.join("\n")).toMatch(/loom\.api-call-argument: .*names an api operation/);
  });
});

describe("an explicit api route a page links to", () => {
  const model = (body: string, frontend = "react") =>
    bindUiApis(
      `system S {
  subdomain Sales {
    context SalesCtx has handlers {
      aggregate Order is optimisticallyConcurrent, has crud { customerId: string }
      criterion OrdersByCustomer(customerId: string) of Order = this.customerId == customerId
      query ListOrdersByCustomer { customerId: string }
      queryHandler ListOrdersByCustomer(q: ListOrdersByCustomer): Order[] {
        let r = Order.all(OrdersByCustomer(q.customerId))
        return r
      }
    }
  }
  api SalesApi has routes(of: Sales) {
    route GET "/orders/by_customer/{customerId}" send SalesCtx.ListOrdersByCustomer
  }
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], resources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: react
    page Board {
      route: "/board"
      body: __BODY__
    }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}

language Domain { term Order { plural: Orders } }
`
        .replace("__BODY__", body)
        .replace("framework: react", `framework: ${frontend}`)
        .replace(
          "platform: web, design: shadcn",
          `platform: web${frontend === "react" ? ", design: shadcn" : designClauseFor(frontend)}`,
        ),
    );
  const problems = async (body: string, frontend?: string) =>
    validateLoomModel(await lowered(model(body, frontend)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);
  const link = 'Anchor { "Export", href: SalesApi.listOrdersByCustomer(customerId: "c1") }';

  it("resolves the route by its handler's id", async () => {
    expect(await problems(link)).toEqual([]);
  });

  it("refuses a route no call names", async () => {
    expect(
      await problems("Text { SalesApi.listOrdersByCustomer(customerId: 1, nope: 2).count }"),
    ).toContain("loom.api-call-argument");
  });

  it("refuses an href that is no api route", async () => {
    expect(await problems('Anchor { "x", href: "/somewhere" }')).toContain(
      "loom.api-call-argument",
    );
  });

  it("checks the route's arguments like any call", async () => {
    expect(await problems('Anchor { "x", href: SalesApi.listOrdersByCustomer() }')).toContain(
      "loom.api-call-argument",
    );
  });

  it("refuses the link on a frozen frontend", async () => {
    expect(await problems(link, "vue")).toContain("loom.target-frozen-unsupported");
  });
});

describe("a page action called with arguments", () => {
  const page = (body: string, frontend = "react") =>
    bindUiApis(`
system S {
  subdomain Sales {
    context SalesCtx has handlers {
      aggregate Order has crud {
        status: string
        operation ship(carrier: string) { status := carrier }
      }
    }
  }
  api SalesApi has routes(of: Sales)
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], resources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: ${frontend}
    store Desk {
      state { last: string = "" }
      action hold(id: string) { last := id }
      action clear() { last := "" }
    }
    component Tile(onPick: action(Order)) { body: Text { "tile" } }
    page Board {
      route: "/board"
      state { note: string = "" }
      action ship(id: Order id) {
        match await SalesApi.shipOrder(id: id, carrier: "dhl") {
          Ok => { note := "ok" }
          else => { note := "no" }
        }
      }
      body: Stack { Text { note }, ${body} }
    }
  }
  deployable web { platform: web${frontend === "react" ? ", design: shadcn" : designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
}
language Domain { term Order { plural: Orders } }
`);
  const problems = async (body: string, frontend?: string) =>
    validateLoomModel(await lowered(page(body, frontend)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("hands a button its action's arguments", async () => {
    expect(await problems('Button { "Ship", onClick: ship("o-1") }')).toEqual([]);
  });

  it("refuses the wrong number of arguments", async () => {
    const { errors } = await parseString(page('Button { "Ship", onClick: ship("a", "b") }'));
    expect(errors).toEqual([expect.stringContaining("Action 'ship' expects 1 argument, got 2")]);
  });

  it("treats a store's action like the page's own", async () => {
    expect(await problems('Button { "Hold", onClick: Desk.hold("o-1") }')).toEqual([]);
    expect(await problems('Button { "Clear", onClick: Desk.clear }')).toEqual([]);
    // What the store declares, but not as an action.
    expect(await problems('Button { "Hold", onClick: Desk.last }')).toEqual([
      "loom.unresolved-action-ref",
    ]);
    // What it does not declare is no member of it.
    for (const call of ["Desk.nope", 'Desk.nope("a")']) {
      const { errors } = await parseString(page(`Button { "Hold", onClick: ${call} }`));
      expect(errors, call).toEqual([expect.stringContaining("'nope' is not a member of 'Desk'")]);
    }
  });

  it("refuses a button naming an action that takes a parameter", async () => {
    for (const call of ["ship", "Desk.hold"]) {
      expect(await problems(`Button { "Ship", onClick: ${call} }`), call).toEqual([
        "loom.action-payload-mismatch",
      ]);
    }
  });

  it("refuses arguments in a component's callback slot", async () => {
    for (const call of ['ship("a")', 'Desk.hold("a")']) {
      expect(await problems(`Tile { onPick: ${call} }`), call).toEqual([
        "loom.action-payload-mismatch",
      ]);
    }
  });

  it("refuses arguments in any slot but a button's onClick", async () => {
    expect(await problems('OperationForm { of: Order, op: ship, onSubmit: ship("a") }')).toContain(
      "loom.action-payload-mismatch",
    );
  });

  it("refuses the call on a frozen frontend", async () => {
    // An action that calls no api, so only the arguments are post-freeze.
    const src = bindUiApis(
      page('Button { "Ship", onClick: ship("o-1") }', "vue").replace(
        /match await[\s\S]*?\n {8}\}\n/,
        'note := "x"\n',
      ),
    );
    const found = validateLoomModel(await lowered(src)).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(found.map((d) => d.message).join("\n")).toContain("page action called with arguments");
  });
});

describe("a link to a route that binds wire names", () => {
  const model = (route: string, link: string) =>
    bindUiApis(`system S {
  subdomain Sales {
    context SalesCtx has handlers {
      aggregate Order has crud { customerId: string }
      response OrdersCsv { content: string  name: string }
      query ExportOrders { code: string  since: string  trace: string? }
      queryHandler ExportOrders(q: ExportOrders): OrdersCsv extern requires true;
    }
  }
  api SalesApi has routes(of: Sales) {
    ${route}
  }
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], resources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: react
    page Board {
      route: "/board"
      body: ${link}
    }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}

language Domain { term Order { plural: Orders } }
`);
  const link = 'Anchor { "Export", href: SalesApi.exportOrders(code: "c1", since: "2026-01-01") }';

  it("carries each slot's wire name to the link", async () => {
    const m = await lowered(
      model(
        'route GET "/orders/{c}.csv" send SalesCtx.ExportOrders { code: path "c", since: query "from_date", trace: query "t" } reply { content: raw body "text/csv", name: attachment }',
        link,
      ),
    );
    expect(validateLoomModel(m).filter((d) => d.severity === "error")).toEqual([]);
    const call = pageCallsOf(m.systems[0]!.uis[0]!, m.systems[0]!)[0]!;
    expect(call.resolved?.pageApiOp.params).toEqual([
      expect.objectContaining({ name: "code", location: "path", wire: "c" }),
      expect.objectContaining({ name: "since", location: "query", wire: "from_date" }),
      expect.objectContaining({ name: "trace", location: "query", wire: "t" }),
    ]);
  });

  it("refuses a link to a route that reads a header", async () => {
    const m = await lowered(
      model(
        'route GET "/orders.csv" send SalesCtx.ExportOrders { trace: header "X-Trace" } reply { content: raw body "text/csv", name: attachment }',
        link,
      ),
    );
    const msgs = validateLoomModel(m)
      .filter((d) => d.code === "loom.api-call-argument")
      .map((d) => d.message);
    expect(msgs.join("\n")).toContain("reads 'trace' from outside its path and query string");
  });
});

describe("a page reads an explicit route", () => {
  const model = (apiBody: string, body: string, frontend = "react") =>
    bindUiApis(`system S {
  subdomain Sales {
    context SalesCtx has handlers {
      aggregate Order has crud { customerId: string }
      response OrdersCsv { content: string  name: string }
      response Target { url: string }
      query ExportOrders { code: string }
      query Go { code: string }
      queryHandler ExportOrders(q: ExportOrders): OrdersCsv extern requires true;
      queryHandler Go(q: Go): Target { return Target { url: "/landing/" + q.code } }
      criterion OrdersByCustomer(customerId: string) of Order = this.customerId == customerId
      query ListByCustomer { customerId: string }
      queryHandler ListByCustomer(q: ListByCustomer): Order[] {
        let r = Order.all(OrdersByCustomer(q.customerId))
        return r
      }
      command Touch { customerId: string }
      commandHandler Touch(cmd: Touch): Order[] extern requires true;
    }
  }
  api SalesApi has routes(of: Sales) {
    ${apiBody}
  }
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], resources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: ${frontend}
    page Board {
      route: "/board"
      body: ${body}
    }
  }
  deployable web { platform: web${frontend === "react" ? ", design: shadcn" : designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
}

language Domain { term Order { plural: Orders } }
`);
  const reasons = async (apiBody: string, body: string, frontend?: string) =>
    validateLoomModel(await lowered(model(apiBody, body, frontend)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);
  const msgs = async (apiBody: string, body: string) =>
    validateLoomModel(await lowered(model(apiBody, body)))
      .filter((d) => d.code === "loom.api-call-argument")
      .map((d) => d.message)
      .join("\n");
  const json = 'route GET "/orders/by_customer/{customerId}" send SalesCtx.ListByCustomer';
  const read = 'QueryView { of: SalesApi.listByCustomer(customerId: "c1") }';

  it("admits a read of a GET route that answers JSON", async () => {
    expect(await reasons(json, read)).toEqual([]);
  });

  it("refuses a read of a raw-body route", async () => {
    const api =
      'route GET "/orders.csv" send SalesCtx.ExportOrders { code: query "c" } reply { content: raw body "text/csv", name: attachment }';
    expect(await msgs(api, 'QueryView { of: SalesApi.exportOrders(code: "c") }')).toMatch(
      /raw body/,
    );
  });

  it("refuses a read of a redirecting route", async () => {
    const api =
      'httpStatus Go -> 302\n    route GET "/s/{code}" send SalesCtx.Go { code: path "code" } reply { url: header "Location" }';
    expect(await msgs(api, 'QueryView { of: SalesApi.go(code: "c") }')).toMatch(/redirect/);
  });

  it("refuses a read of a route that is not a GET", async () => {
    expect(
      await reasons(
        'route POST "/touch/{customerId}" send SalesCtx.Touch',
        'QueryView { of: SalesApi.touch(customerId: "c") }',
      ),
    ).toContain("loom.api-call-argument");
  });

  it("refuses the read on a frozen frontend", async () => {
    expect(await reasons(json, read, "vue")).toContain("loom.target-frozen-unsupported");
  });
});
