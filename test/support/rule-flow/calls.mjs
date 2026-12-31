// Random bodies that call the operations of their own row, checked against a second reading of
// what they do.
//
// Each group is one operation `o<i>` over a row of three numbers.  It calls operations that
// have a `requires` of their own (over the row, an argument, the caller), as statements,
// inside expressions, in branches, loops and lambdas, before and after writes of what those
// gates read.  `outcome` runs the same tree with no compiler: a call asks its gate each time,
// against the row as it is then, and one refusal refuses the request (403) and stores nothing.
// The row holds parts with operations of their own (`PART`), called on a single part, on a line
// taken by its id, on each line of a loop, and on a part inside a line.
// The app must answer the same and hold the same row, and what is generated must type-check.
//
// Seeded: the same seed writes the same bodies on every machine.

import { rng } from "./bodies.mjs";

/** What each kind writes, so a run can say that all of them were tried. */
export const CALL_KINDS = [
  "assign", "add", "let", "if", "else", "for", "early-return", "own-gate", "call-statement",
  "call-expression", "call-condition", "wider-parameter", "ternary", "lambda", "nested", "literal-argument",
  "part-single", "part-get", "part-loop", "part-nested", "part-result", "part-write", "part-own-gate", "part-wider",
];

const FIELDS = ["a", "b", "c"];

/** The operations of a part, `box` and each of `lines`.  `p` is the part, `s` the row.  `wide`
 *  and `both` ask other things than the operations of the row with those names. */
const PART = {
  setN: { asks: (p) => p.n < 5, runs: (p, k) => void (p.n = k) },
  few: { asks: (_, k) => k < 6, runs: (p, k) => void (p.g += k) },
  lead: { asks: (_p, _k, s) => s.role === "hr", runs: (p, k) => void (p.n = k) },
  both: { asks: (p, _, s) => s.role === "hr" && p.g < 7, runs: (p, k) => void (p.n += k) },
  wide: { asks: (p) => p.n + p.g < 9, runs: (p) => void (p.g = 0) },
  viaDerived: { asks: (p) => p.n + p.g < 9, runs: (p) => void (p.n += 1) },
  twice: {
    asks: () => true,
    runs: (p, k, s) => {
      callPart(p, "setN", k, s);
      callPart(p, "setN", k, s);
      p.g += 1;
    },
  },
  maybe: {
    asks: () => true,
    runs: (p, k, s) => {
      if (k > 2) callPart(p, "setN", k, s);
      p.g += 1;
    },
  },
  open: { asks: () => true, when: (p) => p.n !== 4, runs: (p, k) => void (p.n = k) },
  take: {
    asks: (p) => p.g < 6,
    runs: (p, k) => {
      p.g += k;
      return p.g;
    },
  },
};
/** The row declares none of the same name, which would hide a call resolved against it. */
const PART_WIDER = {
  widened: { asks: (_, k) => k !== 3, runs: (p, k) => void (p.w = k) },
  widenedOn: { asks: () => true, runs: (p, k, s) => callPart(p, "widened", k, s) },
};
/** Of a line alone: they call the parts inside it. */
const LINE = {
  pinned: { asks: () => true, runs: (p, k, s) => callPart(p.pin, "put", k, s) },
  marked: { asks: (p) => p.n < 7, runs: (p, k, s) => p.marks.forEach((m) => callPart(m, "put", k, s)) },
};
const MARK = { put: { asks: (m) => m.n < 6, runs: (m, k) => void (m.n += k) } };
const PART_STATEMENTS = Object.keys(PART).filter((n) => n !== "take");
const PART_ALL = { ...PART, ...PART_WIDER, ...LINE, ...MARK };

