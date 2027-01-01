// The fast half of the compile sweeps: the register's rules and the cells
// themselves, with nothing installed or compiled.

import { describe, expect, it } from "vitest";
import {
  type Cell,
  contextCells,
  filledCells,
  lambdaCells,
  nodeTypeCells,
  portCells,
  principalCells,
  reactTypeCells,
  returnCells,
  storageCells,
} from "./axes.js";
import { corpusIds } from "./corpus.js";
import { generate } from "./harness.js";
import { KNOWN_FAILURES } from "./known-failures.js";
import {
  isTypeSlot,
  LANDINGS,
  LOWERED,
  landingModel,
  loweredModel,
  loweredNames,
  NAME_SLOTS,
  nameModel,
} from "./names.js";
import { disagreements, expand, groupsOf, type KnownFailure } from "./register.js";

const CELLS: readonly Cell[] = [
  ...nodeTypeCells(),
  ...reactTypeCells(),
  ...storageCells(),
  ...returnCells(),
  ...principalCells(),
  ...contextCells(),
  ...portCells(),
  ...lambdaCells(),
  ...filledCells(),
];

const GROUP: KnownFailure = {
  issue: "#1",
  what: "a list",
  error: /TS1000/,
  cells: ["type/{a,b}.*.list"],
};
const failing = (id: string, error: string) => ({ id, verdict: "tsc" as const, errors: [error] });

describe("the known-failure register", () => {
  it("accepts a listed cell that fails the way its group says", () => {
    expect(disagreements([failing("type/a.int.list", "x.ts:1 TS1000 no")], [GROUP])).toEqual([]);
  });

  it("reports a failure nothing lists, and one listed for another error", () => {
    const [unlisted] = disagreements([failing("type/c.int.list", "x.ts:1 TS1000 no")], [GROUP]);
    expect(unlisted).toContain("type/c.int.list: validates clean, then tsc: x.ts:1 TS1000 no");
    const [other] = disagreements([failing("type/a.int.list", "x.ts:1 TS2000 no")], [GROUP]);
    expect(other).toContain("(listed for #1, for another error)");
  });

  it("reports an error beside the listed one", () => {
    const cell = {
      id: "type/a.int.list",
      verdict: "tsc" as const,
      errors: ["x.ts:1 TS1000 no", "y.ts:2 TS2000 other"],
    };
    expect(disagreements([cell], [GROUP])).toEqual([
      "type/a.int.list: validates clean, then tsc: y.ts:2 TS2000 other (listed for #1, for another error)",
    ]);
  });

  it("reports a listed cell that compiles, or is refused, so the list shrinks", () => {
    for (const verdict of ["ok", "refused"] as const) {
      const [stale] = disagreements([{ id: "type/b.int.list", verdict, errors: [] }], [GROUP]);
      expect(stale).toContain("take it off the #1 group");
    }
  });

  it("reports the group a two-defect cell has left", () => {
    const second: KnownFailure = { ...GROUP, issue: "#2", error: /TS2000/ };
    expect(
      disagreements([failing("type/a.int.list", "x.ts:1 TS2000 no")], [GROUP, second]),
    ).toEqual(["type/a.int.list: no longer fails the way #1 says — take it off that group"]);
  });

  it("names an issue per group and only cells that exist", () => {
    const ids = [...CELLS.map((c) => c.id), ...corpusIds()];
    for (const k of KNOWN_FAILURES) {
      expect(k.issue, k.what).toMatch(/^#\d+$/);
      for (const pattern of k.cells.flatMap(expand)) {
        const name = /^(name|landing|lowered)\/(\w+)\.\w+$/.exec(pattern);
        const known = name
          ? name[2]! in { name: NAME_SLOTS, landing: LANDINGS, lowered: LOWERED }[name[1]!]!
          : ids.some((id) => groupsOf([{ ...k, cells: [pattern] }], id).length > 0);
        expect(known, `${k.issue}: ${pattern}`).toBe(true);
      }
    }
  });
});

describe("the sweep's cells", () => {
  it("have unique ids", () => {
    expect(new Set(CELLS.map((c) => c.id)).size).toBe(CELLS.length);
  });

  // One cell per position, so a language change that breaks a template fails
  // here and not in the nightly leg.
  const firstOfEach = [
    ...new Map(
      [...CELLS].reverse().map((c) => [c.id.replace(/\.\w+\.\w+$/, ""), c] as const),
    ).values(),
  ];
  // 12 to 30 s on a runner, by what runs beside it.
  it("parse, and a string in each position generates", { timeout: 120_000 }, async () => {
    for (const cell of firstOfEach) {
      if (groupsOf(KNOWN_FAILURES, cell.id).length > 0) continue;
      const g = await generate(cell);
      const crash = "files" in g || g.verdict === "refused" ? [] : g.errors;
      expect(crash, cell.id).toEqual([]);
    }
  });

  // The cells of each share one model, so one refusal of it would silence them all.
  it("read every store and call every port without a refusal", async () => {
    const reads = returnCells().filter((c) => c.id.startsWith("return/read."));
    for (const cell of [...reads, ...portCells()]) {
      const g = await generate(cell);
      expect("files" in g ? [] : g.errors, cell.id).toEqual([]);
    }
  });

  it("bind an ordinary name in every slot", async () => {
    for (const slot of Object.keys(NAME_SLOTS)) {
      expect(
        "files" in
          (await generate({
            source: nameModel(slot, isTypeSlot(slot) ? ["Zz1", "Zz2"] : ["zz1", "zz2"]),
          })),
        slot,
      ).toBe(true);
    }
  });

  it("declare an ordinary name in every lower-cased slot", async () => {
    for (const slot of Object.keys(LOWERED)) {
      const g = await generate({ source: loweredModel(slot, ["Zz1", "Zz2"]) });
      expect("files" in g ? [] : g.errors, slot).toEqual([]);
    }
  });

  it("try a lower-cased slot under the names it can meet", () => {
    const names = (text: string): string[] => loweredNames(new Map([["c/x.ts", text]]));
    const alone = names("export const zz9 = 1;\nconst rows = 2;\n");
    expect(alone).toEqual(expect.arrayContaining(["Await", "New", "Rows"]));
    expect(names("const rows = schema.zz9;\n")).toEqual([]);
    // A parameter is a name too, on one line or several, whatever its type.
    expect(
      names(
        "export function f(\n  db: Db<typeof schema>,\n  cb: (e: Ev) => void,\n): void {\n  const zz9 = 1;\n}\n",
      ),
    ).toEqual(expect.arrayContaining(["Cb", "Db"]));
    expect(names("const zz9Routes = 1;\nconst authRoutes = 2;\nconst rows = 3;\n")).toEqual([
      "Auth",
    ]);
  });

  it("put an ordinary type in every landing", async () => {
    for (const landing of Object.keys(LANDINGS)) {
      const g = await generate({ source: landingModel(landing, "Zz1") });
      expect("files" in g ? [] : g.errors, landing).toEqual([]);
    }
  });
});
