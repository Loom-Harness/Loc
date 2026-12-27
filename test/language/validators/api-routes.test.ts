import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validate } from "../../_helpers/versioned.js";

const FIXTURE = readFileSync(
  new URL(
    "../../system/diagnostic-firing-fixtures/loom.route-path-invalid.ddd.txt",
    import.meta.url,
  ),
  "utf8",
);

/** The errors of an api with `lines` beside its scaffolded routes. */
async function errors(lines: string, auth = "auth: required"): Promise<string[]> {
  const { diagnostics } = await validate(
    FIXTURE.replace('route GET "total" send C.Total', () => lines).replace("auth: required", auth),
  );
  return diagnostics.filter((d) => d.severity === "error").map((d) => `${d.code}: ${d.message}`);
}

describe("the path of an api route", () => {
  it.each([
    ["total", "/total"],
    ["/total/:id", "/total/{id}"],
  ])("%s is refused with the spelling that works", async (path, wanted) => {
    expect((await errors(`route GET "${path}" send C.Total`))[0]).toBe(
      `loom.route-path-invalid: \`route GET "${path}"\` is not a path of the api. Write \`"${wanted}"\`.`,
    );
  });

  it("has no query", async () => {
    expect((await errors('route GET "/total?x=1" send C.Total')).join()).toContain(
      "loom.route-path-invalid",
    );
  });

  it("is not one the generated runtime keeps for itself", async () => {
    // Under the api's base the address is kept whether or not this deployable
    // serves it, so adding sign-in later refuses no route.
    const own = 'route GET "/auth/me" send C.Total';
    for (const auth of ["auth: required", ""])
      expect((await errors(own, auth)).map((e) => e.split(":")[0])).toEqual([
        "loom.route-path-reserved",
      ]);
    expect((await errors('route GET "/health" send C.Total')).join()).toContain(
      "loom.route-path-reserved: api 'A': 'GET /health' is the name of a route the generated runtime answers",
    );
    expect(await errors('route GET "/healthy" send C.Total')).toEqual([]);
  });
});

describe("the `httpStatus` lines of an api", () => {
  it.each([200, 302, 399, 600, 999])("an error does not answer %i", async (code) => {
    expect(await errors(`httpStatus Closed -> ${code}`)).toEqual([
      `loom.api-status-error-code: api 'A' answers the error 'Closed' with ${code}. An error's status is from 400 to 599.`,
    ]);
  });

  it("a built-in error neither, and each record has one line", async () => {
    expect((await errors("httpStatus NotFound -> 200")).length).toBe(1);
    expect(await errors("httpStatus Closed -> 409 httpStatus Closed -> 410")).toEqual([
      "loom.api-status-duplicate: api 'A' has two 'httpStatus Closed' lines, and only the last applies. Remove one.",
    ]);
    expect(await errors("httpStatus Closed -> 409 httpStatus NotFound -> 410")).toEqual([]);
  });
});

describe("a GET route", () => {
  it("sends no command, and a POST may send a query", async () => {
    expect(await errors('route GET "/ping" send C.Ping')).toEqual([
      "loom.route-get-command: api 'A' sends the command 'C.Ping' on `GET /ping`, and a GET may be repeated or prefetched. Use POST, or make it a query.",
    ]);
    expect(await errors('route POST "/total" send C.Total')).toEqual([]);
  });
});
