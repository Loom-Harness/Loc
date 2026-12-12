// Two of the three handler-body defects #2652 measured and left unfixed
// (#2659).  Both were SILENT: valid `.ddd`, output that either vanished or did
// not compile.  The third (an OPTIONAL find bound in a handler body) is a
// phase-⑦ refusal now and is pinned in `test/ir/handler-nullable-load.test.ts`.
//
//   A .NET dropped a handler touching NO aggregate — `emitExplicitHandlers`
//     did `const agg = primaryAgg(h); if (!agg) continue;` for both handler
//     kinds — so `commandHandler Echo(text: string): string { return text }`
//     AND its route were absent from the .NET project while the other four
//     backends emitted them.  Such a handler now files under the neutral
//     `Application/Handlers/` folder the extern handlers already use.
//
//   B java renamed a declared find literally named `byId` to `getById` and
//     wrapped its first argument in `new <Agg>Id(...)`.  With an `Agg id`
//     handler param — the ordinary path-param shape — that argument is ALREADY
//     an `OrderId`, so the emitted `ordersRepository.getById(new OrderId(orderId))`
//     is a javac `incompatible types` error, and the renamed method is not the
//     find that was declared.  No other backend did either half.
//
// Fixture: `test/fixtures/corpus/handler-triad.ddd` (the corpus copy, so the
// five compile legs build exactly what these assertions read).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dotnetPaths } from "../_helpers/dotnet-layout.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const FIXTURE = fileURLToPath(new URL("../fixtures/corpus/handler-triad.ddd", import.meta.url));

function source(platform: string): string {
  return readFileSync(FIXTURE, "utf8").replace("__PLATFORM__", platformSource(platform));
}

async function files(platform: string): Promise<Map<string, string>> {
  return generateSystemFiles(source(platform));
}

function fileEndingWith(m: Map<string, string>, suffix: string): string {
  const key = dotnetPaths(m, suffix)[0];
  expect(key, `${suffix} not emitted; have:\n${[...m.keys()].sort().join("\n")}`).toBeDefined();
  return m.get(key!)!;
}

describe("A — .NET emits a handler that touches no aggregate", () => {
  it("CONTROL — the other four backends emitted it all along", async () => {
    expect(fileEndingWith(await files("java"), "/EchoHandler.java")).toContain(
      "public String handle(String text)",
    );
    expect(fileEndingWith(await files("python"), "app/application/echo.py")).toContain("def echo(");
    // node inlines the handler body into the api's own routes file.
    expect(fileEndingWith(await files("node"), "/a/routes.ts")).toContain("/echo/");
  });
});
