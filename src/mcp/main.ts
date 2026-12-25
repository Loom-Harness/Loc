// ---------------------------------------------------------------------------
// src/mcp/main.ts — the stdio entrypoint for the Loom MCP server.
//
// Compiled to `out/mcp/main.js` and invoked by the `packages/ddd-mcp/bin.js`
// shim (`npx ddd-mcp`).  Connects the catalog-backed server (`server.ts`) to a
// stdio transport — the conventional MCP wiring for a host that spawns the
// server as a subprocess.  Mirrors `src/cli/main.ts`'s role for the CLI bin.
// ---------------------------------------------------------------------------

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createFastHost } from "../cli/fast/host.js";
import { runTestsTool } from "../tools/index.js";
import { createServer } from "./server.js";

export async function main(): Promise<void> {
  // Starts nothing until the first `loom_run_tests`; then the next run's
  // process waits between calls, so a repeat run is fast.
  const host = createFastHost({ keepWarm: true, onProgress: (line) => console.error(line) });
  const server = createServer([runTestsTool(host)]);
  process.stdin.once("end", () => {
    void host.close().finally(() => process.exit(0));
  });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // The process stays alive on the stdio transport until the host closes it.
}

main().catch((err) => {
  // Diagnostics go to stderr — stdout is the MCP transport channel and must
  // carry only protocol frames.
  console.error(err);
  process.exit(1);
});
