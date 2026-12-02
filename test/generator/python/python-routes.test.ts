import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// Python backend — HTTP layer (plan S7): Pydantic wire DTOs (camelCase
// wire keys, parity component names), APIRouter per aggregate with the
// canonical route set, RFC 7807 handlers incl. the 422 errors[]
// extension, and main.py router wiring.  Verified end-to-end against a
// live Postgres + uvicorn during the slice (create 201/{id}, get 200,
// op 204, precondition 400, missing 404, validation 422 + pointers).
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const load = (f: string) =>
  fs.readFileSync(path.resolve(here, `../../e2e/fixtures/python-build/${f}`), "utf8");

async function build(fixture: string) {
  return await generateSystemFiles(load(fixture));
}

describe("python wire DTOs", () => {
  it("VO wire models live in wire_models.py with wire-cased fields", async () => {
    const files = await build("shell.ddd");
    const models = files.get("api/app/http/wire_models.py")!;
    expect(models).toContain("class Price(BaseModel):");
    // `WireNum`, not a bare `float` — the F17 numeric-type guard (a JSON boolean
    // or string is not a number, whatever python's `bool <: int` says).
    expect(models).toContain("    amount: WireNum");
    expect(models).toContain("    currency: WireStr");
  });

  it("response models mirror the wire shape (camelCase keys, ISO datetimes as str)", async () => {
    const files = await build("domain.ddd");
    const routes = files.get("api/app/http/order_routes.py")!;
    expect(routes).toContain("class OrderResponse(BaseModel):");
    expect(routes).toContain("    placedAt: str");
    // Money crosses as its canonical decimal STRING (cross-backend wire).
    expect(routes).toContain("    unitBudget: str");
    expect(routes).toContain("    watchers: list[str]");
    expect(routes).toContain("    lines: list[OrderLineResponse]");
    // Derived VO rides the response; domain VO + wire model coexist via alias.
    expect(routes).toContain("    total: MoneyModel");
    expect(routes).toContain("from app.http.wire_models import Money as MoneyModel");
  });

  it("request models: create input set + per-op param sets", async () => {
    const files = await build("domain.ddd");
    const routes = files.get("api/app/http/order_routes.py")!;
    expect(routes).toContain("class AddLineOrderRequest(BaseModel):");
    expect(routes).toContain("    price: MoneyModel");
    // Param-less op gets an empty body model.
    expect(routes).toContain("class ConfirmOrderRequest(BaseModel):");
    // Constructible aggregate carries the create request/response pair.
    const customer = files.get("api/app/http/customer_routes.py")!;
    expect(customer).toContain("class CreateCustomerRequest(BaseModel):");
    expect(customer).toContain("    name: str");
  });

  it("derives Field constraints + a @model_validator for invariants → 422 at the boundary", async () => {
    const src = `
system Demo {
  subdomain S {
    context C {
      aggregate Account with crudish {
        handle: string
        email: string
        invariant handle.length > 0
        invariant handle != email
      }
      repository AccountRepo for Account { }
    }
  }
  api AccountApi from S
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  deployable pyApi { platform: python contexts: [C] dataSources: [cState] serves: AccountApi port: 8000 }
}
`;
    const files = await generateSystemFiles(src);
    const routes = [...files.entries()].find(([k]) => /account_routes\.py$/i.test(k))?.[1];
    expect(routes).toBeDefined();
    if (!routes) throw new Error("account_routes.py not emitted");
    // Single-field invariant → Pydantic Field constraint (FastAPI 422 on bad input).
    expect(routes).toContain("handle: WireStr = Field(min_length=1)");
    // Cross-field invariant → @model_validator that raises a typed
    // PydanticCustomError → 422 (never a bare ValueError, whose wire message is
    // "Value error, …" — RS-44), instead of falling through to the domain's
    // DomainError → 400.
    expect(routes).toMatch(
      /from pydantic import (?:\([^)]*\bField\b[^)]*\bmodel_validator\b|[^\n(]*\bField\b[^\n]*\bmodel_validator\b)/,
    );
    expect(routes).toMatch(/@model_validator\(mode="after"\)/);
    expect(routes).toContain("if not (self.handle != self.email):");
    expect(routes).toContain(
      'PydanticCustomError("problem.domain-floor", "Business rule violated")',
    );
    expect(routes).not.toContain("raise ValueError(");
    // M-T6.8/SYS-1: the crudish `update` op's request model mirrors create's
    // wire constraints — Field(min_length=1) + the cross-field @model_validator
    // — so an invalid UPDATE is also rejected with 422 at the FastAPI boundary,
    // not left to the domain floor.
    const updateBlock = routes.slice(routes.indexOf("class UpdateAccountRequest(BaseModel):"));
    expect(routes).toContain("class UpdateAccountRequest(BaseModel):");
    // The update is a merge patch (RS-47): the key is optional, and the
    // cross-field rule runs only when the patch carries both members.
    expect(updateBlock).toContain("handle: WireStr | None = Field(default=None, min_length=1)");
    expect(updateBlock).toContain(
      "if self.handle is not None and self.email is not None and not (self.handle != self.email):",
    );
  });
});

