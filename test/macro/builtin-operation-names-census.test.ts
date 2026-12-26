// `BUILTIN_MULTI_WORD_OPERATIONS` is exactly the multi-word operations the
// built-in macros write: a new one that is not listed would take the short
// name, and be renamed when a second aggregate gets the macro.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILTIN_MULTI_WORD_OPERATIONS } from "../../src/macros/stdlib/builtin-operation-names.js";

const STDLIB = new URL("../../src/macros/stdlib/", import.meta.url);

describe("built-in operation names", () => {
  it("lists every multi-word operation a built-in macro writes, and no other", () => {
    const written: string[] = [];
    const computed: string[] = [];
    for (const file of readdirSync(STDLIB, { recursive: true }) as string[]) {
      if (!file.endsWith(".ts")) continue;
      const source = readFileSync(new URL(file, STDLIB), "utf8");
      // The factory call, not a method or a word that ends in it.
      for (const call of source.matchAll(/(?<![\w.])operation\(\s*([^,]*),/g)) {
        const name = /^"(\w+)"$/.exec(call[1]!.trim())?.[1];
        if (name) written.push(name);
        else computed.push(`${file}: operation(${call[1]!.trim()}, …)`);
      }
    }
    // A computed name could be any name: write it as a literal.
    expect(computed).toEqual([]);
    expect(written.length).toBeGreaterThan(5);
    const multiWord = written.filter((n) => /[a-z0-9][A-Z]|_[A-Za-z0-9]/.test(n));
    expect([...new Set(multiWord)].sort()).toEqual([...BUILTIN_MULTI_WORD_OPERATIONS].sort());
  });
});
