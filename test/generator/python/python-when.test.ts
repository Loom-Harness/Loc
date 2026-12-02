import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/generate.js";

// ---------------------------------------------------------------------------
// Python backend — `when` state gate (F4, criterion.md use site 2).  A
// `when`-gated operation evaluates its predicate against the loaded
// aggregate before the body runs (false → DisallowedError → 409) and
// auto-exposes a side-effect-free `GET /{id}/can_<op>` returning
// `{ allowed }`.  Verified live (Draft → can_submit true → submit 204 →
// can_submit false → re-submit 409 problem+json) and statically by the
// `when.ddd` corpus case (uv + ruff + mypy --strict).
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(
  path.resolve(here, "../../e2e/fixtures/python-build/when.ddd"),
  "utf8",
);

async function build() {
  return generateSystemFiles(FIXTURE);
}

describe("python when gate + can-query", () => {
  it("injects the DisallowedError state gate before the operation body", async () => {
    const files = await build();
    // The gate is the aggregate method's own: it runs on the loaded aggregate
    // before the mutation, so every caller (the scaffolded handler the api's
    // route dispatches to included) goes through it.
    const domain = files.get("api/app/domain/order.py")!;
    expect(domain).toContain("from app.domain.errors import DisallowedError");
    const submit = domain.slice(domain.indexOf("    def submit(self) -> None:"));
    expect(submit).toContain('if not (self._status == "Draft"):');
    expect(submit).toContain(
      "raise DisallowedError(\"operation 'submit' is not allowed in the current state of Order.\")",
    );
    expect(submit.indexOf("DisallowedError")).toBeLessThan(
      submit.indexOf('self._status = "Submitted"'),
    );
    // The handler loads the aggregate and calls the gated method.
    const handler = files.get("api/app/application/submit_order.py")!;
    const loadAt = handler.indexOf("o = await orders.get_by_id(id)");
    expect(loadAt).toBeGreaterThan(-1);
    expect(handler.indexOf("o.submit()")).toBeGreaterThan(loadAt);
  });

  it("emits the side-effect-free can_<op> companion returning { allowed }", async () => {
    const files = await build();
    const api = files.get("api/app/http/orders_api_routes.py")!;
    expect(api).toContain('@router.get("/orders/{id}/can_submit", operation_id="canSubmitOrder"');
    expect(api).toContain(
      "result = await dispatch_can_submit_order_query(session, CanSubmitOrderQuery(id=OrderId(id)))",
    );
    const canSubmit = files.get("api/app/application/can_submit_order.py")!;
    expect(canSubmit).toContain("async def can_submit_order(");
    expect(canSubmit).toContain('return {"allowed": ((o.status == "Draft"))}');
    // A predicate that calls an aggregate function renders the method — by its
    // PUBLIC name, the same one the `def` site now emits
    // (`aggregate-function-visibility.test.ts`).
    expect(files.get("api/app/application/can_cancel_order.py")!).toContain(
      'return {"allowed": ((o.can_cancel()))}',
    );
    // The can-query loads but does not mutate / save.
    expect(canSubmit).not.toContain(".save(");
    expect(canSubmit).not.toContain("o.submit(");
  });

  it("declares the can_<op> answer as the { allowed } model", async () => {
    const files = await build();
    const api = files.get("api/app/http/orders_api_routes.py")!;
    const decorator =
      api.split("\n").find((l) => l.startsWith('@router.get("/orders/{id}/can_submit"')) ?? "";
    const model =
      decorator.match(/response_model=(\w+)/)?.[1] ?? decorator.match(/200: \{"model": (\w+)/)?.[1];
    expect(model, "the can_submit route declares a 200 body model").toBeDefined();
    const http = [...files]
      .filter(([p]) => p.startsWith("api/app/http/"))
      .map(([, c]) => c)
      .join("\n");
    expect(http).toMatch(new RegExp(`class ${model}\\(BaseModel\\):\\n {4}allowed: bool\\n`));
  });

  it("maps DisallowedError to a 409 Disallowed problem response in the app", async () => {
    const files = await build();
    const problem = files.get("api/app/http/problem.py")!;
    expect(problem).toContain("DisallowedError");
    expect(problem).toContain("@app.exception_handler(DisallowedError)");
    // RS-17 — the 7807 title is the ERROR NAME (`errorTitle` humanises
    // `Disallowed`), not the 409 reason phrase; python titled it "Conflict"
    // until #2300's follow-up, diverging from node/.NET/Java.  The sibling 409
    // rungs (UniquenessConflict / ConcurrencyConflict) keep "Conflict".
    expect(problem).toContain(
      'return problem(request, 409, "Disallowed", str(err), code="problem.state-gate", params=_type_params(request))',
    );
    const errors = files.get("api/app/domain/errors.py")!;
    expect(errors).toContain("class DisallowedError(Exception):");
  });
});
