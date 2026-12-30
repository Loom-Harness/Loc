// The rules on fields, checked on a running app with no analysis of the bodies.
//
// Many random bodies (`bodies.mjs`) go into one model.  Those the compiler refuses are
// counted and taken out; the rest is generated, booted, and called over HTTP:
//
//   - `reads`: two rows that differ in one hidden field, and the same calls by a caller the
//     rule hides it from.  Statuses, answers and what the caller sees of the row afterwards
//     are the same.
//   - `writes`: two equal rows, and two calls by that caller that differ in what they send.
//     Where both are accepted, the hidden fields hold the same afterwards.
//
// Ids are compared by what they name (the first line, a new one), never by value.

import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bodyGroup, modelOf } from "./bodies.mjs";
import { chainGroup } from "./chains.mjs";
import { anyRequest } from "./request-shapes.mjs";
import { typeErrors } from "./type-check.mjs";

const STAFF = '{ id: "00000000-0000-0000-0000-000000000002", role: "staff" }';
const HR = '{ id: "00000000-0000-0000-0000-000000000001", role: "hr" }';

/** The suite that runs in place of the model's own `test e2e`. */
function suite(groups, trials, seed, out) {
  return `
import { writeFileSync } from "node:fs";
const GROUPS = ${JSON.stringify(groups.map((g) => ({ i: g.i, seed: g.seed, turns: hiddenIn(whole(g)) })))};
${String(rngText())}
describe("RuleFlow e2e", () => { it("seed against d", async () => {
  const base = ENDPOINTS.d;
  await ensureBearer();
  const as = { hr: principalToken(${HR}), staff: principalToken(${STAFF}) };
  const req = async (who: "hr" | "staff", method: string, path: string, body?: unknown) => {
    const res = await fetch(base + "/api/emp" + path, {
      method,
      headers: { authorization: "Bearer " + as[who], ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, text, json: text.startsWith("{") ? JSON.parse(text) : undefined };
  };
  const ok = async (p: ReturnType<typeof req>) => {
    const r = await p;
    if (r.status >= 300) throw new Error("set-up: " + r.status + " " + r.text);
    return r.json;
  };
  type Row = { id: string; names: Map<string, string>; first: string; hidden: Record<string, number> };
  // The lines of a row no body is called on: a reference may name one all the same.
  let far: string[] = [];
  const make = async (v: Record<string, number>): Promise<Row> => {
    const { id } = await ok(req("hr", "POST", "", {
      name: "a", n: v.n, tot: v.tot, bn: v.bn, bs: v.bs, pay: v.pay, pay2: v.pay2, opt: v.opt, am: { a: 1, b: 2 },
    }));
    await ok(req("hr", "POST", "/" + id + "/fill", { v1: v.v1, s1: v.s1, v2: v.v2, s2: v.s2 }));
    const { lines } = await ok(req("hr", "GET", "/" + id));
    const by = (v1: number) => lines[v1].id as string;
    const order = [0, 1, 2].map(by);
    await ok(req("hr", "POST", "/" + id + "/point", { ln: [order[0], order[1], ...far][v.pick!] ?? order[0] }));
    await ok(req("hr", "POST", "/" + id + "/cut", { ln: order[2] }));
    const names = new Map([...far.map((l, k) => [l, "FAR" + k] as const), [id, "ROW"], ...order.map((l, k) => [l, "LINE" + k] as const)]);
    const { picks } = await ok(req("hr", "GET", "/" + id));
    names.set(picks[0].id, "PICK");
    return { id, names, first: order[v.at!]!, hidden: v };
  };
  const named = (row: Row, text: string) => {
    const seen = new Map(row.names);
    let fresh = 0;
    return text
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => {
        if (!seen.has(u)) seen.set(u, "NEW" + fresh++);
        return seen.get(u)!;
      })
      .replace(/"(traceId|trace_id|requestId|request_id)":"[^"]*"/g, "");
  };
  const pickOf = (row: Row) => [...row.names].find(([, n]) => n === "PICK")![0];
  const call = (row: Row, i: number, a: any) =>
    req("staff", "POST", "/" + row.id + "/o" + i, { q: a.q, s: a.s, es: a.es, ln: row.first, pk: pickOf(row) });
  const kept = (row: Row, json: any) => JSON.stringify([
    json.pay, json.pay2, json.bs,
    json.lines.filter((l: any) => row.names.has(l.id))
      .map((l: any) => [row.names.get(l.id), l.sal, l.subs.map((x: any) => x.sw)]).sort(),
  ]);
  far = [...(await make({ n: 1, tot: 1, bn: 1, bs: 1, pay: 1, pay2: 1, opt: 1, v1: 1, s1: 1, v2: 1, s2: 1, pick: 0, at: 0 })).names.keys()].slice(1, 3);
  const found: unknown[] = [];
  const counts = { reads: 0, writes: 0, accepted: 0, forbidden: 0, refused: 0, failed: 0 };
  for (const g of GROUPS) {
    const next = rng(g.seed ^ ${seed >>> 0});
    const int = (n: number) => Math.floor(next() * n);
    for (let t = 0; t < ${trials}; t++) {
      const v: Record<string, number> = { pick: int(4), at: int(2) };
      for (const k of ["n", "tot", "bn", "bs", "pay", "pay2", "opt", "v1", "s1", "v2", "s2"]) v[k] = int(10);
      const args = { q: int(10), s: int(10), es: [int(10), int(10)].slice(0, int(3)) };
      // Every other trial turns one hidden field the body can reach, each in its turn.
      const f = g.turns[(t >> 1) % g.turns.length]!;
      const w = { ...v, [f]: f === "pick" ? (v.pick! + 1 + int(3)) % 4 : next() < 0.3 ? 9 : (v[f]! + 1 + int(9)) % 10 };
      if (t % 2 === 0) {
        counts.reads++;
        const [a, b] = [await make(v), await make(w)];
        const see = async (row: Row) => {
          const r = await call(row, g.i, args);
          counts[r.status < 300 ? "accepted" : r.status === 403 ? "forbidden" : r.status < 500 ? "refused" : "failed"]++;
          const after = await req("staff", "GET", "/" + row.id);
          return [r.status + " " + named(row, r.text), after.status + " " + named(row, after.text)];
        };
        const [x, y] = [await see(a), await see(b)];
        if (JSON.stringify(x) !== JSON.stringify(y)) found.push({ i: g.i, seed: g.seed, kind: "reads", field: f, v, w, args, x, y });
      } else {
        counts.writes++;
        const other = { q: int(10), s: int(10), es: [int(10), int(10)].slice(0, int(3)) };
        const [a, b] = [await make(v), await make({ ...v, at: next() < 0.5 ? 1 - v.at! : v.at! })];
        const [ra, rb] = [await call(a, g.i, args), await call(b, g.i, other)];
        if (ra.status >= 300 || rb.status >= 300) continue;
        const x = kept(a, await ok(req("hr", "GET", "/" + a.id)));
        const y = kept(b, await ok(req("hr", "GET", "/" + b.id)));
        if (x !== y) found.push({ i: g.i, seed: g.seed, kind: "writes", v, args, other, x, y });
      }
    }
  }
  writeFileSync(${JSON.stringify(out)}, JSON.stringify({ found, counts }));
}, 600_000); });
`;
}

