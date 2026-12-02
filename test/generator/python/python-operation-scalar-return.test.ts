import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

// ---------------------------------------------------------------------------
// BUG-003 (Python/FastAPI): a scalar (non-void, non-union) operation return
// must answer HTTP 200 with the value serialized to wire + declared as
// `response_model` — NOT the 204 that discarded it.  Mirrors the existing
// union-success arm (capture `result = found.<op>(...)`, then serialize),
// minus the error-variant ProblemDetails switch.  Money reuses the same
// `money_str` wire helper the `to_wire` projection uses.
// ---------------------------------------------------------------------------

const SRC = `
system Demo {
  subdomain S {
    context C {
      aggregate Order with crudish {
        code: string
        budget: money
        operation describe(): string {
          return code
        }
        operation currentBudget(): money {
          return budget
        }
        operation touch() {
          budget := budget
        }
      }
      repository OrderRepo for Order { }
    }
  }
  api OrderApi from S
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg }
  deployable pyApi { platform: python contexts: [C] serves: OrderApi dataSources: [cState] port: 8000 }
}
`;

// `api OrderApi from S` binds each operation route explicitly in the api's
// router (`order_api_routes.py`); the route dispatches to the scaffolded
// handler under `app/application/`, which calls the op and returns its value.
async function emitted(): Promise<Map<string, string>> {
  return generateSystemFiles(SRC);
}

function routeBlock(files: Map<string, string>, slug: string): string {
  const api = files.get("py_api/app/http/order_api_routes.py");
  if (!api) throw new Error("order_api_routes.py not emitted");
  const start = api.indexOf(`@router.post("/orders/{id}/${slug}"`);
  if (start < 0) throw new Error(`no route for ${slug}`);
  const end = api.indexOf("\n\n\n", start);
  return api.slice(start, end < 0 ? undefined : end);
}

/** The 200 body model a decorator declares, either spelling. */
function successModel(block: string): string | undefined {
  const decorator = block.split("\n")[0] ?? "";
  return (
    decorator.match(/response_model=(\w+)/)?.[1] ?? decorator.match(/\b200: \{"model": (\w+)/)?.[1]
  );
}

describe("python scalar operation return (BUG-003)", () => {
  it("string return → 200 + response_model=str + returns the value", async () => {
    const files = await emitted();
    const r = routeBlock(files, "describe");
    // Not the discarding 204 path.
    expect(r).not.toContain("status_code=204");
    // Value is captured from the handler, then returned.
    expect(r).toContain("    result = await dispatch_describe_order_command(");
    expect(r).toContain("    return result");
    const handler = files.get("py_api/app/application/describe_order.py")!;
    expect(handler).toContain("-> str:");
    expect(handler).toContain("    r = o.describe()");
    expect(handler).toContain("    return r");
    // The 200 body is declared as the scalar.
    expect(successModel(r)).toBe("str");
  });

  it("money return → 200 + response_model=str + money_str(...) wire serialization", async () => {
    const files = await emitted();
    const r = routeBlock(files, "current_budget");
    expect(r).not.toContain("status_code=204");
    expect(r).toContain("    result = await dispatch_current_budget_order_command(");
    const handler = files.get("py_api/app/application/current_budget_order.py")!;
    expect(handler).toContain("    r = o.current_budget()");
    // Money crosses the wire as its canonical decimal string — the same
    // `money_str` helper `to_wire` uses (reused, not reinvented).
    expect(successModel(r)).toBe("str");
    expect(r).toContain("    return money_str(result)");
    expect(files.get("py_api/app/http/order_api_routes.py")!).toContain(
      "from app.db.wire import money_str",
    );
  });

  it("void op stays 204 (unchanged) — no response_model, returns Response", async () => {
    const r = routeBlock(await emitted(), "touch");
    expect(r).toContain('@router.post("/orders/{id}/touch", status_code=204');
    expect(successModel(r)).toBeUndefined();
    expect(r).toContain("    return Response(status_code=204)");
  });
});
