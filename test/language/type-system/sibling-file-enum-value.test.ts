// A bare value of an enum another file of the project declares has the enum's
// type, so a comparison or an assignment it does not fit is refused as it is
// in one file.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { URI } from "langium";
import { NodeFileSystem } from "langium/node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDddServices } from "../../../src/language/ddd-module.js";
import { loadProject } from "../../../src/language/project-loader.js";
import { asRoot } from "../../_helpers/versioned.js";

describe("a bare enum value declared in a sibling file", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-sibling-enum-"));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function codes(member: string, sibling = "enum Priority { Low, High }"): Promise<string[]> {
    fs.writeFileSync(path.join(tmp, "shared.ddd"), sibling);
    fs.writeFileSync(
      path.join(tmp, "main.ddd"),
      asRoot(`import "./shared.ddd"
system S { subdomain D { context C { enum Mood { Calm, High2 }
  aggregate A has crud { p: Priority  n: int  ${member} } } } }`),
    );
    const { shared } = createDddServices(NodeFileSystem);
    const { all } = await loadProject(URI.file(path.join(tmp, "main.ddd")), shared);
    return all
      .flatMap((d) => d.diagnostics ?? [])
      .filter((d) => d.severity === 1)
      .map((d) => String(d.code));
  }

  it("fits its enum", async () => {
    expect(await codes("derived urgent: bool = p == High")).toEqual([]);
  });

  it.each([
    ["a comparison", "derived b: bool = n == High", "loom.compare-type-mismatch"],
    ["another enum's value", "derived b: bool = p == Calm", "loom.compare-type-mismatch"],
  ])("refuses %s it does not fit", async (_what, member, code) => {
    expect(await codes(member)).toEqual([code]);
  });

  it("yields to the context's own enum declaring the value", async () => {
    expect(
      await codes("m: Mood  derived calm: bool = m == Calm", "enum Priority { Low, Calm }"),
    ).toEqual([]);
  });
});
