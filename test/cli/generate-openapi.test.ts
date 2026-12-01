// `generate system --openapi`: where each node backend's document is written,
// and the refusal for a system with no node backend.  Reading the document
// installs the backend, so that half is in the opt-in
// `test/e2e/hono-openapi-document.test.ts`.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { inProcessOpenApiProjects, openApiArtifactPath } from "../../src/cli/openapi-extract.js";
import { mockSystem } from "../_helpers/mock-system.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "..", "bin", "cli.js");

describe("generate system --openapi", () => {
  it("finds every node backend in a generated tree and names its artifact", () => {
    const files = new Map([
      ["api/http/index.ts", ""],
      ["api/package.json", "{}"],
      ["Shop/orders/http/index.ts", ""],
      ["Shop/orders/package.json", "{}"],
      ["web/http/index.ts", ""],
      ["contracts/wire-spec.json", "{}"],
    ]);
    expect(inProcessOpenApiProjects(files)).toEqual(["Shop/orders/", "api/"]);
    expect(openApiArtifactPath("api/")).toBe("contracts/api.openapi.json");
    expect(openApiArtifactPath("Shop/orders/")).toBe("Shop/contracts/orders.openapi.json");
  });

  it("refuses a system with no node backend and writes nothing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loom-openapi-cli-"));
    try {
      const model = path.join(dir, "main.ddd");
      fs.writeFileSync(model, mockSystem("dotnet"));
      const out = path.join(dir, "out");
      const r = spawnSync("node", [cli, "generate", "system", model, "-o", out, "--openapi"], {
        encoding: "utf8",
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(
        "--openapi reads the document a `platform: node` deployable serves",
      );
      expect(fs.existsSync(out)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
