import { describe, expect, it } from "vitest";
import { type ReadFind, readCall, readMethodParams } from "../../../src/ir/plan/read-signature.js";
import type { ExprIR, TypeIR } from "../../../src/ir/types/loom-ir.js";

// What a repository read takes.  Its declaration and its callers both spell
// this one list.

const text: TypeIR = { kind: "primitive", name: "string" };
const item: TypeIR = { kind: "entity", name: "Item", declKind: "aggregate" };
const list: TypeIR = { kind: "array", element: item };
const paged: TypeIR = { kind: "genericInstance", ctor: "paged", arg: item };
const me = {
  kind: "ref",
  name: "currentUser",
  refKind: "current-user",
} as unknown as ExprIR;
const lit = { kind: "literal", lit: "bool", value: "true" } as unknown as ExprIR;

const find = (returnType: TypeIR, filter?: ExprIR): ReadFind => ({
  params: [{ name: "q", type: text }],
  returnType,
  filter,
});

const spelling = {
  declared: (p: { name: string }) => p.name,
  page: (c: string) => c,
  principal: () => "currentUser",
};
const spelled = (f: ReadFind): string[] => readMethodParams(f, spelling);

describe("a repository read's parameters", () => {
  it("are the declared ones, then the page controls, then the principal", () => {
    expect(spelled(find(list))).toEqual(["q"]);
    expect(spelled(find(list, me))).toEqual(["q", "currentUser"]);
    expect(spelled(find(paged, me))).toEqual([
      "q",
      "page",
      "pageSize",
      "sort",
      "dir",
      "currentUser",
    ]);
  });

  it("must each be spelled: leaving the principal out does not typecheck", () => {
    const spell = () =>
      // @ts-expect-error — `principal` is required
      readMethodParams(find(list), { declared: (p) => p.name, page: null });
    expect(spell()).toEqual(["q"]);
  });

  it("refuse a caller that says it never meets a paged read", () => {
    expect(() =>
      readMethodParams(find(paged), {
        declared: (p) => p.name,
        page: null,
        principal: () => "currentUser",
      }),
    ).toThrow("reached an unpaged caller");
  });
});

describe("a call to a read", () => {
  const call = (f: ReadFind, evaluated: readonly (ExprIR | undefined)[]) =>
    readCall(f, { ...spelling, evaluated });

  it("passes exactly what the method declares", () => {
    for (const f of [find(list), find(list, me), find(paged), find(paged, me)]) {
      expect(call(f, []).args).toEqual(spelled(f));
    }
  });

  it("binds the principal when the read takes it, or an argument or gate names it", () => {
    expect(call(find(list, lit), [lit, undefined]).bindsPrincipal).toBe(false);
    expect(call(find(list, lit), [me]).bindsPrincipal).toBe(true);
    expect(call(find(list, me), []).bindsPrincipal).toBe(true);
  });

  it("must say what the caller evaluates: leaving it out does not typecheck", () => {
    // @ts-expect-error — `evaluated` is required
    expect(() => readCall(find(list), spelling)).toThrow();
  });
});
