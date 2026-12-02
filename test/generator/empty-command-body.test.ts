// RS-39 — an EMPTY request body reads as `{}`, and a parameterless command
// publishes an optional request body, on all five backends.
//
// `operation confirm()` → `POST /api/<aggs>/{id}/confirm` has nothing to send,
// and a caller with nothing to say sends no body.  Measured on booted
// backends against Postgres before the rule existed (the PR body has the full
// matrix):
//
//                   no body, no CT   CT json, 0 bytes   `{}`   text/plain `{}`
//   node                 415              400            204        415
//   python               422              422            204        422
//   dotnet               415              422            204        415
//   java                 204              204            204        204
//   elixir               204              204            204        204
//
// After: a parameterless OPERATION reads no body, so it answers 204 to every
// one of those requests on every backend, whatever the content type or body.
// A command that takes a parameter (and a workflow) keeps the contract: 204 for
// no body / `{}`, 415 for a foreign content type, 400 for malformed JSON.
// The runtime half is pinned by the wire-golden probe
// (`__emptyCommandBodyProbes`, test/behavioral/wire-differential.mjs); these
// are the EMITTED-CODE assertions that keep each backend's seam in place.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { commandBodyOptional } from "../../src/ir/util/command-body.js";
import { UNSUPPORTED_MEDIA_TYPE_DETAIL } from "../../src/ir/util/openapi-errors.js";
import { fieldSentenceSuffix } from "../../src/ir/util/wire-policy.js";
import { elixirOperationsText } from "../_helpers/elixir-openapi-ops.js";
import { generateSystemFiles } from "../_helpers/generate.js";

const src = (platform: string): string => `
system Rs43 {
  subdomain D {
    context Sales {
      enum OrderStatus { Open, Closed }
      aggregate Order {
        name: string
        status: OrderStatus = Open
        create(name: string) { }
        operation close() when status == Open {
          status := Closed
        }
        operation rename(newName: string) {
          name := newName
        }
      }
      workflow Housekeeping {
        create() {
          let o = Order.create(name: "auto")
        }
      }
      workflow Escalate {
        create(note: string) {
          let o = Order.create(name: note)
        }
      }
      aggregate Ticket {
        hits: int managed = 0
        create() { }
      }
      repository Orders for Order { }
      repository Tickets for Ticket { }
    }
  }
  api A from D
  storage pg { type: postgres }
  resource salesState { for: Sales, kind: state, use: pg }
  deployable d { platform: ${platform}, contexts: [Sales], dataSources: [salesState], serves: A, port: 4000 }
}
`;

async function files(platform: string): Promise<Map<string, string>> {
  return generateSystemFiles(src(platform));
}

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = [...m.keys()].find((k) => k.endsWith(suffix));
  expect(key, `${suffix} not emitted`).toBeDefined();
  return m.get(key!)!;
}

/** The `request:` line of the node route whose operationId is `operationId`. */
function requestLineOf(routes: string, operationId: string): string {
  const at = routes.indexOf(`operationId: "${operationId}",`);
  expect(at, `${operationId} not routed`).toBeGreaterThan(-1);
  return lineWith(routes.slice(at), "request: {");
}

/** The source line that declares `needle`, so an assertion reads one route. */
function lineWith(text: string, needle: string): string {
  const line = text.split("\n").find((l) => l.includes(needle));
  expect(line, `no line contains ${needle}`).toBeDefined();
  return line!;
}

