// The React runtime kit's logger (`kit/react/src/logger.ts`), run as the real
// source the generated project ships, and its parity with the shared template
// the other web frameworks still render.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLogger } from "../../kit/react/src/logger";

const root = join(__dirname, "../..");

describe("react kit: logger", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prefixes every line with its namespace", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const log = getLogger("orders");
    log.warn("late");
    log.info("seen"); // the test runtime is a dev build: level `debug`
    expect(warn).toHaveBeenCalledWith("[orders]", "late");
    expect(info).toHaveBeenCalledWith("[orders]", "seen");
  });

  it("is byte-identical to the shared logger template vue, svelte and angular render", () => {
    expect(readFileSync(join(root, "kit/react/src/logger.ts"), "utf8")).toBe(
      readFileSync(join(root, "api/logger.hbs"), "utf8"),
    );
  });
});
