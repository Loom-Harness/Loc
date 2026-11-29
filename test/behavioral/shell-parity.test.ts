// Pure half of the shell-parity gate (run-shell-parity.mjs): the normaliser,
// the verdict and the waiver table.  The runtime legs boot every target; this
// pins the rules they judge by.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  heexShowcase,
  judgeShell,
  normalizeAriaSnapshot,
  SHELL_TARGETS,
  SHOWCASE,
  WAIVERS,
} from "./shell-parity.mjs";

const GOLDEN = readFileSync(new URL("shell-parity/shell.landmarks.txt", import.meta.url), "utf8");
const TODAY = "2026-11-29";

describe("normalizeAriaSnapshot", () => {
  it("keeps banner / navigation / main and the sign-out control, drops names and wrappers", () => {
    const yaml = [
      '- link "Skip to content":',
      "  - /url: #main-content",
      "- banner:",
      '  - generic "wrapper":',
      '    - button "Sign out"',
      '- navigation "Primary navigation":',
      '  - link "Customers"',
      "- main:",
      '  - heading "Welcome" [level=2]',
    ].join("\n");
    expect(normalizeAriaSnapshot(yaml)).toBe(GOLDEN);
  });

  it("keeps nesting and a control outside every landmark (what a real difference looks like)", () => {
    const yaml = ['- button "Log out"', '- navigation "a":', "  - navigation:", "- main:"].join(
      "\n",
    );
    expect(normalizeAriaSnapshot(yaml)).toBe("control sign-out\nnavigation\n  navigation\nmain\n");
  });

  it("reads a sign-in control", () => {
    expect(normalizeAriaSnapshot('- main:\n  - link "Sign in"')).toBe("main\n  control sign-in\n");
  });
});

describe("heexShowcase", () => {
  it("is the showcase with the ui on a dev-stub Phoenix deployable", () => {
    const src = readFileSync(new URL(`../behavioral/${SHOWCASE}`, import.meta.url), "utf8");
    const heex = heexShowcase(src);
    expect(heex).toContain("platform: elixir");
    expect(heex).toContain("ui: Shop { C: phoenixApp }");
    expect(heex).toContain("api C: SalesApi");
    for (const gone of ["__FRAMEWORK__", "__FRONTEND__", "oidc", "test e2e", "deployable api"]) {
      expect(heex).not.toContain(gone);
    }
  });
});

describe("judgeShell", () => {
  const diff = "main\n";
  const w = (over: object) => ({
    target: "feliz",
    issue: "#1",
    expires: "2026-12-31",
    reason: "r",
    ...over,
  });

  it("passes a match, fails a difference naming the target", () => {
    expect(judgeShell("react", GOLDEN, GOLDEN, TODAY, []).ok).toBe(true);
    const v = judgeShell("angular", diff, GOLDEN, TODAY, []);
    expect(v.ok).toBe(false);
    expect(!v.ok && v.problem).toMatch(/^angular: landmark tree differs/);
  });

  it("a landmark-diff waiver covers exactly the observed state, and only until it expires", () => {
    const ws = [w({ kind: "landmark-diff", observed: diff })] as never;
    expect(judgeShell("feliz", diff, GOLDEN, TODAY, ws).ok).toBe(true);
    expect(judgeShell("feliz", "banner\n", GOLDEN, TODAY, ws).ok).toBe(false);
    expect(judgeShell("feliz", diff, GOLDEN, "2027-01-01", ws).ok).toBe(false);
  });

  it("a stale waiver (target now matches) fails", () => {
    const ws = [w({ kind: "landmark-diff", observed: diff })] as never;
    const v = judgeShell("feliz", GOLDEN, GOLDEN, TODAY, ws);
    expect(!v.ok && v.problem).toMatch(/delete its landmark-diff waiver/);
  });

  it("cannot-produce is explicit: waived, stale once it produces, failing without a waiver", () => {
    const ws = [w({ kind: "cannot-produce" })] as never;
    expect(judgeShell("feliz", null, GOLDEN, TODAY, ws).ok).toBe(true);
    expect(judgeShell("feliz", GOLDEN, GOLDEN, TODAY, ws).ok).toBe(false);
    expect(judgeShell("feliz", null, GOLDEN, TODAY, []).ok).toBe(false);
  });
});

describe("the shipped waiver table", () => {
  it("names real targets, an owning issue and a future date, with one waiver per target", () => {
    const seen = new Set<string>();
    for (const x of WAIVERS) {
      expect(SHELL_TARGETS).toContain(x.target);
      expect(x.issue).toMatch(/^#\d+$/);
      expect(x.expires).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(x.expires >= new Date().toISOString().slice(0, 10), `${x.target} waiver expired`).toBe(
        true,
      );
      expect(x.reason.length).toBeGreaterThan(10);
      expect(seen.has(x.target)).toBe(false);
      seen.add(x.target);
    }
  });
});
