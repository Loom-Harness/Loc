import { describe, expect, it, vi } from "vitest";
import { blankTsLiterals, dropTsTexts } from "../../src/util/ts-scan.js";

describe("blankTsLiterals", () => {
  it("an apostrophe in a comment does not swallow the code after it", () => {
    const src = "/** before the relay's purge */\nconst id = randomUUID();\nconst s = 'x';";
    const out = blankTsLiterals(src);
    expect(out).toContain("randomUUID()");
    expect(out).not.toContain("relay");
    expect(out).toContain("''");
  });

  it("an unbalanced quote ends at its line", () => {
    expect(blankTsLiterals("a don't\nrandomUUID()")).toContain("randomUUID()");
  });

  it("a quote inside a regex or template does not pair across lines", () => {
    const src = "const r = /['\"]/g;\nconst t = `it's ${x}`;\nuse(Decimal);";
    const out = blankTsLiterals(src);
    expect(out).toContain("use(Decimal)");
    expect(out).not.toContain("it's");
  });

  it("blanks string contents but keeps the delimiters and line count", () => {
    const out = blankTsLiterals('f("Name", `a\nb`)\n// c\ng()');
    expect(out).toContain('f("", ');
    expect(out).not.toContain("Name");
    expect(out.split("\n").length).toBe(4);
  });

  it("a regex is the body of an arrow, and no `>` alone opens one", () => {
    expect(blankTsLiterals('(t) => /"(/.test(t) && a')).toBe("(t) => //.test(t) && a");
    expect(blankTsLiterals("<b>/</b>")).toBe("<b>/</b>");
  });
});

describe("the cost of a scan", () => {
  it("reads what it has written only where a `/` may open a regex", () => {
    const tested = vi.spyOn(RegExp.prototype, "test");
    blankTsLiterals("a > b;\n".repeat(50));
    const arrows = tested.mock.contexts.filter((re) => (re as RegExp).source.startsWith("=>"));
    tested.mockRestore();
    expect(arrows).toHaveLength(0);
  });
});

describe("dropTsTexts", () => {
  it.each([
    ['a("b c", `t ${x + `in ${y} z`} u ${"q"} v`) // e', ["a", "x", "y"]],
    ["f(/[\"']/, g, 'h')", ["f", "g"]],
    ["`\\${no} ${f({ a: b })} it's` + c", ["f", "a", "b", "c"]],
  ])("leaves the code of %s", (source, names) => {
    expect(dropTsTexts(source).match(/\w+/g)).toEqual(names);
  });
});
