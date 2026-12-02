// ---------------------------------------------------------------------------
// Java backend — exception-less operation returns (exception-less.md).
// An `operation foo(): X or NotFound` emits a sealed domain union
// (entity package, domain-typed) the aggregate method returns, a
// Jackson-polymorphic wire DTO (`type` discriminator, the pinned
// cross-backend tag), a service that threads the union through
// (capture → save → return), and a route translating error variants to
// RFC-7807 ProblemDetail at their mapped status and success variants to 200
// with the wire record.  Boot-verified
// end-to-end against Postgres via
// test/e2e/fixtures/java-build/operation-returns.ddd.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";

const SRC = readFileSync("test/e2e/fixtures/java-build/operation-returns.ddd", "utf8");

const ROOT = "ru_api/src/main/java/com/loom/ruapi";

async function files(): Promise<Map<string, string>> {
  return generateSystemFiles(SRC);
}

describe("java generator — exception-less operation returns", () => {
  it("passes validation", async () => {
    const loom = await buildLoomModel(SRC);
    const errors = validateLoomModel(loom).filter((d) => d.severity === "error");
    expect(errors).toEqual([]);
  });

  it("emits the sealed domain union + variant records in the entity package", async () => {
    const files_ = await files();
    const iface = files_.get(`${ROOT}/features/orders/stringOrNotFound.java`)!;
    expect(iface).toContain(
      "public sealed interface stringOrNotFound permits stringOrNotFound_string, stringOrNotFound_NotFound {",
    );
    const err = files_.get(`${ROOT}/features/orders/stringOrNotFound_NotFound.java`)!;
    expect(err).toContain(
      "public record stringOrNotFound_NotFound(String resource) implements stringOrNotFound {",
    );
    const ok = files_.get(`${ROOT}/features/orders/stringOrNotFound_string.java`)!;
    expect(ok).toContain(
      "public record stringOrNotFound_string(String value) implements stringOrNotFound {",
    );
  });

  it("renders the domain method returning tagged variant records", async () => {
    const entity = (await files()).get(`${ROOT}/features/orders/Order.java`)!;
    expect(entity).toContain("public stringOrNotFound reject() {");
    expect(entity).toContain("return new stringOrNotFound_NotFound(this.code);");
    expect(entity).toContain("return new stringOrNotFound_string(this.code);");
  });

  it("emits the Jackson-polymorphic wire union with the pinned `type` tag", async () => {
    const wire = (await files()).get(`${ROOT}/features/orders/stringOrNotFoundResponse.java`)!;
    expect(wire).toContain(
      '@JsonTypeInfo(use = JsonTypeInfo.Id.NAME, include = JsonTypeInfo.As.PROPERTY, property = "type")',
    );
    expect(wire).toContain(
      '@JsonSubTypes.Type(value = stringOrNotFoundResponse_string.class, name = "string")',
    );
    expect(wire).toContain(
      '@JsonSubTypes.Type(value = stringOrNotFoundResponse_NotFound.class, name = "NotFound")',
    );
  });

  it("service threads the union through: capture, save, publish, return", async () => {
    const svc = (await files()).get(`${ROOT}/features/orders/OrderService.java`)!;
    expect(svc).toContain("    public stringOrNotFound accept(OrderId id, Integer ifMatch) {");
    expect(svc).toContain("        var result = aggregate.accept();");
    expect(svc).toContain("        repository.save(aggregate);");
    expect(svc).toContain("        return result;");
  });

  it("controller switches the union: error → ProblemDetail at status, success → 200 wire DTO", async () => {
    const f = await files();
    // The served api's route dispatches to the scaffolded handler, which
    // already answers the tagged wire union.
    const c = f.get(`${ROOT}/api/ARoutesController.java`)!;
    expect(c).toContain(
      'public ResponseEntity<?> rejectOrder(@PathVariable UUID id, @Parameter(hidden = true) @RequestHeader(value = "If-Match", required = false) String ifMatch) {',
    );
    const at = c.indexOf("public ResponseEntity<?> rejectOrder(");
    const action = c.slice(at, c.indexOf("\n    }\n", at));
    expect(action).toContain(
      "if (result instanceof com.loom.ruapi.application.workflows.stringOrNotFoundResponse_NotFound __e) {",
    );
    expect(action).toContain("var problem = ProblemDetail.forStatus(404);");
    expect(action).toContain('problem.setTitle("Not Found");');
    expect(action).toContain('problem.setType(URI.create("/errors/not-found"));');
    expect(action).toContain(
      "return ResponseEntity.status(404).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);",
    );
    expect(action).toContain("return ResponseEntity.ok(result);");
    const handler = f.get(`${ROOT}/application/workflows/RejectOrderHandler.java`)!;
    expect(handler).toContain("handlerResult = new stringOrNotFoundResponse_string(v);");
  });
});