/** A group as written: its operations of a line, then those of the row. */
const whole = (g) => (g.part ? `${g.part}\n${g.text}` : g.text);

/** The hidden values of a row a body names, itself or through the model's own members. */
const HIDDEN = [
  ["pay", /\bpay\b|\bdpay\b/],
  ["pay2", /\bpay2\b|\bcap0\b/],
  ["bs", /\bbs\b/],
  ["s1", /\bsal\b|\bdsal\b/],
  ["s2", /\bsal\b|\bdsal\b|\bsw\b/],
  ["pick", /\bpk\b|lines -=/],
];

function hiddenIn(text) {
  const body = text.replace(/^operation .*$/gm, "");
  const named = HIDDEN.filter(([, at]) => at.test(body)).map(([name]) => name);
  return named.length > 0 ? named : HIDDEN.map(([name]) => name);
}

const rngText = () =>
  readFileSync(new URL("./bodies.mjs", import.meta.url), "utf8")
    .match(/export function rng[\s\S]*?\n}\n/)[0]
    .replace("export function rng(seed)", "function rng(seed: number)");

/** The number of the group a diagnostic is about: its line, else a name it gives. */
function groupOf(d, starts, named) {
  const line = d.range?.start?.line;
  if (line !== undefined) {
    const at = starts.filter((s) => s.line <= line).at(-1);
    if (at?.i !== undefined) return at.i;
  }
  return named(d.message);
}

/** Bodies of one operation (`bodies.mjs`, `chains.mjs`, `shapes.mjs`). */
export const BODIES = {
  batch: 60,
  model: modelOf,
  suite,
  named: (message) => {
    const m = /\b(?:[oO](\d+)(?:Emp)?|p(\d+)[a-z])\b/.exec(message);
    return m ? Number(m[1] ?? m[2]) : undefined;
  },
};

const RULE = /^loom\.(mask|field-mask)/;