describe("python routes", () => {
  it("create route only on aggregates with a canonical create (201 + {id})", async () => {
    const files = await build("domain.ddd");
    // `api SalesApi from Sales` binds its routes explicitly in the api's router,
    // each dispatching to the scaffolded handler under app/application/.
    const api = files.get("api/app/http/sales_api_routes.py")!;
    // Order declares no canonical create — no POST create route, no create handler.
    expect(api).not.toContain('@router.post("/orders", status_code=201');
    expect(files.has("api/app/application/create_order.py")).toBe(false);
    // Customer is — full create route, dispatching to the create handler.
    expect(api).toContain(
      '@router.post("/customers", status_code=201, response_model=CreateCustomerResponse, operation_id="createCustomer", responses={400: {"model": ProblemDetails, "description": "Bad Request", "content": PROBLEM_JSON}, 415: {"model": ProblemDetails, "description": "Unsupported Media Type", "content": PROBLEM_JSON}, 422: {"model": ProblemDetails, "description": "Unprocessable Entity", "content": PROBLEM_JSON}})',
    );
    expect(api).toContain(
      "result = await dispatch_create_customer_command(session, CreateCustomerCommand(name=body.name, is_deleted=body.isDeleted))",
    );
    expect(api).toContain('return {"id": result}');
    const handler = files.get("api/app/application/create_customer.py")!;
    expect(handler).toContain("o = Customer.create(name=name, is_deleted=is_deleted)");
    expect(handler).toContain("return o.id");
  });

  it("operation routes load, invoke with coerced args, save, 204", async () => {
    const files = await build("domain.ddd");
    const api = files.get("api/app/http/sales_api_routes.py")!;
    expect(api).toContain(
      '@router.post("/orders/{id}/add_line", status_code=204, operation_id="addLineOrder", responses={400: {"model": ProblemDetails, "description": "Bad Request", "content": PROBLEM_JSON}, 404: {"model": ProblemDetails, "description": "Not Found", "content": PROBLEM_JSON}, 409: {"model": ProblemDetails, "description": "Conflict", "content": PROBLEM_JSON}, 415: {"model": ProblemDetails, "description": "Unsupported Media Type", "content": PROBLEM_JSON}, 422: {"model": ProblemDetails, "description": "Unprocessable Entity", "content": PROBLEM_JSON}})',
    );
    // The route coerces the wire args into the command record …
    expect(api).toContain(
      "AddLineOrderCommand(id=OrderId(id), qty=body.qty, price=Money(body.price.amount, body.price.currency))",
    );
    // Versioning is default-on (M-T3.4): the update path threads the If-Match
    // precondition into the handler's guarded load.
    expect(api).toContain("_expected = parse_if_match(request)");
    expect(api).toContain("expected_version=_expected)");
    expect(api).toContain("return Response(status_code=204)");
    // … and the handler loads, checks the expected version, invokes, saves.
    const handler = files.get("api/app/application/add_line_order.py")!;
    expect(handler).toContain("o = await orders.get_by_id(id)");
    expect(handler).toContain(
      "if expected_version is not None and expected_version != o.row_version:",
    );
    expect(handler).toContain("o.add_line(qty, price)");
    expect(handler).toContain("await orders.save(o)");
  });

  it("all + byId routes project through to_wire with parity operationIds", async () => {
    const files = await build("domain.ddd");
    const routes = files.get("api/app/http/order_routes.py")!;
    // The implicit findAll is paged (M-T2.6) for this plain relational
    // aggregate — the list GET carries the `OrderPaged` envelope.
    // Both declare the 422 they answer for a bad `?page=` / a non-uuid `{id}`
    // (schemathesis F6 — the shared matrix + `findValidatesRequest`).
    expect(routes).toContain(
      '@router.get("", response_model=OrderPaged, operation_id="allOrder", responses={422: {"model": ProblemDetails, "description": "Unprocessable Entity", "content": PROBLEM_JSON}})',
    );
    // The by-id read is the api's explicit route, dispatching to the scaffolded
    // query handler, which projects through to_wire.
    const api = files.get("api/app/http/sales_api_routes.py")!;
    expect(api).toContain(
      '@router.get("/orders/{id}", operation_id="getOrderById", responses={200: {"model": OrderResponse, "description": "OK"}, 404: {"model": ProblemDetails, "description": "Not Found", "content": PROBLEM_JSON}, 422: {"model": ProblemDetails, "description": "Unprocessable Entity", "content": PROBLEM_JSON}})',
    );
    expect(api).toContain(
      "result = await dispatch_get_order_by_id_query(session, GetOrderByIdQuery(id=OrderId(id)))",
    );
    const handler = files.get("api/app/application/get_order_by_id.py")!;
    expect(handler).toContain("o = await orders.get_by_id(id)");
    expect(handler).toContain("return orders.to_wire(o)");
  });

  it("routers mount at the plural slug and main.py wires them + error handlers", async () => {
    const files = await build("domain.ddd");
    const routes = files.get("api/app/http/order_routes.py")!;
    // The router's routes are tagged with the api whose surface they belong to.
    expect(routes).toMatch(/router = APIRouter\(prefix="\/orders", tags=\["\w+Api"\]\)/);
    const main = files.get("api/app/main.py")!;
    expect(main).toContain("from app.http.order_routes import router as order_router");
    expect(main).toContain('app.include_router(order_router, prefix="/api")');
    expect(main).toContain("install_error_handlers(app)");
  });

  it("problem.py carries the RFC 7807 envelope + 422 errors[] pointers", async () => {
    const files = await build("shell.ddd");
    const problem = files.get("api/app/http/problem.py")!;
    expect(problem).toContain('"type": "about:blank",');
    expect(problem).toContain('"instance": request.url.path,');
    expect(problem).toContain("@app.exception_handler(DomainError)");
    expect(problem).toContain("@app.exception_handler(AggregateNotFoundError)");
    expect(problem).toContain("@app.exception_handler(RequestValidationError)");
    expect(problem).toContain('"pointer": _pointer(tuple(e["loc"])),');
    expect(problem).toContain('MISSING_FIELD_SUFFIX = "is required"');
    expect(problem).toContain("f\"{e['loc'][-1]} {MISSING_FIELD_SUFFIX}\"");
    // every entry carries its catalog code (the pydantic error TYPE of a Loom
    // check, else the field reason read off what pydantic found)
    expect(problem).toContain('"code": _wire_code(e),');
    expect(problem).toContain('or ".rule." in kind:');
  });
});
