// The standalone React/shadcn image serves the SPA itself (`vite preview`), so
// it carries the baseline hardening the backends do: a non-root runtime user and
// the shared security headers.  String tier because nothing boots the web image
// and asserts on its user or response headers.

import { describe, expect, it } from "vitest";
import { BASELINE_SECURITY_HEADERS, HSTS_HEADER } from "../../../src/util/security-headers.js";
import { generateSystemFiles } from "../../_helpers/index.js";

const SRC = `
system Shop {
  subdomain S {
    context Sales has handlers {
      aggregate Order has crud { code: string }
    }
  }
  api SalesApi has routes(of: S)
  ui Web { api Sales: SalesApi  page Home { route: "/" body: Stack { Heading { "Hi" } } } }
  storage primary { type: postgres }
  resource st { for: Sales, kind: state, use: primary }
  deployable api { platform: node contexts: [Sales] dataSources: [st] serves: SalesApi port: 3000 }
  deployable web { platform: web targets: api ui: Web { Sales: api } design: shadcn port: 3100 }
}
`;

const file = (files: Map<string, string>, name: string): string => {
  const hit = files.get(`web/${name}`);
  expect(hit, name).toBeDefined();
  return hit!;
};

describe("shadcn standalone web image hardening", () => {
  it("runs vite preview as the non-root node user", async () => {
    const dockerfile = file(await generateSystemFiles(SRC), "Dockerfile");
    const runtime = dockerfile.slice(dockerfile.indexOf("AS runtime"));
    expect(runtime).toContain("USER 1000:1000");
    expect(runtime.indexOf("USER 1000:1000")).toBeLessThan(runtime.indexOf("CMD "));
  });

  it("serves the shared security headers, HSTS behind SECURE_TRANSPORT", async () => {
    const config = file(await generateSystemFiles(SRC), "vite.config.ts");
    expect(config).toContain(JSON.stringify(Object.fromEntries(BASELINE_SECURITY_HEADERS)));
    expect(config).toContain(JSON.stringify(HSTS_HEADER[1]));
    expect(config).toContain("env.SECURE_TRANSPORT");
    expect(config).toContain("headers: securityHeaders");
  });
});
