// Auto-generated.  Do not edit by hand.
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { ProblemDetails, UuidString, frameworkProblemBody, newApp, problemParams, parseIfMatch, requireJsonContentType, versionETag, domainFloorProblem } from "./problem-details";
import { HTTPException } from "hono/http-exception";
import { recordDomainFault, recordDomainOperation } from "../obs/metrics";
import { Product } from "../domain/product";
import type { ProductRepository } from "../db/repositories/product-repository";
import * as Ids from "../domain/ids";
import { DomainError, AggregateNotFoundError, DisallowedError, ForbiddenError, ExternHandlerError, ConcurrencyError } from "../domain/errors";
import { Money } from "../domain/value-objects";

const MoneySchema = z.object({
  amount: z.number(),
  currency: z.string().refine((s: string) => !s.includes("\u0000")),
}).openapi("Money").refine((data: any) => data.amount >= 0, { path: ["amount"], message: "Amount cannot be negative", params: { code: "Products.Money.rule.amountCannotBeNegative", reads: ["amount"], pointed: true } }).refine((data: any) => /^[A-Z]{3}$/.test(data.currency), { path: ["currency"], message: "Currency must be three uppercase letters", params: { code: "Products.Money.rule.currencyMustBeThreeUppercaseLetters", reads: ["currency"], pointed: true } });

export const CreateProductRequest = z.object({
  sku: z.string().refine((s: string) => !s.includes("\u0000")),
  price: MoneySchema,
}).openapi("CreateProductRequest").refine((data: any) => [...data.sku.trim()].length > 0, { path: ["sku"], message: "Sku is required", params: { code: "Products.Product.rule.skuIsRequired", reads: ["sku"], pointed: true } }).refine((data: any) => /^[A-Z0-9][A-Z0-9-]*$/.test(data.sku) && [...data.sku].length <= 40, { path: ["sku"], message: "Sku must be up to forty uppercase letters digits or dashes", params: { code: "Products.Product.rule.skuMustBeUpToFortyUppercaseLettersDigitsOrDashes", reads: ["sku"], pointed: true } });
const CreateProductResponse = z.object({ id: z.string() }).openapi("CreateProductResponse");

export const UpdateProductRequest = z.object({
  sku: z.string().refine((s: string) => !s.includes("\u0000")).optional(),
  price: MoneySchema.optional(),
}).openapi("UpdateProductRequest").refine((data: any) => data.sku === undefined || ([...data.sku.trim()].length > 0), { path: ["sku"], message: "Sku is required", params: { code: "Products.Product.rule.skuIsRequired", reads: ["sku"], pointed: true } }).refine((data: any) => data.sku === undefined || (/^[A-Z0-9][A-Z0-9-]*$/.test(data.sku) && [...data.sku].length <= 40), { path: ["sku"], message: "Sku must be up to forty uppercase letters digits or dashes", params: { code: "Products.Product.rule.skuMustBeUpToFortyUppercaseLettersDigitsOrDashes", reads: ["sku"], pointed: true } });

