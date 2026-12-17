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
import { parseString } from "../_helpers/parse.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";

const system = (call: string, frontend = "react") => `
system S {
  subdomain Notes {
    context NotesCtx with scaffoldHandlers {
      aggregate Note with crudish { title: string }
      repository Notes for Note { }
    }
  }
  subdomain Tasks {
    context TasksCtx with scaffoldHandlers {
      aggregate Task with crudish { name: string }
      repository Tasks for Task { }
    }
  }
  api NotesApi with scaffoldApi(of: Notes)
  api TasksApi with scaffoldApi(of: Tasks)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  resource tasksState { for: TasksCtx, kind: state, use: db }
  deployable api {
    platform: node
    contexts: [NotesCtx]
    dataSources: [notesState]
    serves: NotesApi
    port: 3000
  }
  deployable tasksApi {
    platform: node
    contexts: [TasksCtx]
    dataSources: [tasksState]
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
}`;

async function lowered(src: string) {
  const { model, errors } = await parseString(src);
  if (errors.length) throw new Error(`unexpected parse errors:\n${errors.join("\n")}`);
  return enrichLoomModel(lowerModel(model));
}

const codes = async (call: string) =>
  validateLoomModel(await lowered(system(call)))
    .filter((d) => d.code.startsWith("loom.api-call-"))
    .map((d) => d.code);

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

  it("refuses a positional argument, an unknown name and a missing parameter", async () => {
    expect(await codes('NotesApi.createNote("x")')).toContain("loom.api-call-argument");
    expect(await codes('NotesApi.createNote(title: "x", colour: "r")')).toEqual([
      "loom.api-call-argument",
    ]);
    expect(await codes("NotesApi.createNote()")).toEqual(["loom.api-call-argument"]);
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

  it("refuses an api the page's backend does not serve (the planted leak)", async () => {
    expect(await codes('TasksApi.createTask(name: "x")')).toEqual(["loom.api-call-unserved"]);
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
  const form = (body: string) => `
system S {
  subdomain Sales {
    context SalesCtx with scaffoldHandlers {
      aggregate Order with crudish {
        status: string
        operation ship(carrier: string) { status := carrier }
      }
      repository Orders for Order { }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], dataSources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: react
    page Board {
      route: "/board/:id"
      body: ${body}
    }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}`;
  const problems = async (body: string) =>
    validateLoomModel(await lowered(form(body)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("takes the operation by name", async () => {
    expect(await problems("Stack { OperationForm { SalesApi.shipOrder } }")).toEqual([]);
  });

  it("refuses the same name anywhere else", async () => {
    expect(await problems("Stack { Text { SalesApi.shipOrder } }")).toContain(
      "loom.api-call-argument",
    );
  });

  it("refuses a name that is not a write on an aggregate", async () => {
    expect(await problems("Stack { OperationForm { SalesApi.getOrderById } }")).toContain(
      "loom.api-call-argument",
    );
  });
});

describe("an explicit permission probe on an api write", () => {
  const page = (cond: string, frontend = "react") => `
system S {
  subdomain Sales {
    context SalesCtx with scaffoldHandlers {
      aggregate Order with crudish {
        status: string
        operation ship(carrier: string) when status == "new" { status := carrier }
        operation note(text: string) { status := text }
      }
      repository Orders for Order { }
    }
  }
  api SalesApi with scaffoldApi(of: Sales)
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], dataSources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: ${frontend}
    page Board {
      route: "/board/:id"
      body: Button { "Ship", disabled: ${cond} }
    }
  }
  deployable web { platform: web${frontend === "react" ? ", design: shadcn" : designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
}`;
  const problems = async (cond: string, frontend?: string) =>
    validateLoomModel(await lowered(page(cond, frontend)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("reads the api's routed probe", async () => {
    expect(await problems('!(can SalesApi.shipOrder("o-1"))')).toEqual([]);
  });

  it("refuses a write the api routes no probe for", async () => {
    expect(await problems('!(can SalesApi.noteOrder("o-1"))')).toEqual([
      "loom.api-call-unrouted-probe",
    ]);
  });

  it("refuses the probe on a frozen frontend", async () => {
    expect(await problems('!(can SalesApi.shipOrder("o-1"))', "vue")).toContain(
      "loom.target-frozen-unsupported",
    );
  });
});

describe("an explicit api route a page links to", () => {
  const model = (body: string, frontend = "react") =>
    `system S {
  subdomain Sales {
    context SalesCtx with scaffoldHandlers {
      aggregate Order with crudish { customerId: string }
      repository Orders for Order { }
      criterion OrdersByCustomer(customerId: string) of Order = this.customerId == customerId
      queryHandler ListOrdersByCustomer(customerId: string): Order[] {
        let r = Orders.all(OrdersByCustomer(customerId))
        return r
      }
    }
  }
  api SalesApi with scaffoldApi(of: Sales) {
    route GET "/orders/by_customer/{customerId}" -> SalesCtx.ListOrdersByCustomer
  }
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], dataSources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: react
    page Board {
      route: "/board"
      body: __BODY__
    }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`
      .replace("__BODY__", body)
      .replace("framework: react", `framework: ${frontend}`)
      .replace(
        "platform: web, design: shadcn",
        `platform: web${frontend === "react" ? ", design: shadcn" : designClauseFor(frontend)}`,
      );
  const problems = async (body: string, frontend?: string) =>
    validateLoomModel(await lowered(model(body, frontend)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);
  const link = 'Anchor { "Export", href: SalesApi.listOrdersByCustomer(customerId: "c1") }';

  it("resolves the route by its handler's id", async () => {
    expect(await problems(link)).toEqual([]);
  });

  it("refuses the route anywhere but an Anchor href", async () => {
    expect(await problems('Text { SalesApi.listOrdersByCustomer(customerId: "c1") }')).toContain(
      "loom.api-call-argument",
    );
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

describe("a link to a route that binds wire names", () => {
  const model = (route: string, link: string) => `system S {
  subdomain Sales {
    context SalesCtx with scaffoldHandlers {
      aggregate Order with crudish { customerId: string }
      repository Orders for Order { }
      response OrdersCsv { content: string  name: string }
      query ExportOrders { code: string  since: string  trace: string? }
      queryHandler ExportOrders(q: ExportOrders): OrdersCsv extern { requires true }
    }
  }
  api SalesApi with scaffoldApi(of: Sales) {
    ${route}
  }
  storage db { type: postgres }
  resource st { for: SalesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [SalesCtx], dataSources: [st], serves: SalesApi, port: 3000 }
  ui Web {
    framework: react
    page Board {
      route: "/board"
      body: ${link}
    }
  }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`;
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
