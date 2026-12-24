import { wireStatus } from "../../ir/util/wire-policy.js";
import { renderHonoLogCall } from "../_obs/render-hono.js";
import { T } from "./ts-symbols.js";

/** A text too long for a unique or plain index is refused by Postgres with
 *  `program_limit_exceeded` (54000): an index row has a size limit.  It is the
 *  caller's value, so the answer is a 422 and not a 500. */
export function indexRowTooLargeArm(named: string): string[] {
  const status = wireStatus("field-invalid");
  const detail = "A value is too long for a unique or indexed field.";
  return [
    `    if (err && typeof err === "object" && ((err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code) === "54000") {`,
    `      ${renderHonoLogCall("domainError", `${named}message: (err as Error).message, status: ${status}`)}`,
    `      return c.body(${T.frameworkProblemBody}(${status}, ${JSON.stringify(detail)}, c.req.path), ${status}, { "content-type": "application/problem+json", "x-request-id": traceId });`,
    "    }",
  ];
}
