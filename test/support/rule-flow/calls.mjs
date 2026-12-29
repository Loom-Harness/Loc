// Random bodies that call the operations of their own row, checked against a second reading of
// what they do.
//
// Each group is one operation `o<i>` over a row of three numbers.  It calls operations that
// have a `requires` of their own (over the row, an argument, the caller), as statements,
// inside expressions, in branches, loops and lambdas, before and after writes of what those
// gates read.  `outcome` runs the same tree with no compiler: a call asks its gate each time,
// against the row as it is then, and one refusal refuses the request (403) and stores nothing.
// The app must answer the same and hold the same row, and what is generated must type-check.
//
// Seeded: the same seed writes the same bodies on every machine.

import { rng } from "./bodies.mjs";

/** What each kind writes, so a run can say that all of them were tried. */
export const CALL_KINDS = [
  "assign", "add", "let", "if", "else", "for", "early-return", "own-gate", "call-statement",
  "call-expression", "call-condition", "wider-parameter", "ternary", "lambda", "nested", "literal-argument",
];

const FIELDS = ["a", "b", "c"];

/** The operations a body calls.  `asks` and `runs` read `s`, the row, the caller and `k`. */
const CALLED = {
  setA: { asks: (s) => s.a < 5, runs: (s, k) => void (s.a = k) },
  addB: { asks: (_, k) => k < 6, runs: (s, k) => void (s.b += k) },
  boss: { asks: (s) => s.role === "hr", runs: (s, k) => void (s.c = k) },
  both: {
    asks: (s) => s.role === "hr" && s.b < 7,
    runs: (s, k) => void (s.a = s.a + k),
  },
  wide: { asks: (s) => s.a + s.b < 9, runs: (s) => void (s.b = 0) },
  deep: {
    asks: () => true,
    runs: (s, k) => {
      if (k > 2) call(s, "setA", k);
      s.b += 1;
    },
  },
  val: {
    asks: (s) => s.c < 6,
    runs: (s, k) => {
      s.c += k;
      return s.c;
    },
  },
};
/** Those whose parameter is wider than the numbers a body has: a call converts what it is
 *  given, and so does a gate asked before the call. */
const WIDER = {
  longOf: { asks: (_, k) => k !== 3, runs: (s, k) => void (s.w = k) },
  longSum: { asks: (_, k) => k + 1 < 8, runs: (s, k) => void (s.w = k) },
  longMaybe: { asks: (_, k) => k !== 4, runs: (s, k) => void (s.w = k) },
  longOn: { asks: () => true, runs: (s, k) => call(s, "longOf", k) },
  decimalOf: { asks: (_, k) => k !== 5, runs: (s, k) => void (s.d = k) },
};
Object.assign(CALLED, WIDER);
const STATEMENTS = ["setA", "addB", "boss", "both", "wide", "deep"];

const DECLARED = `
        function sumAB(): int = a + b
        operation setA(k: int) requires a < 5 { a := k }
        operation addB(k: int) requires k < 6 { b := b + k }
        operation boss(k: int) requires currentUser.role == hr { c := k }
        operation both(k: int) requires currentUser.role == hr requires b < 7 { a := a + k }
        operation longOf(k: long) requires k != 3 { w := k }
        operation longSum(k: long) requires k + 1 < 8 { w := k }
        operation longMaybe(k: long?) requires k == null || k != 4 { w := k ?? 0 }
        operation longOn(k: long) { longOf(k) }
        operation decimalOf(k: decimal) requires k != 5 { d := k }
        private operation wide(k: int) requires sumAB() < 9 { b := 0 }
        private operation deep(k: int) { if k > 2 { setA(k) }  b := b + 1 }
        private operation val(k: int): int requires c < 6 { c := c + k  return c }`;

/** Gates a body may lead with: those of what it calls, so that one is known ahead. */
const OWN = {
  "a < 5": (s) => s.a < 5,
  "c < 6": (s) => s.c < 6,
  "b < 7": (s) => s.b < 7,
  "currentUser.role == hr": (s) => s.role === "hr",
};

