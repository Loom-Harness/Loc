import { describe, expect, it } from "vitest";
import {
  diffOpenApi,
  type OpenApiDocument,
  renderOpenApiDiff,
} from "../../src/system/openapi-diff.js";

// The shape the generated node backend serves: an `addLine` operation with a
// path parameter, a request body and a 204, a list with a query parameter,
// and the component schemas both reference.
function base(): OpenApiDocument {
  return {
    paths: {
      "/health": { get: { responses: { 200: { description: "ok" } } } },
      "/api/purchase-orders": {
        get: {
          parameters: [
            { name: "page", in: "query", required: false, schema: { type: "integer" } },
            { $ref: "#/components/parameters/TenantContext" },
          ],
          responses: {
            200: {
              description: "OK",
              content: {
                "application/json": {
                  schema: {
                    type: "array",
                    items: { $ref: "#/components/schemas/PurchaseOrderResponse" },
                  },
                },
              },
            },
          },
        },
      },
      "/api/purchase-orders/{purchaseOrderId}/add-line": {
        post: {
          parameters: [
            { name: "purchaseOrderId", in: "path", required: true, schema: { type: "string" } },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: { $ref: "#/components/schemas/AddLineRequest" } },
            },
          },
          responses: {
            204: { description: "No Content" },
            404: { description: "Not Found" },
          },
        },
      },
    },
    components: {
      parameters: {
        TenantContext: {
          name: "x-tenant-context",
          in: "header",
          required: false,
          schema: { type: "string" },
        },
      },
      schemas: {
        AddLineRequest: {
          type: "object",
          properties: {
            productId: { type: "string", format: "uuid" },
            qty: { type: "integer" },
            note: { type: "string" },
          },
          required: ["productId", "qty"],
        },
        PurchaseOrderResponse: {
          type: "object",
          properties: {
            id: { type: "string" },
            number: { type: "string", description: "the number" },
          },
          required: ["id", "number"],
        },
      },
    },
  };
}

type Mutable = { -readonly [K in keyof OpenApiDocument]: NonNullable<OpenApiDocument[K]> } & {
  paths: Record<string, Record<string, Record<string, unknown>>>;
  components: {
    schemas: Record<string, Record<string, unknown>>;
    parameters: Record<string, unknown>;
  };
};

function changed(edit: (d: Mutable) => void): OpenApiDocument {
  const d = structuredClone(base()) as Mutable;
  edit(d);
  return d;
}

const ADD_LINE = "/api/purchase-orders/{purchaseOrderId}/add-line";
const kinds = (prev: OpenApiDocument, next: OpenApiDocument) =>
  diffOpenApi(prev, next).changes.map(
    (c) =>
      `${c.breaking ? "BREAKING" : "compatible"} ${c.kind} ${c.subject}${c.field ? ` ${c.field}` : ""}`,
  );

