// Census for the one list of built-in names (`src/util/builtin-type-names.ts`).
// A name Loom ships as a built-in type or declaration is reserved by the
// language through that list alone, so:
//   - every keyword of the grammar's `PrimitiveType` rule is a scalar primitive
//     or a listed built-in type keyword;
//   - every built-in parse declaration a parsing context sees is named from
//     the list;
//   - no other source file keeps its own set of reserved built-in names;
//   - every listed name, declared by an author, is refused with
//     `loom.parse-error#built-in-name`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type AstNode, AstUtils } from "langium";
import { describe, expect, it } from "vitest";
import { contextMembers } from "../../src/language/builtin-libraries.js";
import { type BoundedContext, isBoundedContext } from "../../src/language/generated/ast.js";
import {
  BUILTIN_TYPE_KEYWORDS,
  BUILTIN_TYPE_NAMES,
  RESERVED_BUILTIN_NAMES,
  SHARE_GRANTEE_KIND,
} from "../../src/util/builtin-type-names.js";
import {
  PARSE_ERROR,
  PARSE_FAILURE,
  PARSE_SERVICE,
  PARSE_TARGET,
} from "../../src/util/parse-methods.js";
import { parseString } from "../_helpers/parse.js";

/** The value-type primitives — keywords of `PrimitiveType` that are not
 *  built-in type names.  A new scalar is added here deliberately. */
const SCALARS = [
  "int",
  "long",
  "decimal",
  "money",
  "string",
  "bool",
  "date",
  "datetime",
  "guid",
  "json",
];

const ROOT = join(import.meta.dirname, "../..");

function primitiveTypeKeywords(): string[] {
  const grammar = readFileSync(join(ROOT, "src/language/ddd.langium"), "utf8");
  const rule = /^PrimitiveType:\s*\n([^;]*);/m.exec(grammar);
  if (!rule) throw new Error("PrimitiveType rule not found in ddd.langium");
  // The type names only, not the punctuation of `bytes(max: N)`.
  return [...rule[1].matchAll(/'([A-Za-z][^']*)'/g)].map((m) => m[1]);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return entry === "generated" ? [] : sourceFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("built-in type names census", () => {
  it("every PrimitiveType keyword is a scalar or a listed built-in type keyword", () => {
    const extra = primitiveTypeKeywords().filter(
      (k) => !SCALARS.includes(k) && !(BUILTIN_TYPE_KEYWORDS as readonly string[]).includes(k),
    );
    expect(extra, "add the built-in type name to src/util/builtin-type-names.ts").toEqual([]);
    expect(primitiveTypeKeywords()).toEqual(expect.arrayContaining([...BUILTIN_TYPE_KEYWORDS]));
  });

  it("every built-in type keyword is a built-in type name", () => {
    for (const k of BUILTIN_TYPE_KEYWORDS) expect(BUILTIN_TYPE_NAMES).toContain(k);
  });

  it("the parse service's declarations are named from the list", () => {
    for (const name of [PARSE_ERROR, PARSE_TARGET, PARSE_FAILURE, PARSE_SERVICE]) {
      expect(RESERVED_BUILTIN_NAMES.has(name), name).toBe(true);
    }
  });

  it("the built-in declarations a context sees use only listed names", async () => {
    const { model } = await parseString(`
      system S {
        user { id: string  tenantId: string }
        subdomain M {
          tenancy using Org
          context C {
            aggregate Org is optimisticallyConcurrent { name: string }
            aggregate Row is tenantOwned, optimisticallyConcurrent has sharing {
              text: string
              operation read() { let r = text.toInt() }
            }
          }
        }
      }`);
    const ctx = AstUtils.streamAllContents(model).find(isBoundedContext) as BoundedContext;
    const own = new Set<AstNode>(ctx.members);
    const builtins = contextMembers(ctx)
      .filter((m) => !own.has(m))
      .map((m) => (m as { name?: string }).name ?? "");
    // Both libraries: the parse service and the sharing enum.
    expect(builtins).toContain(PARSE_SERVICE);
    expect(builtins).toContain(SHARE_GRANTEE_KIND);
    for (const name of builtins) expect(RESERVED_BUILTIN_NAMES.has(name), name).toBe(true);
  });

  it("no other source file keeps a set of reserved built-in names", () => {
    const listFile = join(ROOT, "src/util/builtin-type-names.ts");
    const quoted = [...RESERVED_BUILTIN_NAMES].map((n) => new RegExp(`["'\`]${n}["'\`]`));
    const offenders = sourceFiles(join(ROOT, "src"))
      .filter((f) => f !== listFile)
      .flatMap((f) => {
        // A name a comment mentions is not a member of anything.
        const text = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
        // A collection literal naming two or more listed built-ins.
        return [...text.matchAll(/(?:new Set\(|=\s*)\[[^\]]*\]/g)]
          .filter((m) => quoted.filter((re) => re.test(m[0])).length >= 2)
          .map(() => f.slice(ROOT.length + 1));
      });
    expect(offenders).toEqual([]);
  });

  const declarationOf = (name: string): string =>
    name === PARSE_SERVICE
      ? `domainService ${name} { operation f(): int { return 1 } }`
      : `valueObject ${name} { v: int }`;

  for (const name of RESERVED_BUILTIN_NAMES) {
    it(`refuses an authored declaration named \`${name}\``, async () => {
      const { diagnostics } = await parseString(`context C { ${declarationOf(name)} }`);
      // A keyword is refused by the parser (whose diagnostics carry the code
      // only once reported); any other listed name by the validator.
      // `Money` / `Currency` are built-in types, refused with their own wording.
      const refused = diagnostics.filter(
        (d) =>
          String(d.message).startsWith(`'${name}' is a Loom keyword`) ||
          String(d.message).startsWith(`'${name}' is a built-in type`) ||
          String(d.message).startsWith(`'${name}' is a declaration Loom provides`),
      );
      expect(refused.length, diagnostics.map((d) => d.message).join("\n")).toBeGreaterThan(0);
    });
  }
});
