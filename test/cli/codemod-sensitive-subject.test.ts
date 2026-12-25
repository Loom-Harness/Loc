// `scripts/codemod-sensitive-subject.mjs`: writes `of this` only where there is
// one reading, lists the rest, and changes nothing on a second run.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = join(__dirname, "../../scripts/codemod-sensitive-subject.mjs");
const dir = mkdtempSync(join(tmpdir(), "loom-subject-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const run = (source: string): { text: string; said: string } => {
  const file = join(dir, "m.ddd");
  writeFileSync(file, source);
  const said = execFileSync("node", [SCRIPT, "--write", file], { encoding: "utf8" });
  return { text: readFileSync(file, "utf8"), said };
};

describe("the subject codemod", () => {
  it("writes `of this` on a row that names no other, and only once", () => {
    const source = `aggregate Patient {
  name: string sensitive(pii) mask unless true
  // ssn: string sensitive(pii)
  operation move(ward: Ward id) { }
  contains notes: Note[]
  entity Note { body: string sensitive(phi, pii) }
}`;
    const { text, said } = run(source);
    expect(text).toBe(
      source
        .replace("sensitive(pii) mask", "sensitive(pii) of this mask")
        .replace("sensitive(phi, pii)", "sensitive(phi, pii) of this"),
    );
    expect(said).toContain("0 need a person");
    expect(run(text).text).toBe(text);
  });

  it.each([
    [
      "a reference beside it",
      "event Noted { visit: Visit id  text: string sensitive(phi) }",
      "names visit",
    ],
    [
      "a reference on the aggregate around a part",
      "aggregate Visit { patient: Patient id?  entity Line { text: string sensitive(phi) } }",
      "names patient",
    ],
    ["no declaration around it", "text: string sensitive(phi)", "no declaration around it"],
  ])("lists %s and leaves it", (_, source, why) => {
    const { text, said } = run(source);
    expect(text).toBe(source);
    expect(said).toContain(`m.ddd:1: ${why}`);
  });

  it("fails a check while a clause is missing, and writes nothing", () => {
    const file = join(dir, "check.ddd");
    const check = () => spawnSync("node", [SCRIPT, "--check", file]).status;
    const source = "aggregate Patient { name: string sensitive(pii) }";
    writeFileSync(file, source);
    expect(check()).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(source);
    writeFileSync(file, source.replace("(pii)", "(pii) of this"));
    expect(check()).toBe(0);
  });
});
