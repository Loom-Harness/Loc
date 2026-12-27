// Moves the models inside tests onto the helper that writes their `version`
// line (`test/_helpers/versioned.ts`): `validate`, `generate`, `parseHelper` and
// `validationHelper` are imported from it, and a number written into a model's
// text goes.  `test/system/model-roots-census.test.ts` says what still needs it.
//
//   node scripts/codemod-model-roots.mjs [file…]     every tracked test file by default
//
// It can run again after a merge.  It leaves the files the census names, and a
// source a test writes to disk itself, which wants `asRoot(…)` by hand.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = "test/_helpers/versioned.ts";
/** Tests about the line, or about the texts as each file wrote them. */
export const DIRECT = [
  HELPER,
  "test/language/validators/language-version.test.ts",
  "test/system/diagnostic-firing-census.test.ts",
  "test/system/sweep-version-line.test.ts",
];
const WRAPPED = [
  { module: /\/src\/api\/index\.js$/, names: ["validate", "generate"] },
  { module: /^langium\/test$/, names: ["parseHelper", "validationHelper"] },
];

/** `source` of the test `file`, its wrapped entry points taken from the helper. */
export function onHelper(file, source) {
  const helper = relative(dirname(file), HELPER).replace(/\.ts$/, ".js");
  const from = helper.startsWith(".") ? helper : `./${helper}`;
  const moved = [];
  let text = source.replace(/^import \{([^}]*)\} from "([^"]+)";\n/gm, (whole, clause, module) => {
    const wrapped = WRAPPED.find((w) => w.module.test(module));
    if (!wrapped) return whole;
    const parts = clause
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    const taken = parts.filter((p) => wrapped.names.includes(p.split(/\s+as\s+/)[0]));
    if (taken.length === 0) return whole;
    moved.push(...taken);
    const kept = parts.filter((p) => !taken.includes(p));
    return kept.length > 0 ? `import { ${kept.join(", ")} } from "${module}";\n` : "";
  });
  if (moved.length > 0) {
    const has = new RegExp(`^import \\{([^}]*)\\} from "${from.replaceAll(".", "\\.")}";$`, "m");
    if (has.test(text))
      text = text.replace(has, (_all, clause) => {
        const held = clause
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        return `import { ${[...new Set([...held, ...moved])].sort().join(", ")} } from "${from}";`;
      });
    else {
      const last = [...text.matchAll(/^import [\s\S]*? from "[^"]+";\n/gm)].at(-1);
      const at = last ? last.index + last[0].length : 0;
      text = `${text.slice(0, at)}import { ${moved.sort().join(", ")} } from "${from}";\n${text.slice(at)}`;
    }
  }
  return withoutNumber(text);
}

/** `text` with no model that names a language version. */
export function withoutNumber(text) {
  return text.replace(/(^|[`"'])version \d+\s*(?:;[ \t]*|\\n|\n)\n*/gm, "$1");
}

function main(args) {
  const files = args.length
    ? args.map((f) => relative(ROOT, resolve(f)))
    : execFileSync("git", ["ls-files", "-z", "test/*.ts", "test/*.mjs", "test/*.txt"], {
        cwd: ROOT,
        encoding: "utf8",
      })
        .split("\0")
        .filter((f) => f && !f.startsWith("test/language-corpus/"));
  let changed = 0;
  for (const file of files) {
    if (DIRECT.includes(file)) continue;
    const path = resolve(ROOT, file);
    const before = readFileSync(path, "utf8");
    const after = file.endsWith(".ts") ? onHelper(file, before) : withoutNumber(before);
    if (after === before) continue;
    writeFileSync(path, after);
    changed++;
  }
  console.log(`${changed} test file(s) moved onto ${HELPER}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