describe("diffOpenApi", () => {
  it("finds no change between a document and itself", () => {
    const diff = diffOpenApi(base(), base());
    expect(diff.changes).toEqual([]);
    expect(diff.breaking).toBe(false);
  });

  it("classifies a removed operation as breaking (#5797)", () => {
    const next = changed((d) => {
      delete d.paths[ADD_LINE];
    });
    expect(kinds(base(), next)).toEqual([
      "BREAKING operation-removed POST /api/purchase-orders/{}/add-line",
    ]);
    expect(diffOpenApi(base(), next).breaking).toBe(true);
  });

  it("classifies a renamed operation as a removal plus an addition (#5797)", () => {
    const next = changed((d) => {
      d.paths["/api/purchase-orders/{purchaseOrderId}/add-line-renamed"] = d.paths[
        ADD_LINE
      ] as never;
      delete d.paths[ADD_LINE];
    });
    expect(kinds(base(), next)).toEqual([
      "BREAKING operation-removed POST /api/purchase-orders/{}/add-line",
      "compatible operation-added POST /api/purchase-orders/{}/add-line-renamed",
    ]);
  });

  // A generated client calls an operation by its operationId, so a rename at
  // the same route breaks it even when no schema changes.
  it("classifies a changed operationId as breaking", () => {
    const named = (id: string) =>
      changed((d) => {
        const op = d.paths[ADD_LINE]!.post as unknown as { operationId: string };
        op.operationId = id;
      });
    expect(kinds(named("addLineOrder"), named("addLine"))).toEqual([
      "BREAKING operation-renamed POST /api/purchase-orders/{}/add-line",
    ]);
  });

  it("classifies an added operation as compatible", () => {
    expect(
      kinds(
        changed((d) => delete d.paths[ADD_LINE]),
        base(),
      ),
    ).toEqual(["compatible operation-added POST /api/purchase-orders/{}/add-line"]);
  });

  it("ignores infrastructure paths", () => {
    expect(
      kinds(
        base(),
        changed((d) => delete d.paths["/health"]),
      ),
    ).toEqual([]);
  });

  it("does not read a path-parameter rename as a new route", () => {
    const next = changed((d) => {
      const op = d.paths[ADD_LINE] as Record<string, { parameters: Array<{ name: string }> }>;
      (op.post as { parameters: Array<{ name: string }> }).parameters[0] = {
        ...(op.post?.parameters[0] as object),
        name: "id",
      } as { name: string };
      d.paths["/api/purchase-orders/{id}/add-line"] = op as never;
      delete d.paths[ADD_LINE];
    });
    expect(kinds(base(), next)).toEqual([]);
  });

  it("classifies parameter changes (#5797)", () => {
    const list = (d: Mutable) => d.paths["/api/purchase-orders"]?.get as { parameters: unknown[] };
    expect(
      kinds(
        base(),
        changed((d) => list(d).parameters.splice(0, 1)),
      ),
    ).toEqual(["BREAKING parameter-removed GET /api/purchase-orders query:page"]);
    expect(
      kinds(
        base(),
        changed((d) =>
          list(d).parameters.push({
            name: "q",
            in: "query",
            required: true,
            schema: { type: "string" },
          }),
        ),
      ),
    ).toEqual(["BREAKING parameter-added-required GET /api/purchase-orders query:q"]);
    expect(
      kinds(
        base(),
        changed((d) =>
          list(d).parameters.push({ name: "q", in: "query", schema: { type: "string" } }),
        ),
      ),
    ).toEqual(["compatible parameter-added-optional GET /api/purchase-orders query:q"]);
    expect(
      kinds(
        base(),
        changed(
          (d) => ((list(d).parameters[0] as { schema: unknown }).schema = { type: "string" }),
        ),
      ),
    ).toEqual(["BREAKING parameter-type-changed GET /api/purchase-orders query:page"]);
    expect(
      kinds(
        base(),
        changed((d) => ((list(d).parameters[0] as { required: boolean }).required = true)),
      ),
    ).toEqual(["BREAKING parameter-made-required GET /api/purchase-orders query:page"]);
  });

  it("resolves a referenced parameter", () => {
    const next = changed((d) => {
      (d.components.parameters.TenantContext as { required: boolean }).required = true;
    });
    expect(kinds(base(), next)).toEqual([
      "BREAKING parameter-made-required GET /api/purchase-orders header:x-tenant-context",
    ]);
  });

  it("classifies a changed request property list (#5797: qty int → string)", () => {
    const next = changed((d) => {
      (d.components.schemas.AddLineRequest?.properties as Record<string, unknown>).qty = {
        type: "string",
      };
      delete (d.components.schemas.AddLineRequest?.properties as Record<string, unknown>).note;
    });
    expect(kinds(base(), next)).toEqual([
      "BREAKING property-removed AddLineRequest note",
      "BREAKING property-type-changed AddLineRequest qty",
    ]);
  });

  it("classifies required and optional property additions", () => {
    const add = (required: boolean) =>
      changed((d) => {
        const s = d.components.schemas.PurchaseOrderResponse as {
          properties: Json;
          required: string[];
        };
        s.properties.total = { type: "number" };
        if (required) s.required.push("total");
      });
    expect(kinds(base(), add(true))).toEqual([
      "BREAKING property-added-required PurchaseOrderResponse total",
    ]);
    expect(kinds(base(), add(false))).toEqual([
      "compatible property-added-optional PurchaseOrderResponse total",
    ]);
  });

  it("classifies optionality shifts", () => {
    const relaxed = changed((d) => {
      (d.components.schemas.AddLineRequest as { required: string[] }).required = ["productId"];
    });
    expect(kinds(base(), relaxed)).toEqual([
      "compatible property-made-optional AddLineRequest qty",
    ]);
    expect(kinds(relaxed, base())).toEqual(["BREAKING property-made-required AddLineRequest qty"]);
  });

  it("ignores annotations", () => {
    const next = changed((d) => {
      (
        (d.components.schemas.PurchaseOrderResponse?.properties as Json).number as Json
      ).description = "other";
    });
    expect(kinds(base(), next)).toEqual([]);
  });

  it("classifies schema removal and addition", () => {
    const next = changed((d) => {
      d.components.schemas.Other = { type: "string" };
      delete d.components.schemas.AddLineRequest;
    });
    expect(kinds(base(), next)).toEqual([
      "BREAKING schema-removed AddLineRequest",
      "compatible schema-added Other",
    ]);
  });

  it("classifies request-body, response-body and status changes", () => {
    const post = (d: Mutable) => d.paths[ADD_LINE]?.post as Json;
    expect(
      kinds(
        base(),
        changed(
          (d) =>
            ((post(d).requestBody as Json).content = {
              "application/json": { schema: { type: "object" } },
            }),
        ),
      ),
    ).toEqual(["BREAKING request-body-changed POST /api/purchase-orders/{}/add-line"]);
    expect(
      kinds(
        base(),
        changed((d) => delete post(d).requestBody),
      ),
    ).toEqual(["BREAKING request-body-removed POST /api/purchase-orders/{}/add-line"]);
    expect(
      kinds(
        base(),
        changed((d) => {
          const r = post(d).responses as Json;
          r[201] = { description: "Created" };
          delete r[204];
        }),
      ),
    ).toEqual(["BREAKING success-status-changed POST /api/purchase-orders/{}/add-line"]);
    expect(
      kinds(
        base(),
        changed((d) => {
          const get = d.paths["/api/purchase-orders"]?.get as Json;
          ((get.responses as Json)[200] as Json).content = {
            "application/json": { schema: { $ref: "#/components/schemas/PurchaseOrderResponse" } },
          };
        }),
      ),
    ).toEqual(["BREAKING response-body-changed GET /api/purchase-orders"]);
  });

  it("renders breaking and compatible changes", () => {
    const next = changed((d) => {
      delete d.paths[ADD_LINE];
      d.components.schemas.Other = { type: "string" };
    });
    expect(renderOpenApiDiff(diffOpenApi(base(), next))).toBe(
      [
        "BREAKING OpenAPI contract changes (1):",
        "Breaking:",
        "  - operation POST /api/purchase-orders/{}/add-line removed",
        "Compatible:",
        "  - schema Other added",
        "",
      ].join("\n"),
    );
    expect(renderOpenApiDiff(diffOpenApi(base(), base()))).toBe(
      "No changes to the OpenAPI contract.\n",
    );
  });
});