/** The statements whose call asks each of those. */
const ASKING = {
  "a < 5": ["setA", "deep"],
  "c < 6": [],
  "b < 7": ["both"],
  "currentUser.role == hr": ["boss", "both"],
};

class Refused extends Error {}
class Answered extends Error {
  constructor(value) {
    super();
    this.value = value;
  }
}

function call(s, name, k) {
  if (!CALLED[name].asks(s, k)) throw new Refused();
  return CALLED[name].runs(s, k);
}

function value(e, s, env) {
  switch (e.k) {
    case "lit":
      return e.v;
    case "name":
      return env[e.n];
    case "field":
      return s[e.n];
    case "sum":
      return value(e.l, s, env) + value(e.r, s, env);
    case "val":
      return call(s, "val", value(e.x, s, env));
    case "pick":
      return holds(e.c, s, env) ? value(e.t, s, env) : value(e.e, s, env);
    case "count":
      return env.es.filter((x) => value(e.x, s, { ...env, [e.v]: x }) > 3).length;
    default:
      throw new Error(e.k);
  }
}

function holds(c, s, env) {
  if (c.k === "and") return holds(c.l, s, env) && holds(c.r, s, env);
  if (c.k === "or") return holds(c.l, s, env) || holds(c.r, s, env);
  return value(c.l, s, env) < value(c.r, s, env);
}

function run(stmts, s, env) {
  for (const st of stmts) {
    if (st.k === "assign") s[st.f] = value(st.x, s, env);
    else if (st.k === "add") s[st.f] = s[st.f] + value(st.x, s, env);
    else if (st.k === "let") env[st.n] = value(st.x, s, env);
    else if (st.k === "call") call(s, st.n, value(st.x, s, env));
    else if (st.k === "return") throw new Answered(value(st.x, s, env));
    else if (st.k === "if") run(holds(st.c, s, env) ? st.t : st.e, s, { ...env });
    else for (const x of env.es) run(st.b, s, { ...env, [st.v]: x });
  }
}

/** What a call of `group` must answer, and the row after it. */
export function outcome(group, row, args, role) {
  const before = { ...row, w: 0, d: 0 };
  const s = { ...before, role };
  const left = () => ({ a: s.a, b: s.b, c: s.c, w: s.w, d: s.d });
  try {
    for (const g of group.own) if (!OWN[g](s)) throw new Refused();
    run(group.body, s, { ...args });
    throw new Error("a body answers");
  } catch (e) {
    if (e instanceof Refused) return { status: 403, row: before };
    if (e instanceof Answered) return { status: 200, value: e.value, row: left() };
    throw e;
  }
}

const text = (e) => {
  switch (e.k) {
    case "lit":
      return String(e.v);
    case "name":
    case "field":
      return e.n;
    case "sum":
      return `(${text(e.l)} + ${text(e.r)})`;
    case "val":
      return `val(${text(e.x)})`;
    case "pick":
      return `(${cond(e.c)} ? ${text(e.t)} : ${text(e.e)})`;
    default:
      return `es.where(${e.v} => ${text(e.x)} > 3).count`;
  }
};
const cond = (c) =>
  c.k === "and"
    ? `(${cond(c.l)} && ${cond(c.r)})`
    : c.k === "or"
      ? `(${cond(c.l)} || ${cond(c.r)})`
      : `${text(c.l)} < ${text(c.r)}`;
const lines = (stmts) =>
  stmts
    .map((s) => {
      if (s.k === "assign") return `${s.f} := ${text(s.x)}`;
      if (s.k === "add") return `${s.f} += ${text(s.x)}`;
      if (s.k === "let") return `let ${s.n} = ${text(s.x)}`;
      if (s.k === "call") return `${s.n}(${text(s.x)})`;
      if (s.k === "return") return `return ${text(s.x)}`;
      if (s.k === "for") return `for ${s.v} in es { ${lines(s.b)} }`;
      return `if ${cond(s.c)} { ${lines(s.t)} }${s.e.length > 0 ? ` else { ${lines(s.e)} }` : ""}`;
    })
    .join("\n          ");

