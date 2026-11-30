// Auto-generated.  Do not edit by hand.
import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { frameworkProblemBody, ProblemDetails, UuidString, newApp, problemParams, requireJsonContentType } from "./problem-details";
import { HTTPException } from "hono/http-exception";
import * as Ids from "../domain/ids";
import { DomainError, AggregateNotFoundError, DisallowedError, ForbiddenError, ExternHandlerError, ConcurrencyError } from "../domain/errors";
import { deferredDispatcher, type DomainEventDispatcher } from "../domain/events";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { requestLog } from "../obs/als";
import type * as schema from "../db/schema";
import { startRun, drive, recover, readInstance, ensureRunTable } from "./runs";

const TransferRequest = z.object({
  acct: UuidString,
  n: z.number().int().min(-2147483648, "Integer out of range").max(2147483647, "Integer out of range").openapi({ format: "int32" }),
  fee: z.number().int().min(-2147483648, "Integer out of range").max(2147483647, "Integer out of range").openapi({ format: "int32" }),
}).openapi("TransferRequest");

/** A failure inside a workflow step: the failure itself, and the step it happened in. */
class StepFailedError extends Error {
  readonly step: string;
  readonly failure: unknown;
  constructor(step: string, failure: unknown) {
    super(failure instanceof Error ? failure.message : String(failure));
    this.step = step;
    this.failure = failure;
  }
}

/** Run one step.  A step that commits on its own logs `step_committed`; a failure is
 *  logged and rethrown; a failure inside a named step block carries the name of the block. */
async function runStep<T>(workflow: string, step: string, commits: boolean, named: boolean, run: () => Promise<T>): Promise<T> {
  try {
    const result = await run();
    if (commits) requestLog().info({ event: "step_committed", workflow, step });
    return result;
  } catch (err) {
    requestLog().warn({ event: "step_failed", workflow, step: step, error: err instanceof Error ? err.message : String(err) });
    throw named && !(err instanceof StepFailedError) ? new StepFailedError(step, err) : err;
  }
}

/** Run the undos of the committed steps, newest first; one that fails is logged and the rest still run. */
async function runUndos(workflow: string, undos: { step: string; run: () => Promise<void> }[]): Promise<void> {
  for (const undo of undos.splice(0).reverse()) {
    try {
      await undo.run();
    } catch (err) {
      requestLog().warn({ event: "step_failed", workflow, step: undo.step, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

export function workflowsRoutes(
  db: NodePgDatabase<typeof schema>,
  events: DomainEventDispatcher,
): OpenAPIHono {
  const app = newApp();

  app.openapi(
    createRoute({
      method: "post",
      path: "/transfer",
      tags: ["workflows"],
      operationId: "transferWorkflow",
      request: {
        body: { content: { "application/json": { schema: TransferRequest } } },
      },
      responses: {
        204: { description: "No content" },
        400: { description: "Bad Request", content: { "application/problem+json": { schema: ProblemDetails } } },
        415: { description: "Unsupported Media Type", content: { "application/problem+json": { schema: ProblemDetails } } },
        422: { description: "Unprocessable Entity", content: { "application/problem+json": { schema: ProblemDetails } } },
      },
    }),
    async (httpCtx) => {
      requireJsonContentType(httpCtx);
      const body = httpCtx.req.valid("json");
      requestLog().info({ event: "workflow_started", workflow: "Transfer" });
      httpCtx.set("workflow", "Transfer");
      const acct = Ids.AccountId(body.acct);
      const n = body.n;
      const fee = body.fee;
      // SPIKE: `create` runs in the request under a run row (row 402/406).
      const runId = await startRun(db, "create", { acct, n, fee });
      const run = await drive(db, events, runId);
      httpCtx.header("Location", `/api/workflows/transfer/instances/${runId}`);
      if (run.status === "done") { requestLog().info({ event: "workflow_completed", workflow: "Transfer" }); return httpCtx.body(null, 202); }
      return httpCtx.body(JSON.stringify({ type: "about:blank", title: "Unprocessable Entity", status: 422, detail: run.failure.problem.message, code: "problem.domain-floor", step: run.failure.step }), 422, { "content-type": "application/problem+json" });
    },
  );

  app.onError((thrown, c) => {
    const failedStep = thrown instanceof StepFailedError ? thrown.step : undefined;
    const err = thrown instanceof StepFailedError ? thrown.failure : thrown;
    const trace_id = c.get("requestId") ?? "";
    const failedWorkflow = c.get("workflow");
    if (failedWorkflow !== undefined) {
      c.get("log").error({ event: "workflow_failed", workflow: failedWorkflow, error: err instanceof Error ? err.message : String(err) });
    }
    const problem = (status: 400 | 403 | 404 | 409 | 422 | 500, title: string, detail: string, code: string, params?: Record<string, unknown>) => c.body(JSON.stringify({ type: "about:blank", title, status, detail, instance: c.req.path, code, ...problemParams(code, c.req.path, params), ...(failedStep === undefined ? {} : { step: failedStep }) }), status, { "content-type": "application/problem+json", "x-request-id": trace_id });
    if (err instanceof ForbiddenError) { c.get("log").warn({ event: "forbidden", message: err.message, status: 403 }); return problem(403, "Forbidden", err.detail, "problem.forbidden"); }
    if (err instanceof DisallowedError) return problem(409, "Disallowed", err.message, "problem.state-gate");
    if (err instanceof DomainError) return problem(422, "Unprocessable Entity", err.message, err.problemCode);
    if (err instanceof AggregateNotFoundError) return problem(404, "Not Found", err.message, "problem.not-found");
    if (err instanceof ConcurrencyError) return problem(409, "Conflict", err.message, "problem.version-conflict");
    if (err instanceof ExternHandlerError) { c.get("log").error({ event: "extern_handler_threw", aggregate: err.aggName, op: err.opName, error: err.message }); return problem(500, "Internal Server Error", "internal", "problem.internal", { requestId: trace_id }); }
    if (err instanceof HTTPException) { c.get("log").warn({ event: "client_error", error: err.message, status: err.status }); return c.body(frameworkProblemBody(err.status, err.message, c.req.path), err.status, { "content-type": "application/problem+json", "x-request-id": trace_id }); }
    c.get("log").error({ event: "internal_error", error: err instanceof Error ? err.message : String(err), status: 500 });
    return problem(500, "Internal Server Error", "internal", "problem.internal", { requestId: trace_id });
  });

  // SPIKE: a background run, as the relay would start for an `on(e)` handler: 202 at once.
  app.post("/transfer-bg", async (c) => {
    const b = await c.req.json();
    const runId = await startRun(db, "on:Started", { acct: b.acct, n: b.n, fee: b.fee }, b.messageId);
    setImmediate(() => { drive(db, events, runId).catch((e) => console.error("SPIKE drive", e.message)); });
    return c.body(null, 202, { Location: `/api/workflows/transfer/instances/${runId}` });
  });
  app.get("/transfer/instances/:id", async (c) => {
    const i = await readInstance(db, c.req.param("id"));
    return i ? c.json(i) : c.body(null, 404);
  });
  void ensureRunTable(db).then(() => { void recover(db, events); setInterval(() => void recover(db, events), 500); });
  return app;
}
