// A body binds what a send or a read answers by its own type (`typed-bodies.ts`).

import { describe, expect, it } from "vitest";
import { TsOutputMap } from "../../../src/generator/typescript/ts-output.js";

const write = (file: string, text: string) => () => new TsOutputMap("t").set(file, `${text}\n`);
const SENT =
  "const r = (await dispatchTake(work, { n: n })) as unknown as { type: string; left: number };";

describe("a module of bodies", () => {
  it.each([
    "sales/dispatch.ts",
    "sales/restock.workflow.ts",
    "sales/order.query.ts",
  ])("asserts no type: %s", (file) => {
    expect(write(file, SENT)).toThrow(/asserts the type of a value/);
    expect(write(file, "const r = (await dispatchTake(work, { n: n })) as any;")).toThrow(
      /asserts the type of a value/,
    );
  });

  it("may spell the words in a text", () => {
    expect(write("sales/dispatch.ts", 'const note = "sold as unknown as any";')).not.toThrow();
  });

  it("is the only kind the rule reads", () => {
    expect(write("host/workflows.ts", SENT)).not.toThrow();
  });
});
