import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { WorkflowStmtIR } from "../../src/ir/types/loom-ir.js";
import { workflowCanAnswerNotFound } from "../../src/ir/types/loom-ir.js";
import { notFoundStmtDetail } from "../../src/ir/util/wire-policy.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel, enrichedContexts } from "../_helpers/ir.js";
import { workflowText } from "../_helpers/node-layout.js";
import { platformSource } from "../fixtures/corpus/backends.js";

// `notFound` / `notFound "detail"` — the statement that lets an `else` answer
// the not-found ProblemDetails.  Each backend raises the SAME error its by-id
// read raises on a miss, so the router's existing not-found arm renders the
// identical envelope; the booted proof is the `not-found-statement` corpus
// case's wire golden.  These pin the emission per backend.

const FIXTURE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../fixtures/corpus/not-found-statement.ddd"),
  "utf8",
);
const on = (platform: string) => FIXTURE.replace("__PLATFORM__", platformSource(platform));

function fileWith(files: Map<string, string>, needle: string): string {
  const hit = [...files.entries()].filter(([, c]) => c.includes(needle));
  expect(
    hit.map(([p]) => p),
    `no emitted file contains ${needle}`,
  ).not.toHaveLength(0);
  return hit.map(([, c]) => c).join("\n");
}

describe("notFound — lowering", () => {
  it("lowers to a `not-found` statement; a bare one in an `if let` else names the lookup's aggregate", async () => {
    const ctx = enrichedContexts(await buildLoomModel(on("node"))).find((c) => c.name === "Desk")!;
    const elseOf = (stmts: readonly WorkflowStmtIR[]) => {
      const iflet = stmts.find((s) => s.kind === "if-let");
      return iflet?.kind === "if-let" ? iflet.elseBody : undefined;
    };
    const handler = (name: string) => (ctx.commandHandlers ?? []).find((h) => h.name === name)!;
    expect(elseOf(handler("EscalateOpen").statements)).toEqual([
      expect.objectContaining({ kind: "not-found", detail: "no open ticket", subject: "Ticket" }),
    ]);
    const bare = elseOf(handler("CloseOpen").statements)?.[0];
    expect(bare).toMatchObject({ kind: "not-found", subject: "Ticket" });
    expect(bare && "detail" in bare ? bare.detail : undefined).toBeUndefined();
    expect(notFoundStmtDetail({ subject: "Ticket" })).toBe("Ticket not found");
    expect(notFoundStmtDetail({ detail: "no open ticket", subject: "Ticket" })).toBe(
      "no open ticket",
    );
    expect(notFoundStmtDetail({})).toBe("Resource not found");
  });

  it("makes a workflow that says it declare the not-found rung", async () => {
    const ctx = enrichedContexts(await buildLoomModel(on("node"))).find((c) => c.name === "Desk")!;
    const wf = ctx.workflows.find((w) => w.name === "escalateFirst")!;
    expect(workflowCanAnswerNotFound(wf)).toBe(true);
  });
});

describe("notFound — per-backend emission raises the by-id miss's own error", () => {
  it("node: AggregateNotFoundError, answered by the router's not-found arm", async () => {
    const files = await generateSystemFiles(on("node"));
    const handlers = fileWith(files, 'throw new AggregateNotFoundError("no open ticket");');
    expect(handlers).toContain('throw new AggregateNotFoundError("Ticket not found");');
    expect(handlers).toMatch(
      /import \{[^}]*AggregateNotFoundError[^}]*\} from "\.\.\/kernel\/errors"/,
    );
    expect(fileWith(files, "serve(app,")).toContain("answerErrors(");
    const answers = [...files].find(([p]) => p.endsWith("platform/error-answers.ts"))?.[1];
    expect(answers).toMatch(
      /if \(err instanceof AggregateNotFoundError\) \{[\s\S]*?return problem\(404/,
    );
    const wf = workflowText(files);
    expect(wf).toContain('throw new AggregateNotFoundError("Ticket not found");');
  });
});
