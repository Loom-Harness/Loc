// `spellLocals` renames what an emitter reserved and nothing else.  The
// generated apps are read whole by `reserved-local-census.test.ts`; the cases
// here are the ones a renamer gets wrong without breaking the text.
import { describe, expect, it } from "vitest";
import { spellBlockLocals } from "../../src/generator/_symbols/block-locals.js";
import { spellFileLocals } from "../../src/generator/_symbols/component-locals.js";
import { tsBinding } from "../../src/generator/_symbols/plan.js";
import {
  authorLocal,
  respell,
  spelledOffset,
  spellLocals,
} from "../../src/generator/_symbols/ts-locals.js";

describe("spellLocals", () => {
  it("keeps an object key spelled like a local, and renames its value", () => {
    expect(spellLocals("const __row = load();\nsend({ __row: __row.id });\n")).toBe(
      "const row = load();\nsend({ __row: row.id });\n",
    );
  });

  it("gives a read to the innermost binding of its name", () => {
    expect(spellLocals("const __e = 1;\nrun((__e) => { use(__e); });\nuse(__e);\n")).toBe(
      "const item = 1;\nrun((item2) => { use(item2); });\nuse(item);\n",
    );
  });

  it.each<[string, string, string]>([
    [
      "a stem that is a word already",
      "const __rows = 1; use(__rows);",
      "const rows = 1; use(rows);",
    ],
    [
      "a stem with a word of its own",
      "const __deferred = d(); await __deferred.flush();",
      "const deferredEvents = d(); await deferredEvents.flush();",
    ],
    [
      "the counter an emitter numbered with",
      "const __lin_0 = f(); g(__lin_0);",
      "const lineage = f(); g(lineage);",
    ],
    [
      "a name taken from the model, kept as declared",
      "for (const __scope__0 of a.scopes) { const __scopeRow__0 = row(__scope__0); }",
      "for (const scope of a.scopes) { const scopeRow = row(scope); }",
    ],
    [
      "a word the scope already uses",
      "function f(result: string) { const __response = g(); return [result, __response]; }",
      "function f(result: string) { const result2 = g(); return [result, result2]; }",
    ],
    [
      "a word used only in another scope",
      "function f() { const result = 1; }\nfunction g() { const __response = 2; return __response; }",
      "function f() { const result = 1; }\nfunction g() { const result = 2; return result; }",
    ],
    [
      "a use inside a nested scope that has the word",
      "const __rows = r(); xs.map((rows) => rows.concat(__rows));",
      "const rows2 = r(); xs.map((rows) => rows.concat(rows2));",
    ],
    ["a parameter", "xs.map((__e) => __e.id)", "xs.map((item) => item.id)"],
    [
      "a word only the parameter list uses",
      "async function f(total: number, page?: { size: number }): Promise<{ n: number }> { const __total = g(); return { n: __total }; }",
      "async function f(total: number, page?: { size: number }): Promise<{ n: number }> { const total2 = g(); return { n: total2 }; }",
    ],
    ["a reserved word", "const __class = 1; f(__class);", "const class2 = 1; f(class2);"],
    [
      "a shorthand property",
      "const __rows = 1; f({ __rows });",
      "const rows = 1; f({ __rows: rows });",
    ],
    [
      "a template hole, not its text",
      "const __path = p; f(`__path ${__path}`);",
      "const path = p; f(`__path ${path}`);",
    ],
    [
      "a JSX child after an apostrophe in text",
      "const __name = n; const v = <p>don't {__name} <br /> {__name}</p>;",
      "const name = n; const v = <p>don't {name} <br /> {name}</p>;",
    ],
    [
      "a JSX attribute value beside an element of the same word",
      "xs.map((__o) => <option key={__o} value={__o}>{__o}</option>)",
      "xs.map((option) => <option key={option} value={option}>{option}</option>)",
    ],
    [
      "a comment that names the local",
      "// `__rows` is sorted\nconst __rows = 1;",
      "// `rows` is sorted\nconst rows = 1;",
    ],
  ])("spells %s", (_what, source, spelled) => {
    expect(spellLocals(source)).toBe(spelled);
  });

  it.each<[string, string]>([
    ["a member", "const x = event.__eventId;"],
    ["an object key", "const x = { __kind: 1 };"],
    ["a string", 'const x = "__rows";'],
    ["an ambient", "const x = resolve(__dirname);"],
    ["a global the build tool replaces", "const x = window.__APP_BASENAME__;"],
    ["an exported name", "export const __rows = 1;"],
  ])("leaves %s", (_what, source) => {
    expect(spellLocals(source)).toBe(source);
  });
});