type Json = Record<string, unknown>;

describe("a component that only changed its name", () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const enumOf = (...values: string[]) => ({ type: "string", enum: values });
  const get = (record: string) => ({
    get: { responses: { 200: { content: { "application/json": { schema: ref(record) } } } } },
  });
  /** Two operations, each answering its own context's `Kind`, by the names given. */
  const named = (
    billing: string,
    sales: string,
    values: { billing: object; sales: object } = {
      billing: enumOf("draft", "paid"),
      sales: enumOf("quote", "offer"),
    },
  ): OpenApiDocument => {
    const record = (kind: string) => ({ type: "object", properties: { kind: ref(kind) } });
    return {
      paths: { "/api/bill": get("BillResponse"), "/api/deal": get("DealResponse") },
      components: {
        schemas: {
          BillResponse: record(billing),
          DealResponse: record(sales),
          [billing]: values.billing,
          [sales]: values.sales,
        },
      },
    };
  };

  it("is compatible, and the change is named", () => {
    const d = diffOpenApi(named("Kind", "SalesKind"), named("Kind", "DealKind"));
    expect(d.changes.map((c) => [c.kind, c.breaking, c.from, c.to])).toEqual([
      ["schema-renamed", false, "SalesKind", "DealKind"],
    ]);
  });

  it("is compatible where the bare name goes to the other context's", () => {
    const d = diffOpenApi(named("Kind", "SalesKind"), named("BillingKind", "Kind"));
    expect(d.breaking).toBe(false);
    expect(d.changes.map((c) => [c.kind, c.from, c.to])).toEqual([
      ["schema-renamed", "Kind", "BillingKind"],
      ["schema-renamed", "SalesKind", "Kind"],
    ]);
  });

  it("is breaking where a value goes with the name", () => {
    const next = named("BillingKind", "Kind", {
      billing: enumOf("draft", "paid"),
      sales: enumOf("quote"),
    });
    const d = diffOpenApi(named("Kind", "SalesKind"), next);
    expect(d.changes.filter((c) => c.breaking).map((c) => [c.kind, c.subject, c.field])).toEqual([
      ["property-type-changed", "DealResponse", "kind"],
      ["schema-removed", "SalesKind", undefined],
    ]);
  });

  it("is breaking where a field takes the other one's values", () => {
    const next = named("Kind", "SalesKind");
    const bill = next.components!.schemas!.BillResponse as { properties: object };
    bill.properties = { kind: ref("SalesKind") };
    expect(diffOpenApi(named("Kind", "SalesKind"), next).breaking).toBe(true);
  });

  it("ends on a component that refers to itself", () => {
    const tree = (name: string): OpenApiDocument => ({
      paths: { "/api/tree": get(name) },
      components: { schemas: { [name]: { type: "object", properties: { child: ref(name) } } } },
    });
    expect(diffOpenApi(tree("Node"), tree("TreeNode")).changes.map((c) => c.kind)).toEqual([
      "schema-renamed",
    ]);
  });
});
