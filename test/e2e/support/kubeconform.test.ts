import { describe, expect, it, vi } from "vitest";
import { type Attempt, untilVerdict } from "./kubeconform.js";

const DOWNLOAD: Attempt = {
  status: 1,
  output: "app.yaml - Service web failed validation: failed downloading schema at https://…",
};
const INVALID: Attempt = { status: 1, output: "app.yaml - Service web is invalid: /spec/ports" };
const OK: Attempt = { status: 0, output: "Summary: 9 resources found" };

const answers = (...list: Attempt[]) => {
  const run = vi.fn(() => list.shift() ?? DOWNLOAD);
  return run;
};

describe("kubeconform retries a schema download and nothing else", () => {
  it("runs again after a failed download", () => {
    const run = answers(DOWNLOAD, DOWNLOAD, OK);
    expect(untilVerdict(run, 4, 0)).toBe(OK);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("reports an invalid manifest at once", () => {
    const run = answers(INVALID, OK);
    expect(untilVerdict(run, 4, 0)).toBe(INVALID);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("fails when the download never works", () => {
    const run = answers();
    expect(untilVerdict(run, 3, 0).status).toBe(1);
    expect(run).toHaveBeenCalledTimes(3);
  });
});
