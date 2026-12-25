// `spellJavaNames` renames what an emitter reserved and nothing else.  The
// generated projects are read whole by `reserved-java-name-census.test.ts`; the
// cases here are the ones a renamer gets wrong without breaking the text.
import { describe, expect, it } from "vitest";
import { javaMemberNames, spellJavaNames } from "../../src/generator/_symbols/java-names.js";

const inClass = (body: string): string => `class A {\n${body}\n}\n`;

describe("spellJavaNames — locals", () => {
  it.each<[string, string, string]>([
    [
      "the word an emitter reserved",
      "void f() { var __rows = g(); use(__rows); }",
      "void f() { var rows = g(); use(rows); }",
    ],
    [
      "the counter an emitter numbered with",
      "void f() { var __lin_0 = g(); use(__lin_0); }",
      "void f() { var lineage = g(); use(lineage); }",
    ],
    [
      "a word the method already uses",
      "void f(Object event) { for (var __event : g(event)) use(__event); }",
      "void f(Object event) { for (var event2 : g(event)) use(event2); }",
    ],
    [
      "a word only another method uses",
      "void f() { var __rows = 1; }\nvoid g() { var rows = 2; }",
      "void f() { var rows = 1; }\nvoid g() { var rows = 2; }",
    ],
    [
      "a member of the same word",
      "void f() { var __rows = page.rows(); use(__rows, page.rows); }",
      "void f() { var rows = page.rows(); use(rows, page.rows); }",
    ],
    [
      "a keyword",
      "void f() { var __class = 1; use(__class); }",
      "void f() { var class2 = 1; use(class2); }",
    ],
    [
      "text that only looks like a name",
      'void f() { var __rows = "__rows"; }',
      'void f() { var rows = "__rows"; }',
    ],
    [
      "a comment that names it",
      "void f() { var __rows = 1; // `__rows` is one\n }",
      "void f() { var rows = 1; // `rows` is one\n }",
    ],
  ])("%s", (_name, src, want) => {
    expect(spellJavaNames(inClass(src)).text).toBe(inClass(want));
  });

  it("leaves a name the model declares under the prefix", () => {
    const src = inClass("void f(int __rows) { use(__rows); }");
    expect(spellJavaNames(src, { authored: new Set(["__rows"]) }).text).toBe(src);
  });
});

describe("spellJavaNames — members", () => {
  const entity = inClass(
    '@OneToOne(mappedBy = "_parent")\nNote note;\nvoid f(int parent) { this._assertInvariants(); }\nvoid _assertInvariants() {}',
  );

  it("a member reads the same in every unit, and in the JPA string that names it", () => {
    const members = javaMemberNames([entity, inClass("Order _parent;")], new Set());
    expect(spellJavaNames(entity, { members }).text).toBe(
      inClass(
        '@OneToOne(mappedBy = "parent")\nNote note;\nvoid f(int parent) { this.assertInvariants(); }\nvoid assertInvariants() {}',
      ),
    );
  });

  it("a member whose word the model declares is numbered", () => {
    expect(javaMemberNames([entity], new Set(["assertInvariants"]))).toEqual(
      new Map([["_assertInvariants", "assertInvariants2"]]),
    );
  });
});
