// `loom_run_tests` — the one tool that executes the model.
//
// Executing needs a process and a database, so it is a host tool: a transport
// that has a `TestRunner` layers it over the pure catalog with `withHostTools`
// (the MCP server does), and one that has none does not offer it.

import { type RunTestsInput, runTests, type TestRunner } from "../api/run-tests.js";
import type { ToolDef } from "./catalog.js";

export function runTestsTool(runner: TestRunner): ToolDef {
  return {
    name: "loom_run_tests",
    description:
      "Run the model's own tests and say which pass: every `test` block, and every `test e2e` against the node backend, as the generated node code on an in-process Postgres. No Docker, and no generated files are written to the project. Use it after an edit validates. Returns `{ ok, summary, results, verification?, error?, diagnostics }`: each result is `pass`, `fail` with `error`, or `skip` with the `reason` it did not run (a ui test, a backend that is not node, a service outside the process, a missing extern implementation) — a skipped test is not a passed one. `verification` is the verdict per requirement, and `results` is what `ddd verify --results` reads. A model that does not validate runs nothing and returns its diagnostics. The first run on a machine downloads the generated backend's npm dependencies into the user's cache directory.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "The .ddd model source." },
        claims: {
          type: "object",
          description:
            "Claims of the signed-in development user the `test e2e` requests carry, by `user` field name (e.g. { role: 'agent' }).",
          additionalProperties: true,
        },
        implementations: {
          type: "array",
          description:
            "Your extern implementation files, at the paths `loom_hatches` lists. A model with a missing one runs no test.",
          items: {
            type: "object",
            properties: { path: { type: "string" }, content: { type: "string" } },
            required: ["path", "content"],
            additionalProperties: false,
          },
        },
      },
      required: ["source"],
      additionalProperties: false,
    },
    handler: (args) => {
      if (typeof args.source !== "string") throw new Error("'source' must be a string");
      return runTests(args.source, runner, runInput(args));
    },
  };
}

function runInput(args: Record<string, unknown>): RunTestsInput {
  const { claims, implementations } = args;
  if (
    claims !== undefined &&
    (typeof claims !== "object" || claims === null || Array.isArray(claims))
  ) {
    throw new Error("'claims' must be an object");
  }
  const isFile = (f: unknown): f is { path: string; content: string } =>
    typeof (f as { path?: unknown } | null)?.path === "string" &&
    typeof (f as { content?: unknown }).content === "string";
  if (
    implementations !== undefined &&
    !(Array.isArray(implementations) && implementations.every(isFile))
  ) {
    throw new Error("'implementations' must be a list of { path, content }");
  }
  return {
    ...(claims ? { claims: claims as Record<string, unknown> } : {}),
    ...(implementations ? { implementations } : {}),
  };
}
