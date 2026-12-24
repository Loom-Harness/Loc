// Respell the names of generated node and React code that tests quote.
//
//   npx tsc -b && node scripts/respell-generated-names.mjs <test file...>
//
// For a branch whose tests quote an older spelling (`__deferred`, `const o`,
// `runFindAllByBig`, `drainProv`).  After a merge conflict, resolve the markers
// keeping your side, then run this on the files.
//
// It works from evidence, because one test file quotes several targets and a
// frozen target keeps its names: it runs the files, looks at the assertions
// that FAIL, and renames only where the respelled text occurs in the output the
// assertion received.  RENAMED says which old names may change; every other
// word has to match as it stands, so a real failure stays a failure.  What it
// cannot settle it lists.  A second run changes nothing.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The old names, by shape. */
export const RENAMED = [
  /^__[a-zA-Z]\w*$/, // a reserved local: `__deferred` → `deferredEvents`
  /^[a-z]$/, // a record's or an entry's one letter: `o` → `order`, `t` → `entry`
  /^prov(Ctx)?[A-Z]\w*$/, // `provO` → `orderLineage`, `provCtxO` → `reqCtx`
  /^drainProv$/, // → `drainLineage`
  /^[a-z]\w*(All|ById|Create|Update|Destroy)$/, // `orderAll` → `orders`
  /^[a-z]\w*FindAllBy\w+$/, // `customerFindAllByWithEmail` → `customersWithEmail`
  /^run[A-Z]\w*$/, // `runFindAllByBig` → `findBig`
  /^findAllBy[A-Z]\w*$/, // `findAllByInRegion` → `pageInRegion`
  /^existsFor[A-Z]\w*$/, // → `findBy…`
  /^use[A-Z]\w*$/, // a hook: `useAllOrders` → `useOrderList`
  /^[A-Z]\w*Query(Input)?$/, // a list's search schema: `ListQuery` → `OrderListQuery`
  /^[a-z]\w*_[a-z]\w*$/, // `pricing_quote` → `pricingQuote`, `order_list.tsx` → `order-list.tsx`
  /^child(Action|\d*)$/,
  /^(aggregate|root|rootRows?|httpCtx)$/, // the record's own name: `aggregate` → `order`
  /^(referenceNotAdmitted|trustStore|mut|ConfirmOpModal)$/,
  /^(seg|qs|qc|pd|nf|out|frac|vals)$/, // `seg` → `pathSegment`, `qc` → `queryClient`
  /^\w*Loom[A-Z]\w*$/, // the tool's name: `LoomRefLabel` → `RefLabel`
];

// The letter after a backslash is an escape (`\\n`, `\\b`), not a name.
const WORD = /(?<!\\)[A-Za-z_$][\w$]*/g;
const mayChange = (word) => RENAMED.some((shape) => shape.test(word));
const asPattern = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The renames under which `expected` — a text, or the pattern of a `toMatch`
 *  — occurs in `received`, or undefined.  Each old name takes one new name
 *  throughout. */
export function renamesFor(expected, received) {
  const literal = typeof expected === "string";
  const text = literal ? expected : expected.source;
  const keep = literal ? asPattern : (s) => s;
  const groups = new Map();
  let pattern = "";
  let at = 0;
  for (const m of text.matchAll(WORD)) {
    if (!mayChange(m[0])) continue;
    pattern += keep(text.slice(at, m.index));
    const seen = groups.get(m[0]);
    const group = seen ?? `name${groups.size}`;
    groups.set(m[0], group);
    // Only a snake_case name can be a file's, whose words take dashes.
    // `useAllOrders` reads a list, so its new name says so.
    const name = /^useAll[A-Z]/.test(m[0])
      ? "use[A-Z]\\w*List"
      : m[0].includes("_")
        ? "[A-Za-z_$][\\w$]*(?:-\\w+)*"
        : "[A-Za-z_$][\\w$]*";
    pattern += seen === undefined ? `(?<${group}>${name})` : `\\k<${group}>(?![\\w$])`;
    at = m.index + m[0].length;
  }
  if (groups.size === 0) return undefined;
  const flags = literal ? "g" : `${expected.flags.replace("g", "")}g`;
  const answers = new Map();
  for (const hit of received.matchAll(new RegExp(pattern + keep(text.slice(at)), flags))) {
    const names = [...groups].map(([old, group]) => [old, hit.groups[group]]);
    answers.set(names.join(), names);
  }
  // Two different answers are a person's choice.
  if (answers.size !== 1) return undefined;
  const [names] = answers.values();
  return new Map(names.filter(([old, name]) => old !== name));
}