/** One operation, as a tree and as text. */
export function callGroup(i, seed) {
  const next = rng(seed);
  const used = new Set();
  const int = (n) => Math.floor(next() * n);
  const pick = (xs) => xs[int(xs.length)];
  const chance = (p) => next() < p;
  let names = 0;
  const own = Object.keys(OWN).filter(() => chance(0.4));
  if (own.length > 0) used.add("own-gate");
  // Half of the calls ask what the body leads with, after it may have changed.
  const again = own.flatMap((g) => ASKING[g]);
  const called = () => (again.length > 0 && chance(0.5) ? pick(again) : pick(STATEMENTS));
  const leaf = (scope) =>
    chance(0.35)
      ? { k: "lit", v: int(8) }
      : chance(0.5)
        ? { k: "field", n: pick(FIELDS) }
        : { k: "name", n: pick(scope) };
  const expr = (scope, d) => {
    if (d <= 0 || chance(0.5)) return leaf(scope);
    switch (int(4)) {
      case 0:
        return { k: "sum", l: expr(scope, d - 1), r: expr(scope, d - 1) };
      case 1:
        used.add("call-expression");
        return { k: "val", x: leaf(scope) };
      case 2:
        used.add("ternary");
        return { k: "pick", c: test(scope, d - 1), t: expr(scope, d - 1), e: expr(scope, d - 1) };
      default: {
        used.add("lambda");
        const v = `x${names++}`;
        return { k: "count", v, x: chance(0.6) ? { k: "val", x: { k: "name", n: v } } : expr([...scope, v], d - 1) };
      }
    }
  };
  const test = (scope, d) => {
    if (d > 0 && chance(0.4)) {
      used.add("call-condition");
      return { k: pick(["and", "or"]), l: test(scope, d - 1), r: test(scope, d - 1) };
    }
    return { k: "less", l: expr(scope, d), r: leaf(scope) };
  };
  const block = (scope, d, n) => {
    const out = [];
    const here = [...scope];
    for (let j = 0; j < n; j++) {
      const r = next();
      if (r < 0.14) {
        used.add("wider-parameter");
        const x = chance(0.25) ? { k: "name", n: "g" } : chance(0.6) ? leaf(here) : expr(here, 1);
        out.push({ k: "call", n: pick(Object.keys(WIDER)), x });
      } else if (r < 0.4) {
        used.add("call-statement");
        const x = chance(0.7) ? leaf(here) : expr(here, 1);
        if (x.k === "lit") used.add("literal-argument");
        if (d < 3) used.add("nested");
        out.push({ k: "call", n: called(), x });
      } else if (r < 0.55) {
        used.add("assign");
        out.push({ k: "assign", f: pick(FIELDS), x: expr(here, 2) });
      } else if (r < 0.63) {
        used.add("add");
        out.push({ k: "add", f: pick(FIELDS), x: leaf(here) });
      } else if (r < 0.72) {
        used.add("let");
        const name = `v${names++}`;
        out.push({ k: "let", n: name, x: expr(here, 2) });
        here.push(name);
      } else if (r < 0.87 && d > 0) {
        used.add("if");
        const other = chance(0.4) ? block(here, d - 1, 1 + int(2)) : [];
        if (other.length > 0) used.add("else");
        out.push({ k: "if", c: test(here, 1), t: block(here, d - 1, 1 + int(3)), e: other });
      } else if (d > 0) {
        used.add("for");
        const v = `x${names++}`;
        out.push({ k: "for", v, b: block([...here, v], d - 1, 1 + int(2)) });
      }
    }
    return out;
  };
  const body = block(["q", "s"], 3, 2 + int(4));
  if (chance(0.25)) {
    used.add("early-return");
    const early = { k: "if", c: test(["q", "s"], 1), t: [{ k: "return", x: leaf(["q"]) }], e: [] };
    body.splice(int(body.length + 1), 0, early);
  }
  body.push({ k: "return", x: leaf(["q", "s"]) });
  const header = own.map((g) => ` requires ${g}`).join("");
  return {
    i,
    seed,
    own,
    body,
    kinds: [...used],
    text: `operation o${i}(q: int, s: int, g: long, es: int[]): int${header} {
          ${lines(body)}
        }`,
  };
}

