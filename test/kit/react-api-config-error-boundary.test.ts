// The React kit's api-config and root error boundary, and their parity with
// the shared templates the other web frameworks still render.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("react kit: api-config + error-boundary", () => {
  it("api config keeps the window → env → generated-default resolution order", () => {
    const src = read("kit/react/src/api/config.ts");
    const order = [
      src.indexOf("fromWindow ??"),
      src.indexOf("fromEnv ??"),
      src.indexOf("DEFAULT_API_BASE;"),
    ];
    expect(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2]).toBe(true);
  });

  it("the root boundary renders the same alert and testid the app gate keys on", () => {
    const src = read("kit/react/src/ErrorBoundary.tsx");
    expect(src).toContain('role="alert" data-testid="app-error"');
    expect(src).toContain("{rootErrorTitle()}");
    expect(src).toContain("componentDidCatch");
  });
});