const PART_DECLARED = `
          function sumNG(): int = n + g
          derived total: int = n + g
          operation setN(k: int) requires n < 5 { n := k }
          operation few(k: int) requires k < 6 { g := g + k }
          operation lead(k: int) requires currentUser.role == hr { n := k }
          operation both(k: int) requires currentUser.role == hr requires g < 7 { n := n + k }
          operation wide(k: int) requires sumNG() < 9 { g := 0 }
          operation viaDerived(k: int) requires total < 9 { n := n + 1 }
          operation twice(k: int) { setN(k)  setN(k)  g := g + 1 }
          operation maybe(k: int) { if k > 2 { setN(k) }  g := g + 1 }
          operation open(k: int) when n != 4 { n := k }
          operation take(k: int): int requires g < 6 { g := g + k  return g }
          operation widened(k: long) requires k != 3 { w := k }
          operation widenedOn(k: long) { widened(k) }`;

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
/** Operations of the row that call one of a part. */
const OVER_PARTS = {
  onBox: { asks: () => true, runs: (s, k) => callPart(s.box, "setN", k, s) },
  onLines: { asks: (s) => s.a < 7, runs: (s, k) => s.lines.forEach((l) => callPart(l, "setN", k, s)) },
};
Object.assign(CALLED, OVER_PARTS);

