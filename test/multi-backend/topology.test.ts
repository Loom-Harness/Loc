// The multi-backend harness's pure half, and the sidecar rows it settles —
// pinned without booting anything (the booted leg is
// `multi-backend-e2e.test.ts`, opt-in).

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { OUTCOMES } from "../behavioral/case-loop.mjs";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import { compareWire, composeFacts, normaliseBody } from "./harness.mjs";
import {
  CHECKS,
  MEMBER_KEYS,
  MEMBERS,
  platformDeployable,
  projectOf,
  selectMembers,
  variantFor,
} from "./topology.mjs";

const CORPUS_DIR = join(process.cwd(), "test", "fixtures", "corpus");
const CLI = join(process.cwd(), "bin", "cli.js");
const fixtures = CORPUS.filter((f) => f.multiBackend);

describe("variantFor — the same model, one backend per variant", () => {
  const src = readFileSync(join(CORPUS_DIR, "multi-backend-store.ddd"), "utf8");
  const dir = mkdtempSync(join(tmpdir(), "loom-mb-topology-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  for (const m of MEMBERS) {
    it(`${m.key}: re-targets the one deployable and changes nothing else, and parses clean`, () => {
      const v = variantFor(src, m.key);
      expect(v.deployable).toBe("d");
      expect(v.source).not.toContain("__PLATFORM__");
      expect(v.source).toBe(
        src.replace(
          "platform: __PLATFORM__",
          `platform: ${m.clause === "elixir" ? "elixir design: coreComponents" : m.clause}`,
        ),
      );
      const file = join(dir, `${m.key}.ddd`);
      writeFileSync(file, v.source);
      const r = spawnSync("node", [CLI, "parse", file], { encoding: "utf8" });
      expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
      expect(`${r.stdout}${r.stderr}`).toMatch(/(^|\s)0 error\(s\)/);
    });
  }

  it("refuses an unknown member, and a fixture without exactly one __PLATFORM__ deployable", () => {
    expect(() => variantFor(src, "cobol")).toThrow(/unknown member/);
    expect(() => platformDeployable("system S { }")).toThrow(/exactly one/);
    const two = `${src}\n  deployable e { platform: __PLATFORM__ }`;
    expect(() => platformDeployable(two)).toThrow(/exactly one/);
  });

  it("boots each member under its own compose project", () => {
    expect(new Set(MEMBER_KEYS.map(projectOf)).size).toBe(MEMBER_KEYS.length);
  });
});

describe("member selection", () => {
  it("defaults to every member, and keeps golden order whatever order the list is spelled in", () => {
    expect(selectMembers(undefined)).toEqual(MEMBER_KEYS);
    expect(selectMembers("elixir, node")).toEqual(["node", "elixir"]);
  });

  it("refuses an unknown or empty list", () => {
    expect(() => selectMembers("node,cobol")).toThrow(/unknown cobol/);
    expect(() => selectMembers(" , ")).toThrow(/no members/);
  });
});

describe("the wire comparison", () => {
  it("normalises ids and uuid-shaped strings, keeps everything else", () => {
    expect(
      normaliseBody({
        id: "x-1",
        ref: "0b9f3c3e-6a7e-4c8f-9b8e-2f1d3c4b5a69",
        lines: [{ id: 7, qty: 2 }],
        n: null,
      }),
    ).toEqual({ id: "<id>", ref: "<id>", lines: [{ id: 7, qty: 2 }], n: null });
  });

  it("names each differing, missing or extra step by member", () => {
    const golden = [
      { step: "a", status: 200, body: { x: 1 } },
      { step: "b", status: 201, body: {} },
    ];
    expect(compareWire("java", golden, golden)).toEqual([]);
    const got = compareWire("java", golden, [
      { step: "a", status: 200, body: { x: 2 } },
      { step: "c", status: 200, body: {} },
    ]);
    expect(got.map((f) => f.name)).toEqual(["java: a", "java: b", "java: c"]);
    expect(got[0].error).toContain("$.body.x: 1 ≠ 2");
  });

  it("reads the published port and the database off the emitted compose service", () => {
    const compose = [
      "services:",
      "  db:",
      "    image: postgres",
      "  d:",
      "    environment:",
      '      DATABASE_URL: "postgres://postgres:postgres@db:5432/primary"',
      "    ports:",
      '      - "4000:3000"',
      "  hot:",
      '    ports: ["1:2"]',
      "",
    ].join("\n");
    expect(composeFacts(compose, "d")).toEqual({ port: 4000, database: "primary" });
    expect(() => composeFacts(compose, "e")).toThrow(/no compose service/);
  });
});

describe("multiBackend sidecar rows", () => {
  it("at least one fixture is booted by the harness", () => {
    expect(fixtures.map((f) => f.id)).toContain("multi-backend-store");
  });

  const rows = fixtures.flatMap((f) =>
    Object.entries((f.multiBackend?.xfail ?? {}) as Record<string, Record<string, unknown>>).map(
      ([name, e]) => ({ where: `${f.id}/${name}`, name, e }),
    ),
  );

  it("names a member or a check", () => {
    const names = new Set<string>([...MEMBER_KEYS, ...CHECKS]);
    expect(rows.filter((r) => !names.has(r.name)).map((r) => r.where)).toEqual([]);
  });

  it("links every row to an issue and gives it a reason", () => {
    expect(
      rows
        .filter(
          (r) => !/^#\d+(, #\d+)*$/.test(String(r.e.issue)) || !String(r.e.reason ?? "").trim(),
        )
        .map((r) => r.where),
    ).toEqual([]);
  });

  it("pins every row in the form its outcome kind needs, with compiling patterns", () => {
    const bad = rows.filter(({ e }) => {
      if (!(OUTCOMES as readonly string[]).includes(e.expect as string)) return true;
      if (e.expect === "error") return typeof e.match !== "string";
      if (e.expect === "fail") return !e.tests || Object.keys(e.tests as object).length === 0;
      return true;
    });
    expect(bad.map((r) => r.where)).toEqual([]);
    for (const { e } of rows)
      for (const re of [e.match, ...Object.values((e.tests ?? {}) as Record<string, string>)])
        if (typeof re === "string") expect(() => new RegExp(re)).not.toThrow();
  });

  it("a member row is a generate/build/boot error; a check row is a set of failing cells", () => {
    expect(
      rows
        .filter((r) =>
          MEMBER_KEYS.includes(r.name) ? r.e.expect !== "error" : r.e.expect !== "fail",
        )
        .map((r) => r.where),
    ).toEqual([]);
  });
});
