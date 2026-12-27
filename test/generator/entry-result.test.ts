// A routed workflow `create` / `commandHandler` answering `T or E`, on the
// four backends that render it.  Each runs the command in one transaction and
// rolls the WHOLE command back when the answer is an `error` variant — the
// saves before it, the error arm's own writes and every event — then answers
// the error at its mapped status as problem+json; a success commits, then
// dispatches, then answers 200 with the tagged success variant.  The
// behavioural witness is corpus `workflow-expected-failure`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { workflowText } from "../_helpers/node-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const SOURCE = (platform: string) =>
  readFileSync("test/fixtures/corpus/workflow-expected-failure.ddd", "utf8").replace(
    "__PLATFORM__",
    platformSource(platform),
  );

const cache = new Map<string, Promise<Map<string, string>>>();
const files = (platform: string) => {
  let hit = cache.get(platform);
  if (!hit) {
    hit = generateSystemFiles(SOURCE(platform));
    cache.set(platform, hit);
  }
  return hit;
};
const fileEnding = async (platform: string, suffix: string): Promise<string> => {
  const all = await files(platform);
  if (suffix.endsWith("host/workflows.ts")) return workflowText(all);
  const key = dotnetPaths(all, suffix)[0];
  if (!key) throw new Error(`no ${suffix} among ${[...all.keys()].join(", ")}`);
  return all.get(key)!;
};
const section = (text: string, start: string, end: string): string => {
  const i = text.indexOf(start);
  expect(i).toBeGreaterThanOrEqual(0);
  const j = text.indexOf(end, i + start.length);
  return text.slice(i, j < 0 ? undefined : j);
};

describe("expected-failure entry result — node", () => {
  it("rolls the transaction back on the error, answers 409 and dispatches only on success", async () => {
    const wf = await fileEnding("node", "host/workflows.ts");
    const route = section(wf, 'path: "/pay"', 'path: "/hold"');
    const pay = section(wf, "export async function startPay(", "\n}\n");
    expect(route).toContain("schema: z.union([ProblemDetails, PaymentDeclinedProblem])");
    expect(pay).toMatch(/type: "PaymentDeclined" \};\n\s+throw rollback;/);
    // Raised behind the throw, in the transaction it rolls back.
    const raise = pay.indexOf("await work.raise(");
    expect(raise).toBeGreaterThan(pay.indexOf("throw rollback;"));
    expect(route).toContain('if (result.type === "PaymentDeclined") {');
    expect(route).toContain("return answerProblem(c, 409,");
    expect(pay).toMatch(/workflowResult = \{ \.\.\..*, type: "Receipt" \};/);
  });

  it("answers the correlated workflow's instance state for `return this`", async () => {
    const wf = await fileEnding("node", "host/workflows.ts");
    const hold = section(wf, "export async function startHold(", "\n}\n");
    expect(hold).toContain('return wireArm("Hold", holdInstanceWire(');
  });

  it("a commandHandler answers the aggregate arm through its serializer", async () => {
    const dispatch = await fileEnding("node", "/dispatch.ts");
    expect(dispatch).toContain('return wireArm("Account", accountWire(');
    expect(dispatch).toContain("throw rollback;");
  });
});

describe("expected-failure entry result — Python", () => {
  it("answers the error at 409 (the 4xx rolls the request back) before dispatching", async () => {
    const r = await fileEnding("python", "app/http/workflow_routes.py");
    const pay = section(r, "async def pay_workflow(", "async def ");
    const answer = pay.indexOf("status_code=409");
    expect(answer).toBeGreaterThan(0);
    expect(pay.indexOf("await dispatcher.dispatch(event)")).toBeGreaterThan(answer);
  });
});