/** What a failure expected: `toContain`'s text, or `toMatch`'s pattern. */
function expectedOf(expected) {
  if (expected instanceof RegExp) return expected;
  if (typeof expected !== "string") return undefined;
  const pattern = /^\/(.*)\/([a-z]*)$/s.exec(expected);
  return pattern ? new RegExp(pattern[1], pattern[2]) : expected;
}

/** The text an assertion received: `toMatch` reports it quoted. */
export function receivedOf(actual) {
  if (typeof actual !== "string") return undefined;
  return /^".*"$/s.test(actual) ? actual.slice(1, -1).replace(/\\(["\\])/g, "$1") : actual;
}

const rename = (text, names) => text.replace(WORD, (w) => names.get(w) ?? w);

/** `expect(r)`: `r` is a variable of the test, not a name it quotes. */
const SUBJECT = /^\s*(?:await\s+)?expect\([\w$.!?]+/;

/** Rewrites the assertion at `line` of `source`; undefined when the names are
 *  not spelled there. */
export function respellAt(source, line, names) {
  const lines = source.split("\n");
  let to = line - 1;
  while (to < lines.length - 1 && to < line + 12 && !/;\s*(\/\/.*)?$/.test(lines[to])) to++;
  for (let i = line - 1; i <= to; i++) {
    const subject = SUBJECT.exec(lines[i])?.[0] ?? "";
    lines[i] = subject + rename(lines[i].slice(subject.length), names);
  }
  const out = lines.join("\n");
  return out === source ? undefined : out;
}

/** `source` with one failure's names respelled; undefined when nothing there
 *  settles them.  An assertion can receive the empty string. */
export function respellFailure(source, { expected, received, line }) {
  if (expected === undefined || received === undefined || line === undefined) return undefined;
  const names = renamesFor(expected, received);
  return names && respellAt(source, line, names);
}

/** Vitest reporter: every failed assertion with its whole received text. */
export default class {
  onTestRunEnd(modules) {
    const out = [];
    for (const module of modules)
      for (const test of module.children.allTests("failed"))
        for (const e of test.result().errors) {
          const frame = e.stacks?.find((s) => s.file === module.moduleId);
          out.push({
            file: module.moduleId,
            line: frame?.line,
            name: test.name,
            expected: e.expected instanceof RegExp ? String(e.expected) : e.expected,
            received: receivedOf(e.actual),
          });
        }
    writeFileSync(process.env.RESPELL_OUT, JSON.stringify(out));
  }
}

function failures(files, dir) {
  const report = join(dir, "failures.json");
  rmSync(report, { force: true });
  const self = fileURLToPath(import.meta.url);
  spawnSync("npx", ["vitest", "run", ...files, `--reporter=${self}`], {
    env: { ...process.env, RESPELL_OUT: report },
    stdio: ["ignore", "ignore", "inherit"],
  });
  return JSON.parse(readFileSync(report, "utf8"));
}

function main(files) {
  const dir = mkdtempSync(join(tmpdir(), "respell-"));
  const byHand = new Map();
  // A test stops at its first failed assertion, so each round uncovers the next.
  for (let round = files; round.length > 0; ) {
    const changed = new Set();
    for (const f of failures(round, dir)) {
      const where = `${relative(process.cwd(), f.file)}:${f.line}`;
      const expected = expectedOf(f.expected);
      const next = respellFailure(readFileSync(f.file, "utf8"), { ...f, expected });
      if (next === undefined) {
        byHand.set(`${f.file} ${f.name}`, `${where}  ${f.name}`);
        continue;
      }
      byHand.delete(`${f.file} ${f.name}`);
      writeFileSync(f.file, next);
      changed.add(f.file);
      console.log(where);
    }
    round = [...changed];
  }
  rmSync(dir, { recursive: true });
  if (byHand.size > 0) console.log(`\nby hand:\n  ${[...byHand.values()].join("\n  ")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error("usage: node scripts/respell-generated-names.mjs <test file...>");
    process.exit(2);
  }
  main(files);
}
