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

describe("a page action called with arguments", () => {
  const page = (body: string, frontend = "react") => `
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
    framework: ${frontend}
    page Board {
      route: "/board"
      state { note: string = "" }
      action ship(id: Order id) {
        match await SalesApi.shipOrder(id: id, carrier: "dhl") {
          Order o => { note := "ok" }
          else => { note := "no" }
        }
      }
      body: Stack { Text { note }, ${body} }
    }
  }
  deployable web { platform: web${frontend === "react" ? ", design: shadcn" : designClauseFor(frontend)}, targets: api, ui: Web, port: 3001 }
}`;
  const problems = async (body: string, frontend?: string) =>
    validateLoomModel(await lowered(page(body, frontend)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code);

  it("hands a button its action's arguments", async () => {
    expect(await problems('Button { "Ship", onClick: ship("o-1") }')).toEqual([]);
  });

  it("refuses the wrong number of arguments", async () => {
    expect(await problems('Button { "Ship", onClick: ship("a", "b") }')).toEqual([
      "loom.action-payload-mismatch",
    ]);
  });

  it("refuses arguments in any slot but a button's onClick", async () => {
    expect(await problems('OperationForm { of: Order, op: ship, onSubmit: ship("a") }')).toContain(
      "loom.action-payload-mismatch",
    );
  });

  it("refuses the call on a frozen frontend", async () => {
    // An action that calls no api, so only the arguments are post-freeze.
    const src = page('Button { "Ship", onClick: ship("o-1") }', "vue").replace(
      /match await[\s\S]*?\n {8}\}\n/,
      'note := "x"\n',
    );
    const found = validateLoomModel(await lowered(src)).filter(
      (d) => d.code === "loom.target-frozen-unsupported",
    );
    expect(found.map((d) => d.message).join("\n")).toContain("page action called with arguments");
  });
});