describe("spelledOffset", () => {
  it("follows a character across the renames before it", () => {
    const spelling = respell("const __e = __deferred + tail;");
    expect(spelling.text).toBe("const item = __deferred + tail;");
    const at = spelling.reserved.indexOf("tail");
    expect(spelling.text.slice(spelledOffset(spelling, at))).toBe("tail;");
    expect(spelledOffset(spelling, 0)).toBe(0);
  });
});

describe("spellFileLocals", () => {
  it.each<[string, string, string, string]>([
    [
      "a script local the template reads",
      "a.vue",
      "<script setup>\nconst __orders__1 = q();\n</script>\n<template>{{ __orders__1.data }}</template>",
      "<script setup>\nconst orders = q();\n</script>\n<template>{{ orders.data }}</template>",
    ],
    [
      "a local whose word the script uses",
      "a.svelte",
      "<script>\nconst orders = 1;\nconst __orders__1 = q();\n</script>\n{__orders__1.data}",
      "<script>\nconst orders = 1;\nconst orders2 = q();\n</script>\n{orders2.data}",
    ],
  ])("spells %s", (_what, file, source, spelled) => {
    expect(spellFileLocals(file, source)).toBe(spelled);
  });
});

describe("spellBlockLocals", () => {
  it.each<[string, "fsharp" | "dart", string, string]>([
    [
      "an F# binding",
      "fsharp",
      "let f x =\n  let __total__0 = x + 1\n  __total__0",
      "let f x =\n  let total = x + 1\n  total",
    ],
    [
      "an F# binding whose word is a parameter",
      "fsharp",
      "let f total =\n  let __total__0 = total + 1\n  __total__0",
      "let f total =\n  let total2 = total + 1\n  total2",
    ],
    [
      "a Dart local read in an interpolation",
      "dart",
      "void f() {\n  final __total__0 = 1;\n  print('${__total__0}');\n}",
      "void f() {\n  final total = 1;\n  print('${total}');\n}",
    ],
    [
      "a Dart local that is spread",
      "dart",
      "List f() {\n  final __rows__0 = g();\n  return [...__rows__0.items];\n}",
      "List f() {\n  final rows = g();\n  return [...rows.items];\n}",
    ],
  ])("spells %s", (_what, target, source, spelled) => {
    expect(spellBlockLocals(source, target)).toBe(spelled);
  });
});

// Spelling is the whole of it: that a generated project with such a binding
// compiles is the names sweep's claim, and that it runs is
// `node-data-safety.ddd`'s.
describe("an author's binding under a name the emitter writes", () => {
  const events = authorLocal("events");
  const result = authorLocal("result");

  it("marks only the names an emitter writes", () => {
    expect(tsBinding("events")).toBe(events);
    expect(tsBinding("orders")).toBe("orders");
    expect(tsBinding("new")).toBe("new_");
  });

  it.each<[string, string, string]>([
    [
      "kept as written where the emitter's name is not read",
      `function f() { const ${events} = load(); return ${events}; }`,
      "function f() { const events = load(); return events; }",
    ],
    [
      "numbered where the emitter's name is read in its scope",
      `function f(events: D) { const ${events} = load(events); return ${events}; }`,
      "function f(events: D) { const events2 = load(events); return events2; }",
    ],
    [
      "read under the model's key in a shorthand",
      `function f(events: D) { const { id, ${events} } = body; use(events, { ${events} }); }`,
      "function f(events: D) { const { id, events: events2 } = body; use(events, { events: events2 }); }",
    ],
    [
      "a plain shorthand where it keeps its name",
      `function f() { const { ${events} } = body; return { ${events} }; }`,
      "function f() { const { events } = body; return { events }; }",
    ],
    [
      "the name itself where nothing here declares it, as a key, or in a string",
      `send({ ${events}: a.${events}, why: "${events}" }, ${events});`,
      'send({ events: a.events, why: "events" }, events);',
    ],
    [
      "ahead of an emitter's temporary of the same word",
      `const __response = run(() => { const ${result} = g(); return ${result}; }); use(__response);`,
      "const result2 = run(() => { const result = g(); return result; }); use(result2);",
    ],
    [
      "two bindings kept apart by the emitter's own suffix",
      `const ${events} = 1; const ${events}Repo = 2;`,
      "const events = 1; const eventsRepo = 2;",
    ],
  ])("%s", (_name, src, spelled) => {
    expect(spellLocals(src)).toBe(spelled);
  });
});
