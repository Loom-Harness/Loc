// ---------------------------------------------------------------------------
// Java backend — exception-less operation returns (exception-less.md).
// An `operation foo(): X or NotFound` emits a sealed domain union
// (entity package, domain-typed) the order method returns, a
// Jackson-polymorphic wire DTO (`type` discriminator, the pinned
// cross-backend tag), a service that threads the union through
// (capture → save → return), and a controller switch translating
// error variants to RFC-7807 ProblemDetail at their mapped status and
// success variants to 200 with the wire record.  Boot-verified
// end-to-end against Postgres via
// test/e2e/fixtures/java-build/operation-returns.ddd.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateLoomModel } from "../../../src/ir/validate/validate.js";
import { generateSystemFiles } from "../../_helpers/generate.js";
import { buildLoomModel } from "../../_helpers/ir.js";
import { javaFile } from "../../_helpers/java-layout.js";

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
    const iface = javaFile(files_, `${ROOT}/features/orders/stringOrNotFound.java`)!;
    expect(iface).toContain(
      "public sealed interface stringOrNotFound permits stringOrNotFound_string, stringOrNotFound_NotFound {",
    );
    const err = javaFile(files_, `${ROOT}/features/orders/stringOrNotFound_NotFound.java`)!;
    expect(err).toContain(
      "public record stringOrNotFound_NotFound(String resource) implements stringOrNotFound {",
    );
    const ok = javaFile(files_, `${ROOT}/features/orders/stringOrNotFound_string.java`)!;
    expect(ok).toContain(
      "public record stringOrNotFound_string(String value) implements stringOrNotFound {",
    );
  });

  it("renders the domain method returning tagged variant records", async () => {
    const entity = javaFile(await files(), `${ROOT}/features/orders/Order.java`)!;
    expect(entity).toContain("public stringOrNotFound reject() {");
    expect(entity).toContain("return new stringOrNotFound_NotFound(this.code);");
    expect(entity).toContain("return new stringOrNotFound_string(this.code);");
  });

  it("emits the Jackson-polymorphic wire union with the pinned `type` tag", async () => {
    const wire = javaFile(await files(), `${ROOT}/features/orders/stringOrNotFoundResponse.java`)!;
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
    const svc = javaFile(await files(), `${ROOT}/features/orders/OrderService.java`)!;
    expect(svc).toContain(
      "    public stringOrNotFound accept(OrderId id, Integer expectedVersion) {",
    );
    expect(svc).toContain("        var result = order.accept();");
    expect(svc).toContain("        repository.save(order);");
    expect(svc).toContain("        return result;");
  });

  it("controller switches the union: error → ProblemDetail at status, success → 200 wire DTO", async () => {
    const c = javaFile(await files(), `${ROOT}/features/orders/OrdersController.java`)!;
    expect(c).toContain(
      'public ResponseEntity<?> rejectOrder(@PathVariable UUID id, @io.swagger.v3.oas.annotations.Parameter(hidden = true) @RequestHeader(value = "If-Match", required = false) String ifMatch) {',
    );
    expect(c).toContain("return switch (result) {");
    expect(c).toContain(
      "ResponseEntity.ok((stringOrNotFoundResponse) new stringOrNotFoundResponse_string(v.value()));",
    );
    expect(c).toContain("var problem = ProblemDetail.forStatus(404);");
    expect(c).toContain('problem.setTitle("Not Found");');
    expect(c).toContain('problem.setType(URI.create("/errors/not-found"));');
    expect(c).toContain(
      "yield ResponseEntity.status(404).contentType(MediaType.APPLICATION_PROBLEM_JSON).body(problem);",
    );
  });
});
