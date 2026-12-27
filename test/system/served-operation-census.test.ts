// Who may call an aggregate operation is decided once
// (`src/language/served-operation.ts`).  A reader that tests `op.private` for
// itself serves an `internal` operation the day it forgets the second word, so
// each remaining read of the flag is listed with what it asks instead.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const FLOOR = 1100;
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");

/** The reads of `.private` that do not ask whether the api serves something. */
const ALLOWED: Readonly<Record<string, string>> = {
  "ir/lower/lower-expr.ts": "stamps a call's target as the aggregate's own",
  "ir/lower/lower-stmt.ts": "stamps a call's target as the aggregate's own",
  "language/lsp/ddd-hover.ts": "prints the word",
  "language/print/print-structural.ts": "prints the word",
  "language/served-operation.ts": "the decision",
  "language/validators/field-access-line.ts": "the rule on the line the word stands in",
  "language/validators/rate-limit.ts": "names the word in the message",
  "language/validators/statements.ts": "the rules on the word itself",
  "macros/api/factories.ts": "builds the node",
};

function* sources(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "generated" && at !== path.join(SRC, "generator")) yield* sources(at);
    } else if (e.name.endsWith(".ts")) yield at;
  }
}

describe("served-operation census", () => {
  it("reads `.private` only where the word itself is asked for", () => {
    const files = [...sources(SRC)];
    expectReach("source files outside the emitters", files.length, FLOOR);
    const readers = files
      .filter((f) => /\.private\b/.test(fs.readFileSync(f, "utf8").replace(/\/\/.*$/gm, "")))
      .map((f) => path.relative(SRC, f).replaceAll(path.sep, "/"))
      .sort();
    expect(readers, "ask `isServedOperation`, or list the reader with its reason").toEqual(
      Object.keys(ALLOWED).sort(),
    );
  });
});
