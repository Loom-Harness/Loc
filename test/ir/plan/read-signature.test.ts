import { describe, expect, it } from "vitest";
import {
  readCallNeedsPrincipal,
  readSignature,
  spellReadParams,
} from "../../../src/ir/plan/read-signature.js";
import type { ExprIR, FindIR, TypeIR } from "../../../src/ir/types/loom-ir.js";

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

const find = (
  returnType: TypeIR,
  filter?: ExprIR,
): Pick<FindIR, "params" | "returnType" | "filter"> =>
  ({ params: [{ name: "q", type: text }], returnType, filter }) as never;

const spelled = (f: ReturnType<typeof find>): string[] =>
  spellReadParams(readSignature(f), {
    declared: (p) => p.name,
    page: (c) => c,
    principal: () => "currentUser",
  });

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
      spellReadParams(readSignature(find(list)), { declared: (p) => p.name, page: null });
    expect(spell()).toEqual(["q"]);
  });

  it("refuse a caller that says it never meets a paged read", () => {
    expect(() =>
      spellReadParams(readSignature(find(paged)), {
        declared: (p) => p.name,
        page: null,
        principal: () => "currentUser",
      }),
    ).toThrow("reached an unpaged caller");
  });
});

describe("a caller binds the principal", () => {
  it("when the read takes it, or an argument or gate names it", () => {
    const plain = readSignature(find(list, lit));
    expect(readCallNeedsPrincipal(plain, [lit, undefined])).toBe(false);
    expect(readCallNeedsPrincipal(plain, [me])).toBe(true);
    expect(readCallNeedsPrincipal(readSignature(find(list, me)), [])).toBe(true);
  });
});