describe("RS-39 — an empty request body is `{}`; a parameterless command's body is optional", () => {
  it("the shared predicate: no inputs ⇒ optional body", () => {
    expect(commandBodyOptional([])).toBe(true);
    expect(commandBodyOptional([{ name: "newName" }])).toBe(false);
  });

  it("node: the normaliser is mounted app-wide; a zero-arg operation reads no body, a zero-arg workflow's is optional", async () => {
    const m = await files("node");
    const problem = fileEndingWith(m, "http/problem-details.ts");
    expect(problem).toContain("export const emptyBodyAsEmptyObject: MiddlewareHandler");
    // A 415 reads the same whichever layer raised it.
    expect(problem).toContain(`status === 415 ? ${JSON.stringify(UNSUPPORTED_MEDIA_TYPE_DETAIL)}`);
    expect(fileEndingWith(m, "http/index.ts")).toContain('app.use("*", emptyBodyAsEmptyObject);');

    // `api A from D` — the CRUD/operation routes live in the api router.
    const routes = fileEndingWith(m, "http/a-routes.ts");
    const bodies = routes.split("\n").filter((l) => l.includes("body: { content:"));
    const rename = bodies.find((l) => l.includes("RenameOrderRequest"));
    // `close` takes no parameter: no body schema, and no media-type guard.
    expect(bodies.find((l) => l.includes("CloseOrderRequest"))).toBeUndefined();
    expect(rename).not.toContain("required: false");
    expect(lineWith(fileEndingWith(m, "http/workflows.ts"), "HousekeepingRequest } }")).toContain(
      "required: false",
    );
  });

  it("python: JsonBodyMiddleware is installed and lets a bodyless route through; a zero-arg workflow takes a defaulted body", async () => {
    const m = await files("python");
    const problem = fileEndingWith(m, "app/http/problem.py");
    expect(problem).toContain("class JsonBodyMiddleware:");
    expect(problem).toContain(
      `UNSUPPORTED_MEDIA_TYPE = ${JSON.stringify(UNSUPPORTED_MEDIA_TYPE_DETAIL)}`,
    );
    expect(fileEndingWith(m, "app/main.py")).toContain("app.add_middleware(JsonBodyMiddleware)");

    const routes = fileEndingWith(m, "app/http/a_routes.py");
    expect(problem).toContain("def _reads_no_body(scope: Scope) -> bool:");
    expect(problem).toContain('("POST", re.compile("^/api/orders/[^/]+/close/?$")),');
    expect(lineWith(routes, "async def close_order_route(")).not.toContain("body");
    expect(lineWith(routes, "async def rename_order_route(")).toContain("body: RenameOrderRequest");
    expect(routes).toMatch(/^from fastapi import APIRouter, Depends/m);
    expect(fileEndingWith(m, "app/http/workflows_routes.py")).toContain(
      "body: Annotated[HousekeepingRequest, Body(default_factory=HousekeepingRequest)]",
    );
  });

  it("dotnet: EmptyJsonBodyMiddleware is emitted and mounted; a 415 carries the shared detail", async () => {
    const m = await files("dotnet");
    const mw = fileEndingWith(m, "Middleware/EmptyJsonBodyMiddleware.cs");
    // The binder decides "is there a body?" from this feature, not the stream.
    expect(mw).toContain("features.Set<IHttpRequestBodyDetectionFeature>(HasBody.Instance);");
    const program = fileEndingWith(m, "Program.cs");
    expect(program).toMatch(/app\.UseMiddleware<[\w.]+\.Middleware\.EmptyJsonBodyMiddleware>\(\);/);
    expect(program).toContain(
      `if (status == 415) ctx.ProblemDetails.Detail = ${JSON.stringify(UNSUPPORTED_MEDIA_TYPE_DETAIL)};`,
    );
    // Mounted ahead of the controllers it normalises for.
    expect(program.indexOf("EmptyJsonBodyMiddleware")).toBeLessThan(
      program.indexOf("app.MapControllers();"),
    );
  });

  it("java: EmptyJsonBodyFilter is emitted; a zero-arg operation binds no body, a zero-arg workflow reads an optional one", async () => {
    const m = await files("java");
    expect(fileEndingWith(m, "config/EmptyJsonBodyFilter.java")).toContain(
      "public class EmptyJsonBodyFilter extends OncePerRequestFilter",
    );
    const controller = fileEndingWith(m, "api/ARoutesController.java");
    // Reading the body is what makes malformed JSON 400 and a foreign
    // Content-Type 415 — a route that never binds one accepts anything.
    expect(lineWith(controller, "closeOrder(@PathVariable")).not.toContain("@RequestBody");
    expect(lineWith(controller, "renameOrder(@PathVariable")).toContain(
      "@Valid @RequestBody RenameOrderRequest body",
    );
    const workflows = [...m.entries()].find(([k]) => k.endsWith("WorkflowsController.java"))![1];
    expect(lineWith(workflows, "public void housekeeping(")).toContain(
      "@RequestBody(required = false)",
    );
    // The hidden body leaves springdoc with no request body to read; the
    // method names the empty request the other four publish.
    const emptyBody = (name: string): string =>
      `@io.swagger.v3.oas.annotations.parameters.RequestBody(content = @io.swagger.v3.oas.annotations.media.Content(schema = @io.swagger.v3.oas.annotations.media.Schema(implementation = com.loom.d.api.contract.${name}.class)))`;
    expect(controller).not.toContain(emptyBody("CloseOrderRequest"));
    expect(workflows).toContain(emptyBody("HousekeepingRequest"));
    expect(fileEndingWith(m, "ApiExceptionAdvice.java")).toContain(
      `case 415 -> ${JSON.stringify(UNSUPPORTED_MEDIA_TYPE_DETAIL)};`,
    );
  });

  it("elixir: BodyParser answers a foreign media type 415 except on a bodyless route; a zero-arg workflow's body is optional", async () => {
    const m = await files("elixir");
    const parser = fileEndingWith(m, "_web/body_parser.ex");
    expect(parser).toContain('request_path: "/api/" <> _} = conn, opts)');
    expect(parser).toContain(
      `send_problem(conn, 415, ${JSON.stringify(UNSUPPORTED_MEDIA_TYPE_DETAIL)})`,
    );
    // Each operation spec sits on its controller action.
    const spec = elixirOperationsText(m);
    const block = (operationId: string): string => {
      const at = spec.indexOf(`operation_id: "${operationId}"`);
      expect(at, `${operationId} not declared`).toBeGreaterThan(-1);
      const next = spec.indexOf("operation_id:", at + 1);
      return spec.slice(at, next < 0 ? spec.length : next);
    };
    // `close` takes no parameter: the action declares no request body, and the
    // parser lets any request through to it.
    expect(block("closeOrder")).not.toContain("request_body: ");
    expect(parser).toContain('{"POST", ["api", "orders", :_, "close"]}');
    expect(block("renameOrder")).toContain("required: true");
    expect(block("housekeepingWorkflow")).toContain("required: false");
  });
});