/** The model of `groups`. */
export function callModel(groups) {
  return `system RuleFlow {
  roles { hr staff }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
    context C has handlers {
      aggregate Emp has crud {
        a: int
        b: int
        c: int
        w: long managed = 0
        d: decimal managed = 0
//#groups
${DECLARED}
${groups.map((g) => `//#${g.i}\n        ${g.text}`).join("\n")}
//#end
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d {
    platform: node  contexts: [C]
    dataSources: [st]
    serves: A
    port: 4000
    auth: required
  }
  test e2e "seed" against d {
    as { id: "00000000-0000-0000-0000-000000000002", role: "staff" }
    as { id: "00000000-0000-0000-0000-000000000001", role: "hr" }
    let o = A.createEmp(a: 1, b: 1, c: 1)
  }
}
`;
}

/** The calls of each group, with what each must answer, and the suite that makes them. */
function suite(groups, trials, seed, out, { HR, STAFF }) {
  const cases = groups.flatMap((g) => {
    const next = rng((g.seed ^ seed) >>> 0);
    const int = (n) => Math.floor(next() * n);
    return Array.from({ length: trials }, () => {
      const row = { a: int(6), b: int(5), c: int(4) };
      const args = { q: int(8), s: int(8), g: int(8), es: Array.from({ length: int(4) }, () => int(6)) };
      const role = next() < 0.8 ? "hr" : "staff";
      return { i: g.i, seed: g.seed, row, args, role, want: outcome(g, row, args, role) };
    });
  });
  return `
import { writeFileSync } from "node:fs";
type Row = { a: number; b: number; c: number; w?: number; d?: number };
type Case = { i: number; seed: number; row: Row; args: { q: number; s: number; g: number; es: number[] }; role: string; want: { status: number; value?: number; row: Row } };
const CASES: Case[] = ${JSON.stringify(cases)};
describe("RuleFlow e2e", () => { it("seed against d", async () => {
  const base = ENDPOINTS.d + "/api/emp";
  await ensureBearer();
  const as: Record<string, string> = { hr: principalToken(${HR}), staff: principalToken(${STAFF}) };
  const req = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: "Bearer " + as[who], ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: text === "" ? undefined : JSON.parse(text) };
  };
  const found: unknown[] = [];
  const counts = { accepted: 0, forbidden: 0 };
  for (const c of CASES) {
    const made = await req("hr", "POST", "", c.row);
    if (made.status >= 300) throw new Error("set-up: " + JSON.stringify(made));
    const at = "/" + made.json.id;
    const r = await req(c.role, "POST", at + "/o" + c.i, { ...c.args, g: String(c.args.g) });
    const { a, b, c: third, w, d } = (await req("hr", "GET", at)).json;
    const got = { status: r.status, ...(r.status === 200 ? { value: r.json } : {}), row: { a, b, c: third, w: Number(w), d: Number(d) } };
    counts[r.status === 403 ? "forbidden" : "accepted"]++;
    if (JSON.stringify(got) !== JSON.stringify(c.want)) found.push({ kind: "calls", ...c, got });
  }
  writeFileSync(${JSON.stringify(out)}, JSON.stringify({ found, counts }));
}, 600_000); });
`;
}

/** For `runBodies({ of: CALLS })`. */
export const CALLS = {
  batch: 60,
  group: callGroup,
  types: "d/c/",
  model: callModel,
  suite,
  named: (message) => {
    const m = /\bo(\d+)(?:Emp)?\b/.exec(message);
    return m ? Number(m[1]) : undefined;
  },
};
