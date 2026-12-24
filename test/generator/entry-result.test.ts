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
    const pay = section(wf, 'path: "/pay"', 'path: "/hold"');
    expect(pay).toContain("schema: z.union([ProblemDetails, PaymentDeclinedProblem])");
    expect(pay).toMatch(/type: "PaymentDeclined" \};\n\s+throw __rollback;/);
    expect(pay).toContain(
      'if (!(workflowResult.type === "PaymentDeclined")) await __deferred.flush();',
    );
    const answer = pay.indexOf("return answerProblem(httpCtx, 409,");
    const dispatch = pay.indexOf("for (const ev of workflowEvents)");
    expect(answer).toBeGreaterThan(0);
    expect(dispatch).toBeGreaterThan(answer);
    expect(pay).toMatch(/workflowResult = \{ \.\.\..*, type: "Receipt" \};/);
  });

  it("answers the correlated workflow's instance state for `return this`", async () => {
    const wf = await fileEnding("node", "host/workflows.ts");
    const hold = section(wf, 'path: "/hold"', "app.openapi(");
    expect(hold).toContain('return answer(httpCtx, wireArm("Hold", holdInstanceWire('));
  });

  it("a commandHandler answers the aggregate arm through its serializer", async () => {
    const routes = await fileEnding("node", "/bank-api/routes.ts");
    expect(routes).toContain('return wireArm("Account", accountWire(');
    expect(routes).toContain("throw __rollback;");
  });
});

describe("expected-failure entry result — Python", () => {
  it("answers the error at 409 (the 4xx rolls the request back) before dispatching", async () => {
    const r = await fileEnding("python", "app/http/workflows_routes.py");
    const pay = section(r, "async def pay_workflow(", "async def ");
    const answer = pay.indexOf("status_code=409");
    expect(answer).toBeGreaterThan(0);
    expect(pay.indexOf("await dispatcher.dispatch(ev)")).toBeGreaterThan(answer);
  });
});

describe("expected-failure entry result — node on MikroORM", () => {
  // The router's `db` is an EntityManager there, whose transaction seam is
  // `transactional`; drizzle's `transaction` does not exist on it.
  it("runs a routed handler's command in the EntityManager's transaction", async () => {
    const all = await generateSystemFiles(
      // MikroORM renders no observer, so the fixture runs here without its
      // change trail.
      readFileSync("test/fixtures/corpus/workflow-expected-failure.ddd", "utf8")
        .replace("is changeAudited, ", "is ")
        // The fixture's own tests read the trail, so they stay behind.
        .replace(/\n {2}test e2e[\s\S]*\n}\s*$/, "\n}\n")
        .replace("__PLATFORM__", platformSource("node { persistence: mikroorm }")),
    );
    const key = [...all.keys()].find(
      (k) => /\/[\w-]+\/routes\.ts$/.test(k) && all.get(k)!.includes("handlerResult"),
    )!;
    const routes = all.get(key)!;
    expect(routes).toContain("await db.transactional(async (tx) => {");
    expect(routes).not.toContain("await db.transaction(async (tx) => {");
  });
});
