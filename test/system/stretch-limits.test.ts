// The coverage run's stretched limits (test/_helpers/stretch-limits.ts).
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { stretchLimits } from "../_helpers/stretch-limits.js";

it("stretches the limit after a test's body, and no other number", () => {
  // Written apart, so that a coverage run does not stretch this text itself.
  const end = "}" + ", ";
  const src = [
    'it("a", async () => {',
    "  expect(n).toBeGreaterThan(20_000);",
    "  call({ size: 1 }, 7);",
    `${end}240_000);`,
    `setTimeout(() => {${end}1_000);`,
    'it.each([1])("b %i", (n) => {',
    `    ${end.trim()}`,
    "    30000,",
    "  );",
  ].join("\n");
  const out = stretchLimits(src, 4);
  expect(out).toBe(src.replace("240_000", "960000").replace("30000", "120000"));
  expect(out.split("\n")).toHaveLength(src.split("\n").length);
});

it("only the coverage script asks for it", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const asking = Object.keys(scripts).filter((s) => scripts[s]!.includes("LOOM_STRETCH_LIMITS"));
  expect(asking).toEqual(["test:coverage"]);
  expect(readFileSync("vitest.config.ts", "utf8")).toContain("plugins: [stretchLimitsPlugin()]");
});