describe("RS-39 — an absent required field: one 422 everywhere; a create with no input is optional", () => {
  it("node: the hook answers the wirePolicy `<field> is required` sentence for an absent key; Ticket's create body is optional", async () => {
    const m = await files("node");
    const problem = fileEndingWith(m, "http/problem-details.ts");
    expect(problem).toContain("if (isMissing(result.data, issue)) {");
    expect(problem).toContain("message: missingFieldMessage(issue.path)");
    expect(problem).toContain(
      `return \`\${String(path[path.length - 1])} ${fieldSentenceSuffix("missing")}\`;`,
    );
    const routes = fileEndingWith(m, "http/a-routes.ts");
    expect(requestLineOf(routes, "createTicket")).toContain("required: false");
    expect(requestLineOf(routes, "createOrder")).toContain("CreateOrderRequest } }");
    expect(requestLineOf(routes, "createOrder")).not.toContain("required: false");
  });

  it("python: pydantic's `missing` reads '<field> is required'; Ticket's create takes a defaulted body", async () => {
    const m = await files("python");
    expect(fileEndingWith(m, "app/http/problem.py")).toContain(
      "f\"{e['loc'][-1]} {MISSING_FIELD_SUFFIX}\"",
    );
    expect(
      lineWith(fileEndingWith(m, "app/http/a_routes.py"), "async def create_ticket_route("),
    ).toContain("Body(default_factory=CreateTicketRequest)");
  });

  it('dotnet: both missing-field arms read "<field> is required"', async () => {
    const vp = fileEndingWith(await files("dotnet"), "Api/ValidationProblem.cs");
    expect(vp).toContain('private const string MissingSuffix = " is required";');
    expect(vp).toContain('["message"] = MissingFieldMessage(name),');
    expect(vp).toContain("var required = IsRequiredMessage(error.ErrorMessage);");
  });

  it("java: @NotNull reads the wirePolicy missing-field sentence; Ticket's create body is not required", async () => {
    const m = await files("java");
    expect(fileEndingWith(m, "ApiExceptionAdvice.java")).toContain(
      'var message = missing ? lastKey(pointer) + " is required" : err.getDefaultMessage();',
    );
    expect(lineWith(fileEndingWith(m, "api/ARoutesController.java"), "createTicket(")).toContain(
      "@RequestBody(required = false) CreateTicketRequest request",
    );
  });

  it("elixir: every command controller refuses an absent required param BEFORE loading anything", async () => {
    const m = await files("elixir");
    const problem = fileEndingWith(m, "_web/problem_details.ex");
    expect(problem).toContain("def missing_params(params, required) when is_map(params) do");
    expect(problem).toContain('message: key <> " is required"');
    // The changeset path (create/update) reads the same sentence for `validate_required`.
    expect(problem).toContain('segment_to_string(List.last(segments)) <> " is required"');
    const order = fileEndingWith(m, "controllers/order_controller.ex");
    expect(order).toContain("@required_params %{rename: ~w(newName)}");
    expect(order).toContain("plug :require_command_params when action in [:rename]");
    // The required-params plug runs after the path-id cast and before any action.
    expect(order.indexOf("plug :__cast_path_id")).toBeLessThan(
      order.indexOf("plug :require_command_params"),
    );
    const workflows = fileEndingWith(m, "controllers/workflows_controller.ex");
    expect(workflows).toContain("@required_params %{escalate: ~w(note)}");
    const spec = elixirOperationsText(m);
    const at = spec.indexOf('operation_id: "createTicket"');
    expect(at, "createTicket not declared").toBeGreaterThan(-1);
    expect(spec.slice(at, spec.indexOf("request_body:", at) + 200)).toContain("required: false");
  });
});

describe("RS-39 — elixir `route`d handlers refuse an absent required body key", () => {
  it("the routes controller carries the plug for a POST handler's body params", async () => {
    const source = readFileSync("test/fixtures/corpus/extern-handlers.ddd", "utf8").replace(
      "__PLATFORM__",
      "elixir",
    );
    const m = await generateSystemFiles(source);
    const controller =
      [...m.entries()].find(([k]) => k.endsWith("_routes_controller.ex"))?.[1] ?? "";
    expect(controller).toContain("@required_params %{place_order: ~w(customerId)}");
    expect(controller).toContain("plug :require_command_params when action in [:place_order]");
  });
});