/** The `groups` the compiler takes, each asked about by itself: they share no declaration,
 *  and a model of many is slow to read. */
async function takenAlone(kit, of, groups, result) {
  const left = [];
  for (const g of groups) {
    const source = of.model([g]);
    const loaded = await kit.loadMigratableSource(kit.prepare?.(source) ?? source);
    const errors = loaded.error?.filter((x) => x.severity === "error") ?? [];
    const other = errors.find((d) => !RULE.test(d.code));
    if (other) result.invalid[other.code] = (result.invalid[other.code] ?? 0) + 1;
    else if (errors.length > 0) result.refused++;
    else left.push(g);
  }
  return left;
}

/** Compile `groups` without those the compiler refuses. */
async function compiled(kit, of, groups, rules, result) {
  let left = groups;
  for (;;) {
    const source = kit.prepare?.(of.model(left, rules)) ?? of.model(left, rules);
    const loaded = await kit.loadMigratableSource(source);
    if (!loaded.error) return { left, loaded, source };
    const starts = source.split("\n").flatMap((l, line) => {
      const m = /^\/\/#(\d+|end|groups)$/.exec(l);
      return m ? [{ line, ...(/\d/.test(m[1]) ? { i: Number(m[1]) } : {}) }] : [];
    });
    const gone = new Map();
    for (const d of loaded.error.filter((x) => x.severity === "error")) {
      const i = groupOf(d, starts, of.named);
      if (i === undefined) throw new Error(`no body is named by: ${d.code} ${d.message}`);
      if (!gone.has(i) || !RULE.test(d.code)) gone.set(i, d);
    }
    const before = left.length;
    left = left.filter((g) => !gone.has(g.i));
    if (left.length === before) throw new Error("the model without bodies is refused");
    for (const d of gone.values()) {
      if (RULE.test(d.code)) result.refused++;
      else result.invalid[d.code] = (result.invalid[d.code] ?? 0) + 1;
    }
  }
}

/** Two chains for each free body. */
export const anyGroup = (i, seed) => (i % 3 === 0 ? bodyGroup : chainGroup)(i, seed);

/** Run `count` bodies from `seed`, or the given `groups`.  `kit` is the toolkit, from
 *  `src/` or from `out/`. */
export async function runBodies(kit, options) {
  const { seed = 1, count = 0, trials = 12, from = 0, log = () => {} } = options;
  const of = options.of ?? BODIES;
  const make = of.group ?? (of === BODIES ? anyGroup : anyRequest);
  const batch = options.batch ?? of.batch;
  const all =
    options.groups ??
    Array.from({ length: count }, (_, k) => make(from + k, (seed * 1_000_003 + from + k) >>> 0));
  const result = { bodies: all.length, run: 0, refused: 0, invalid: {}, found: [], counts: {} };
  const groups = of.apart ? await takenAlone(kit, of, all, result) : all;
  const host = kit.createFastHost({ keepWarm: true, timeoutMs: 600_000 });
  try {
    for (let b = 0; b < groups.length; b += batch) {
      const rules = options.rules ?? (b / batch) % 2 === 1;
      const { left, loaded, source } = await compiled(kit, of, groups.slice(b, b + batch), rules, result);
      if (left.length === 0) continue;
      const emission = await kit.emit(source, loaded.loom);
      const files = new Map(emission.files);
      if (of.types) {
        const wrong = typeErrors(files, of.types);
        if (wrong.length > 0) throw new Error(`the app does not type-check:\n${wrong.slice(0, 8).join("\n")}`);
      }
      const path = [...files.keys()].find((f) => f.endsWith(".e2e.test.ts"));
      const out = join(tmpdir(), `rule-flow-${process.pid}-${b}.json`);
      const text = files.get(path);
      files.set(path, text.slice(0, text.indexOf("\ndescribe(")) + of.suite(left, trials, seed, out, { HR, STAFF, rng: rngText() }));
      const report = await host.run({ ...loaded, emission: { ...emission, files } });
      const failed = report.results.find((r) => r.status !== "pass");
      if (report.error || failed) {
        throw new Error(`the app did not run: ${report.error ?? JSON.stringify(failed)}`);
      }
      const { found, counts } = JSON.parse(readFileSync(out, "utf8"));
      rmSync(out);
      result.run += left.length;
      for (const f of found) result.found.push({ ...f, rules, text: whole(groups.find((g) => g.i === f.i)) });
      for (const [k, n] of Object.entries(counts)) result.counts[k] = (result.counts[k] ?? 0) + n;
      log(result);
    }
  } finally {
    await host.close();
  }
  return result;
}
