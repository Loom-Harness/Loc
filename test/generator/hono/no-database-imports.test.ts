// A node deployable that owns no migrations ships no `platform/migrate.ts`, so
// nothing may import it: the app would not bundle.  An import check, which no
// booted tier reaches (every booted case has a database).

import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../../_helpers/index.js";

const source = `system Landing {
  subdomain Empty {
    context Empty { }
  }
  deployable api {
    platform: node
    contexts: [Empty]
    serves: none
    port: 3000
  }
}`;

describe("node deployable with no database", () => {
  it("imports no module the project does not ship", async () => {
    const files = await generateSystemFiles(source);
    const missing: string[] = [];
    for (const [file, text] of files) {
      if (!file.startsWith("api/") || !file.endsWith(".ts")) continue;
      for (const [, spec] of text.matchAll(/from "(\.\.?\/[^"]+)"/g)) {
        const target = path.posix.join(path.posix.dirname(file), spec!);
        if (![`${target}.ts`, `${target}/index.ts`, target].some((c) => files.has(c))) {
          missing.push(`${file} → ${spec}`);
        }
      }
    }
    expect([...files.keys()].some((f) => f === "api/host/app.ts")).toBe(true);
    expect(missing).toEqual([]);
  });
});