const AllQuery = z.object({
  page: z.coerce.number().int().min(1).max(1000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(20),
  sort: z.enum(["id", "sku", ""]).default("id"),
  dir: z.string().default("asc"),
}).openapi("AllQuery");
export const ProductResponse = z.object({
  id: z.string(),
  sku: z.string(),
  price: MoneySchema,
  rowVersion: z.number().int().openapi({ format: "int32" }),
  display: z.string(),
}).openapi("ProductResponse");
export const ProductListResponse = z.array(ProductResponse).openapi("ProductListResponse");
export const ProductPaged = z.object({ items: z.array(ProductResponse), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() }).openapi("ProductPaged");

export function productRoutes(repo: ProductRepository): OpenAPIHono {
  const app = newApp();

  app.openapi(
    createRoute({
      method: "post",
      path: "/",
      tags: ["CatalogApi"],
      operationId: "createProduct",
      request: {
        body: { content: { "application/json": { schema: CreateProductRequest } } },
      },
      responses: {
        201: {
          description: "Created",
          content: { "application/json": { schema: CreateProductResponse } },
        },
        400: { description: "Bad Request", content: { "application/problem+json": { schema: ProblemDetails } } },
        415: { description: "Unsupported Media Type", content: { "application/problem+json": { schema: ProblemDetails } } },
        422: { description: "Unprocessable Entity", content: { "application/problem+json": { schema: ProblemDetails } } },
      },
    }),
    async (c) => {
      requireJsonContentType(c);
      const body = c.req.valid("json");
      const created = Product.create({ sku: body.sku, price: new Money(body.price.amount, body.price.currency) });
      await repo.save(created);
      c.get("log").info({ event: "aggregate_created", aggregate: "Product", id: created.id as string });
      recordDomainOperation("Product", "create");
      return c.json({ id: created.id as string }, 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/{id}",
      tags: ["CatalogApi"],
      operationId: "getProductById",
      request: { params: z.object({ id: UuidString }) },
      responses: {
        200: { description: "OK", content: { "application/json": { schema: ProductResponse } } },
        404: { description: "Not Found", content: { "application/problem+json": { schema: ProblemDetails } } },
        422: { description: "Unprocessable Entity", content: { "application/problem+json": { schema: ProblemDetails } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const found = await repo.findById(Ids.ProductId(id));
      if (!found) throw new AggregateNotFoundError(`Product ${id} not found`);
      c.header("etag", versionETag(found.rowVersion));
      return c.json(repo.toWire(found) as z.infer<typeof ProductResponse>, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/{id}",
      tags: ["CatalogApi"],
      operationId: "destroyProduct",
      request: { params: z.object({ id: UuidString }) },
      responses: {
        204: { description: "No Content" },
        404: { description: "Not Found", content: { "application/problem+json": { schema: ProblemDetails } } },
        409: { description: "Conflict", content: { "application/problem+json": { schema: ProblemDetails } } },
        422: { description: "Unprocessable Entity", content: { "application/problem+json": { schema: ProblemDetails } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const __loaded = await repo.getById(Ids.ProductId(id));
      const ifMatch = c.req.header("if-match");
      const expectedVersion = parseIfMatch(ifMatch, __loaded.rowVersion);
      if (expectedVersion !== __loaded.rowVersion) throw new ConcurrencyError("Product", id);
      try {
        await repo.delete(Ids.ProductId(id));
      } catch (err) {
        if (err && typeof err === "object" && ["23001", "23503"].includes(((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) as string)) {
          return c.body(JSON.stringify({ type: "about:blank", title: "Conflict", status: 409, detail: "Product is still referenced and cannot be deleted.", instance: c.req.path, code: "problem.referenced-in-use", ...problemParams("problem.referenced-in-use", c.req.path) }), 409, { "content-type": "application/problem+json" });
        }
        throw err;
      }
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/{id}/update",
      tags: ["CatalogApi"],
      operationId: "updateProduct",
      request: {
        params: z.object({ id: UuidString }),
        body: { content: { "application/json": { schema: UpdateProductRequest } } },
      },
      responses: {
        204: { description: "No content" },
        400: { description: "Bad Request", content: { "application/problem+json": { schema: ProblemDetails } } },
        404: { description: "Not Found", content: { "application/problem+json": { schema: ProblemDetails } } },
        409: { description: "Conflict", content: { "application/problem+json": { schema: ProblemDetails } } },
        415: { description: "Unsupported Media Type", content: { "application/problem+json": { schema: ProblemDetails } } },
        422: { description: "Unprocessable Entity", content: { "application/problem+json": { schema: ProblemDetails } } },
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      requireJsonContentType(c);
      const body = c.req.valid("json");
      c.get("log").info({ event: "operation_invoked", aggregate: "Product", op: "update", id });
      recordDomainOperation("Product", "update");
      const aggregate = await repo.getById(Ids.ProductId(id));
      const ifMatch = c.req.header("if-match");
      const expectedVersion = parseIfMatch(ifMatch, aggregate.rowVersion);
      aggregate.update((body.sku === undefined ? aggregate.sku : body.sku), (body.price === undefined ? aggregate.price : new Money(body.price.amount, body.price.currency)));
      await repo.save(aggregate, expectedVersion);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/",
      tags: ["CatalogApi"],
      operationId: "allProduct",
      request: { query: AllQuery },
      responses: {
        200: { description: "OK", content: { "application/json": { schema: ProductPaged } } },
        422: { description: "Unprocessable Entity", content: { "application/problem+json": { schema: ProblemDetails } } },
      },
    }),
    async (c) => {
      const params = c.req.valid("query");
      const result = await repo.all(params.page, params.pageSize, params.sort, params.dir);
      return c.json({ ...result, items: result.items.map((r) => repo.toWire(r)) } as z.infer<typeof ProductPaged>, 200);
    },
  );

  app.onError((err, c) => {
    const trace_id = c.get("requestId") ?? "";
    const problem = (status: 403 | 404 | 409 | 422 | 500, title: string, detail: string, code: string, params?: Record<string, unknown>) => c.body(JSON.stringify({ type: "about:blank", title, status, detail, instance: c.req.path, code, ...problemParams(code, c.req.path, params) }), status, { "content-type": "application/problem+json", "x-request-id": trace_id });
    if (err instanceof ForbiddenError) {
      c.get("log").warn({ event: "forbidden", aggregate: "Product", message: err.message, status: 403 });
      recordDomainFault("forbidden");
      return problem(403, "Forbidden", err.detail, "problem.forbidden");
    }
    if (err instanceof DisallowedError) {
      c.get("log").warn({ event: "disallowed", aggregate: "Product", message: err.message, status: 409 });
      recordDomainFault("disallowed");
      return problem(409, "Disallowed", err.message, "problem.state-gate");
    }
    if (err instanceof DomainError) {
      c.get("log").warn({ event: "domain_error", aggregate: "Product", message: err.message, status: 422 });
      recordDomainFault("domain_error");
      return domainFloorProblem(c, err, 422, "Unprocessable Entity") ?? problem(422, "Unprocessable Entity", err.message, err.problemCode);
    }
    if (err instanceof AggregateNotFoundError) {
      c.get("log").warn({ event: "not_found", aggregate: "Product", status: 404 });
      recordDomainFault("not_found");
      return problem(404, "Not Found", err.message, "problem.not-found");
    }
    if (err instanceof ConcurrencyError) {
      c.get("log").warn({ event: "conflict", aggregate: "Product", message: err.message, status: 409 });
      recordDomainFault("conflict");
      return problem(409, "Conflict", err.message, "problem.version-conflict");
    }
    if (err instanceof ExternHandlerError) {
      c.get("log").error({ event: "extern_handler_threw", aggregate: err.aggName, op: err.opName, error: err.message });
      return problem(500, "Internal Server Error", "internal", "problem.internal", { requestId: trace_id });
    }
    if (err instanceof HTTPException) {
      c.get("log").warn({ event: "client_error", error: err.message, status: err.status });
      return c.body(frameworkProblemBody(err.status, err.message, c.req.path), err.status, { "content-type": "application/problem+json", "x-request-id": trace_id });
    }
    c.get("log").error({ event: "internal_error", error: err instanceof Error ? err.message : String(err), status: 500 });
    return problem(500, "Internal Server Error", "internal", "problem.internal", { requestId: trace_id });
  });

  return app;
}