const DECLARED = `
        function sumAB(): int = a + b
        operation onBox(k: int) { box.setN(k) }
        operation onLines(k: int) requires a < 7 { for l in lines { l.setN(k) } }
        operation setA(k: int) requires a < 5 { a := k }
        operation addB(k: int) requires k < 6 { b := b + k }
        operation boss(k: int) requires currentUser.role == hr { c := k }
        operation both(k: int) requires currentUser.role == hr requires b < 7 { a := a + k }
        operation longOf(k: long) requires k != 3 { w := k }
        operation longSum(k: long) requires k + 1 < 8 { w := k }
        operation longMaybe(k: long?) requires k == null or k != 4 { w := k ?? 0 }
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
/** The same over the single part, whose operations ask it. */
const OWN_PART = {
  "box.n < 5": (s) => s.box.n < 5,
  "box.g < 6": (s) => s.box.g < 6,
};
Object.assign(OWN, OWN_PART);

/** The statements whose call asks each of those. */
const ASKING = {
  "a < 5": ["setA", "deep"],
  "c < 6": [],
  "b < 7": ["both"],
  "currentUser.role == hr": ["boss", "both"],
};

class Refused extends Error {
  constructor(status = 403) {
    super();
    this.status = status;
  }
}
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

function callPart(p, name, k, s) {
  const op = PART_ALL[name];
  if (!op.asks(p, k, s)) throw new Refused();
  if (op.when && !op.when(p)) throw new Refused(409);
  return op.runs(p, k, s);
}

/** The part `path` names: `box`, a local, or a single part inside one. */
const partAt = (path, s, env) => {
  const [head, ...rest] = path.split(".");
  return rest.reduce((p, m) => p[m], head === "box" ? s.box : env[head]);
};

function value(e, s, env) {
  switch (e.k) {
    case "part-field":
      return partAt(e.on, s, env)[e.n];
    case "take":
      return callPart(partAt(e.on, s, env), "take", value(e.x, s, env), s);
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
    else if (st.k === "part-call") callPart(partAt(st.on, s, env), st.n, value(st.x, s, env), s);
    else if (st.k === "part-write") {
      const x = value(st.x, s, env);
      partAt(st.on, s, env)[st.f] = x;
    } else if (st.k === "get") {
      const from = st.of === undefined ? s.lines : env[st.of].marks;
      const at = env[st.at];
      const found = st.of === undefined ? from[at] : from.find((m) => m.at === at);
      if (!found) throw new Refused(404);
      env[st.n] = found;
    } else if (st.k === "each")
      for (const p of st.of === undefined ? s.lines : env[st.of].marks) run(st.b, s, { ...env, [st.v]: p });
    else if (st.k === "return") throw new Answered(value(st.x, s, env));
    else if (st.k === "if") run(holds(st.c, s, env) ? st.t : st.e, s, { ...env });
    else for (const x of env.es) run(st.b, s, { ...env, [st.v]: x });
  }
}

/** What a call of `group` must answer, and the row after it. */
export function outcome(group, row, args, role) {
  const part = { n: row.n, g: row.g, w: 0 };
  // The mark of the first line and that of the second, told apart by `at`.
  const line = (at) => ({ ...part, n: row.n + at, pin: { n: row.m }, marks: [{ n: row.m, at }] });
  const before = () => ({
    a: row.a, b: row.b, c: row.c, w: 0, d: 0, box: { ...part }, lines: [line(0), line(1)],
  });
  const s = { ...before(), role };
  const { role: _, ...held } = s;
  const left = () => seen({ ...held, ...s });
  try {
    for (const g of group.own) if (!OWN[g](s)) throw new Refused();
    run(group.body, s, { ...args });
    throw new Error("a body answers");
  } catch (e) {
    if (e instanceof Refused) return { status: e.status, row: seen(before()) };
    if (e instanceof Answered) return { status: 200, value: e.value, row: left() };
    throw e;
  }
}

const seen = ({ a, b, c, w, d, box, lines }) => ({
  a, b, c, w, d,
  box: [box.n, box.g, box.w],
  lines: lines.map((l) => [l.n, l.g, l.w, l.pin.n, ...l.marks.map((m) => m.n)]),
});

const text = (e) => {
  switch (e.k) {
    case "part-field":
      return `${e.on}.${e.n}`;
    case "take":
      return `${e.on}.take(${text(e.x)})`;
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
    ? `(${cond(c.l)} and ${cond(c.r)})`
    : c.k === "or"
      ? `(${cond(c.l)} or ${cond(c.r)})`
      : `${text(c.l)} < ${text(c.r)}`;
const lines = (stmts) =>
  stmts
    .map((s) => {
      if (s.k === "assign") return `${s.f} := ${text(s.x)}`;
      if (s.k === "add") return `${s.f} += ${text(s.x)}`;
      if (s.k === "let") return `let ${s.n} = ${text(s.x)}`;
      if (s.k === "call") return `${s.n}(${text(s.x)})`;
      if (s.k === "part-call") return `${s.on}.${s.n}(${text(s.x)})`;
      if (s.k === "part-write") return `${s.on}.${s.f} := ${text(s.x)}`;
      if (s.k === "get")
        return `let ${s.n} = ${s.of === undefined ? "lines" : `${s.of}.marks`}.get(${s.of === undefined ? s.at : "mk"})`;
      if (s.k === "each")
        return `for ${s.v} in ${s.of === undefined ? "lines" : `${s.of}.marks`} { ${lines(s.b)} }`;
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
  // Some groups leave the parts alone, and the rest use them in every other statement.
  const parts = chance(0.65);
  const own = Object.keys(OWN).filter((g) => (parts || !(g in OWN_PART)) && chance(0.35));
  if (own.length > 0) used.add("own-gate");
  if (own.some((g) => g in OWN_PART)) used.add("part-own-gate");
  // Half of the calls ask what the body leads with, after it may have changed.
  const again = own.flatMap((g) => ASKING[g] ?? []);
  /** The parts a body can name: the single one, what it took by id or walks, and theirs. */
  const holders = (scope) => ["box", ...scope.lines];
  const pathOf = (scope) => {
    const on = pick(holders(scope));
    used.add(on === "box" ? "part-single" : on.startsWith("p") ? "part-loop" : "part-get");
    return on;
  };
  const called = () => (again.length > 0 && chance(0.5) ? pick(again) : pick(STATEMENTS));
  const leaf = (scope) =>
    parts && chance(0.25)
      ? { k: "part-field", on: pick(holders(scope)), n: pick(["n", "g"]) }
      : chance(0.35)
      ? { k: "lit", v: int(8) }
      : chance(0.5)
        ? { k: "field", n: pick(FIELDS) }
        : { k: "name", n: pick(scope.ints) };
  const expr = (scope, d) => {
    if (d <= 0 || chance(0.5)) return leaf(scope);
    switch (int(4)) {
      case 0:
        return { k: "sum", l: expr(scope, d - 1), r: expr(scope, d - 1) };
      case 1:
        used.add("call-expression");
        if (parts && chance(0.6)) {
          used.add("part-result");
          return { k: "take", on: pathOf(scope), x: leaf(scope) };
        }
        return { k: "val", x: leaf(scope) };
      case 2:
        used.add("ternary");
        return { k: "pick", c: test(scope, d - 1), t: expr(scope, d - 1), e: expr(scope, d - 1) };
      default: {
        used.add("lambda");
        const v = `x${names++}`;
        return { k: "count", v, x: chance(0.6) ? { k: "val", x: { k: "name", n: v } } : expr({ ...scope, ints: [...scope.ints, v] }, d - 1) };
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
  /** One statement about a part; one that takes a part puts its name in `here`. */
  const onPart = (here, d) => {
    const r = next();
    const [line] = here.lines.filter(() => chance(0.6));
    if (r < 0.2) {
      const name = `l${names++}`;
      const at = pick(["ln", "ln2"]);
      const got = { k: "get", n: name, at };
      here.lines.push(name, name, name);
      return got;
    }
    if (r < 0.28 && line) {
      used.add("part-nested");
      const name = `k${names++}`;
      here.marks.push(name);
      return { k: "get", n: name, of: line, at: "mk" };
    }
    if (r < 0.42 && d > 0) {
      const of = line && chance(0.4) ? line : undefined;
      const v = `${of ? "k" : "p"}${names++}`;
      used.add(of ? "part-nested" : "part-loop");
      const inside = of
        ? { ...here, marks: [...here.marks, v, v, v] }
        : { ...here, lines: [...here.lines, v, v, v] };
      return { k: "each", v, of, b: block(inside, d - 1, 1 + int(3)) };
    }
    if (r < 0.5) {
      used.add("part-write");
      return { k: "part-write", on: pathOf(here), f: pick(["n", "g"]), x: expr(here, 1) };
    }
    if (r < 0.58 && here.marks.length > 0) {
      used.add("part-nested");
      return { k: "part-call", on: pick(here.marks), n: "put", x: leaf(here) };
    }
    if (r < 0.66 && line) {
      used.add("part-nested");
      return chance(0.4)
        ? { k: "part-call", on: `${line}.pin`, n: "put", x: leaf(here) }
        : { k: "part-call", on: line, n: pick(Object.keys(LINE)), x: leaf(here) };
    }
    if (r < 0.74) {
      used.add("part-wider");
      const x = chance(0.25) ? { k: "name", n: "g" } : expr(here, 1);
      return { k: "part-call", on: pathOf(here), n: pick(Object.keys(PART_WIDER)), x };
    }
    if (r < 0.8) return { k: "call", n: pick(Object.keys(OVER_PARTS)), x: leaf(here) };
    return { k: "part-call", on: pathOf(here), n: pick(PART_STATEMENTS), x: chance(0.7) ? leaf(here) : expr(here, 1) };
  };
  const START = { ints: ["q", "s"], lines: [], marks: [] };
  const block = (scope, d, n) => {
    const out = [];
    const here = { ints: [...scope.ints], lines: [...scope.lines], marks: [...scope.marks] };
    for (let j = 0; j < n; j++) {
      if (parts && chance(0.5)) {
        out.push(onPart(here, d));
        continue;
      }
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
        here.ints.push(name);
      } else if (r < 0.87 && d > 0) {
        used.add("if");
        const other = chance(0.4) ? block(here, d - 1, 1 + int(2)) : [];
        if (other.length > 0) used.add("else");
        out.push({ k: "if", c: test(here, 1), t: block(here, d - 1, 1 + int(3)), e: other });
      } else if (d > 0) {
        used.add("for");
        const v = `x${names++}`;
        out.push({ k: "for", v, b: block({ ...here, ints: [...here.ints, v] }, d - 1, 1 + int(2)) });
      }
    }
    return out;
  };
  const body = block(START, 3, 2 + int(4));
  if (chance(0.25)) {
    used.add("early-return");
    const early = { k: "if", c: test(START, 1), t: [{ k: "return", x: leaf(START) }], e: [] };
    body.splice(int(body.length + 1), 0, early);
  }
  body.push({ k: "return", x: leaf(START) });
  const header = own.map((g) => ` requires ${g}`).join("");
  return {
    i,
    seed,
    own,
    body,
    kinds: [...used],
    text: `operation o${i}(q: int, s: int, g: long, es: int[], ln: Line id, ln2: Line id, mk: Mark id): int${header} {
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
        protected w: long = 0
        protected d: decimal = 0
        contains box: Box
        contains lines: Line[]
        entity Mark { n: int  operation put(k: int) requires n < 6 { n := n + k } }
        entity Pin { n: int  operation put(k: int) requires n < 6 { n := n + k } }
        entity Box {
          n: int  g: int  w: long${PART_DECLARED}
        }
        entity Line {
          at: int  n: int  g: int  w: long
          contains pin: Pin
          contains marks: Mark[]${PART_DECLARED}
          operation pinned(k: int) { pin.put(k) }
          operation marked(k: int) requires n < 7 { for m in marks { m.put(k) } }
        }
        create(a: int, b: int, c: int, n: int, g: int, m: int) {
          a := a  b := b  c := c
          box := Box { n: n, g: g, w: 0 }
          lines += Line { at: 0, n: n, g: g, w: 0, pin: Pin { n: m }, marks: [Mark { n: m }] }
          lines += Line { at: 1, n: n + 1, g: g, w: 0, pin: Pin { n: m }, marks: [Mark { n: m }] }
        }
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
    resources: [st]
    serves: A
    port: 4000
    auth: required
  }
  test e2e "seed" against d {
    as { id: "00000000-0000-0000-0000-000000000002", role: "staff" }
    as { id: "00000000-0000-0000-0000-000000000001", role: "hr" }
    let o = A.createEmp(a: 1, b: 1, c: 1, n: 1, g: 1, m: 1)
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
      const row = { a: int(6), b: int(5), c: int(4), n: int(5), g: int(5), m: int(5) };
      const args = { q: int(8), s: int(8), g: int(8), es: Array.from({ length: int(4) }, () => int(6)), ln: int(2), ln2: int(2), mk: int(2) };
      const role = next() < 0.8 ? "hr" : "staff";
      return { i: g.i, seed: g.seed, row, args, role, want: outcome(g, row, args, role) };
    });
  });
  return `
import { writeFileSync } from "node:fs";
type Row = Record<string, unknown>;
type Case = { i: number; seed: number; row: Row; args: { q: number; s: number; g: number; es: number[]; ln: number; ln2: number; mk: number }; role: string; want: { status: number; value?: number; row: Row } };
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
  const counts = { accepted: 0, forbidden: 0, missing: 0, disallowed: 0 };
  for (const c of CASES) {
    const made = await req("hr", "POST", "", c.row);
    if (made.status >= 300) throw new Error("set-up: " + JSON.stringify(made));
    const at = "/" + made.json.id;
    const lines = async () => {
      const row = (await req("hr", "GET", at)).json;
      return { row, lines: [...row.lines].sort((x, y) => x.at - y.at) };
    };
    const { lines: ids } = await lines();
    const ref = { ln: ids[c.args.ln].id, ln2: ids[c.args.ln2].id, mk: ids[c.args.mk].marks[0].id };
    const r = await req(c.role, "POST", at + "/o" + c.i, { ...c.args, ...ref, g: String(c.args.g) });
    const after = await lines();
    const { a, b, c: third, w, d, box } = after.row;
    const got = {
      status: r.status, ...(r.status === 200 ? { value: r.json } : {}),
      row: {
        a, b, c: third, w: Number(w), d: Number(d), box: [box.n, box.g, Number(box.w)],
        lines: after.lines.map((l) => [l.n, l.g, Number(l.w), l.pin.n, ...l.marks.map((m: { n: number }) => m.n)]),
      },
    };
    // A gate the operation leads with is asked before the part is looked for, and before the
    // state a call finds.
    if (got.status === 403 && (c.want.status === 404 || c.want.status === 409)) got.status = c.want.status;
    counts[r.status === 403 ? "forbidden" : r.status === 200 ? "accepted" : r.status === 404 ? "missing" : "disallowed"]++;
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
