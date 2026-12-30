// Random operation bodies over one model whose rows hold fields with a rule on them.
//
// A body is written from the statement and expression kinds a domain body has: `let`,
// writes of the root, of a part and of a list, `if`, `for`, early `return`, `precondition`,
// `match`, the ternary, `??`, `&&` and `||`, collection operators with their lambdas, and
// calls as a statement, inside an expression and from the body itself.  Everything a value
// can pass through is there to be read: fields of the root, of a part, of a part of a part
// and of a base, derived members and functions of each, and a value object's.
//
// Seeded: the same seed writes the same bodies on every machine.

export const HR = "currentUser.role == hr";

/** A small generator of numbers in [0, 1) (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What each kind writes, so a run can say that all of them were tried. */
export const KINDS = [
  "let", "assign", "add", "remove", "part-write", "get", "if", "for", "return", "precondition",
  "call-statement", "call-expression", "recursion", "ternary", "match", "coalesce", "and", "or",
  "lambda", "derived", "part-derived", "part-function", "function", "value-object", "nested-part",
  "base", "message", "part-operation", "part-result", "part-recursion", "part-list",
];

const INT_FIELDS = ["n", "tot", "bn"];
const HIDDEN_FIELDS = ["pay", "pay2", "bs"];

/** One group: a public operation `o<i>`, the private ones it may call, and in `part` the
 *  operations of a line it may call on one it holds. */
export function bodyGroup(i, seed) {
  const next = rng(seed);
  const used = new Set();
  const int = (n) => Math.floor(next() * n);
  const pick = (xs) => xs[int(xs.length)];
  const chance = (p) => next() < p;
  const kind = (k, text) => {
    used.add(k);
    return text;
  };
  const weighted = (rows) => {
    let at = next() * rows.reduce((s, [w]) => s + w, 0);
    for (const [w, make] of rows) if ((at -= w) < 0) return make();
    return rows[0][1]();
  };
  let names = 0;
  const fresh = (p) => `${p}${names++}`;
  // How much of the hidden the group reads: a body that reads a little is compiled more often.
  const hides = pick([0.1, 0.3, 1]);
  const helpers = [`p${i}a`, `p${i}b`].slice(0, pick([0, 1, 1, 2]));

  const onParts = [`p${i}e`, `p${i}f`].slice(0, pick([0, 1, 1, 2]));

  /** Where an expression stands: the names in scope by type, how deep it may still go, and
   *  the calls it may make. */
  const field = (s) =>
    weighted([
      [5, () => pick(INT_FIELDS)],
      [4 * hides, () => pick(HIDDEN_FIELDS)],
      [1, () => kind("derived", pick(["dn", "sv", "sq"]))],
      [0.5, () => kind("base", pick(["bn", "bd", "bf(1)"]))],
      [0.3 * hides, () => kind("derived", "dpay")],
      [0.5, () => kind("value-object", pick(["am.a", "am.total"]))],
      ...(s.line ? [[7, () => onLine(pick(s.line), s)]] : []),
    ]);
  const onLine = (l, s) =>
    weighted([
      [3, () => `${l}.v`],
      [2 * hides, () => `${l}.sal`],
      [1.5, () => kind("part-derived", `${l}.big`)],
      [0.5 * hides, () => kind("part-derived", `${l}.dsal`)],
      [1, () => kind("part-function", `${l}.lf(${leaf(s)})`)],
      [0.7, () => kind("nested-part", `${l}.subs.sum(u => u.${pick(["w", "dw", next() < hides ? "sw" : "w"])})`)],
    ]);
  const leaf = (s) =>
    weighted([
      [2, () => String(int(10))],
      [4, () => pick(s.ints)],
      [4, () => field(s)],
    ]);
  const call = (s, statement) => {
    const name = pick(s.calls);
    used.add(statement ? "call-statement" : "call-expression");
    if (s.self) used.add("recursion");
    return `${name}(${s.self ? "k - 1" : int(3)}, ${intExpr({ ...s, deep: 1, calls: [] })})`;
  };
  /** A call of an operation of a line the body holds. */
  const partCall = (s, statement) => {
    used.add(statement ? "part-operation" : "part-result");
    return `${pick(s.held)}.${pick(onParts)}(${int(3)}, ${intExpr({ ...s, deep: 1, calls: [], held: undefined })})`;
  };
  const callsParts = (s) => s.held && onParts.length > 0;
  const lines = (s) =>
    weighted([
      [3, () => "lines"],
      [2, () => {
        const l = fresh("w");
        const inner = { ...s, line: [...(s.line ?? []), l], deep: Math.min(s.deep, 1) };
        return kind("lambda", `lines.where(${l} => ${boolExpr(inner)})`);
      }],
    ]);
  const intExpr = (s) => {
    if (s.deep <= 0) return leaf(s);
    const d = { ...s, deep: s.deep - 1 };
    return weighted([
      [5, () => leaf(s)],
      [2, () => `(${intExpr(d)} ${pick(["+", "-"])} ${intExpr(d)})`],
      [1.5, () => kind("ternary", `(${boolExpr(d)} ? ${intExpr(d)} : ${intExpr(d)})`)],
      [0.8, () => kind("match", `(match { ${boolExpr(d)} => ${intExpr(d)}, ${boolExpr(d)} => ${intExpr(d)}, else => ${intExpr(d)} })`)],
      [1, () => kind("function", `fn(${intExpr(d)})`)],
      [0.7, () => kind("value-object", `Am { a: ${intExpr(d)}, b: ${leaf(d)} }.${pick(["a", "total", "plus(1)"])}`)],
      [1.5, () => {
        const l = fresh("m");
        const inner = { ...d, line: [...(s.line ?? []), l], deep: Math.min(d.deep, 1) };
        return kind("lambda", `${lines(d)}.sum(${l} => ${intExpr(inner)})`);
      }],
      [0.6, () => `${lines(d)}.count`],
      [0.5, () => `${lines(d)}.first().${pick(["v", "big"])}`],
      [0.6, () => kind("coalesce", `(opt ?? ${intExpr(d)})`)],
      ...(s.calls.length ? [[2.5, () => call(d)]] : []),
      ...(callsParts(s) ? [[2.5, () => partCall(d)]] : []),
    ]);
  };
  const boolExpr = (s) => {
    const d = { ...s, deep: s.deep - 1 };
    const compare = () => `${leaf(s)} ${pick([">", "<", "=="])} ${leaf(s)}`;
    if (s.deep <= 0) return compare();
    return weighted([
      [6, compare],
      [1, () => `${intExpr(d)} > ${intExpr(d)}`],
      [1, () => kind("and", `(${boolExpr(d)} and ${boolExpr(d)})`)],
      [1, () => kind("or", `(${boolExpr(d)} or ${boolExpr(d)})`)],
      [0.5, () => `not (${boolExpr(d)})`],
      [0.7, () => kind("function", `fb(${leaf(d)})`)],
      [1, () => {
        const l = fresh("a");
        const inner = { ...d, line: [...(s.line ?? []), l], deep: Math.min(d.deep, 1) };
        return kind("lambda", `${lines(d)}.${pick(["any", "all"])}(${l} => ${boolExpr(inner)})`);
      }],
    ]);
  };
  const newLine = (s) =>
    `Line { v: ${intExpr(s)}, sal: ${intExpr(s)} }`;

  /** `count` statements, and the scope after them.  `ret` writes a `return`. */
  const block = (s, count, ret) => {
    const out = [];
    let at = s;
    for (let c = 0; c < count; c++) {
      const d = { ...at, deep: Math.max(0, at.deep - 1), nest: at.nest - 1 };
      const nested = (extra = {}) => block({ ...d, ...extra }, 1 + int(2), ret);
      out.push(
        weighted([
          [4, () => kind("assign", `${pick(["n", "tot", "pay", "pay2", "cap0", "bn", "bs", "n", "tot"])} := ${intExpr(at)}`)],
          [2, () => {
            const name = fresh("x");
            const text = kind("let", `let ${name} = ${intExpr(at)}`);
            at = { ...at, ints: [...at.ints, name, name] };
            return text;
          }],
          // A list is not changed while it is walked.
          ...(at.walks ? [] : [[0.7, () => kind("add", `lines += ${newLine(at)}`)]]),
          ...(at.line && !at.walks
            ? [[0.4, () => kind("remove", `lines -= ${pick(at.line)}`)]]
            : []),
          ...(at.held ? [
            [4, () => kind("part-write", `${pick(at.held)}.${pick(["v", "sal"])} := ${intExpr(at)}`)],
          ] : []),
          ...(at.routed ? [[0.8, () => {
            const name = fresh("g");
            const by = next() < 0.3 * hides ? "picks.get(pk).line" : "ln";
            const text = kind("get", `let ${name} = lines.get(${by})`);
            at = { ...at, line: [...(at.line ?? []), name], held: [...(at.held ?? []), name] };
            return text;
          }]] : []),
          [0.8, () => kind("precondition", chance(0.5)
            ? `precondition ${boolExpr(at)}`
            : kind("message", `precondition r${fresh("c")}: ${boolExpr(at)}`))],
          [0.3, () => kind("value-object", `am := Am { a: ${intExpr(at)}, b: ${leaf(at)} }`)],
          ...(at.calls.length ? [[2, () => call(at, true)]] : []),
          ...(callsParts(at) ? [[4, () => partCall(at, true)]] : []),
          ...(at.nest > 0 ? [
            [2.5, () => {
              const cond = boolExpr(at);
              const body = nested();
              return kind("if", `if ${cond} {\n${body}\n}${chance(0.3) ? ` else {\n${nested()}\n}` : ""}`);
            }],
            [2.2, () => {
              const l = fresh("l");
              const over = lines(at);
              // Only a walk of the stored list itself holds the parts to write to.
              const stored = over === "lines";
              const inner = {
                line: [...(at.line ?? []), l],
                ...(stored ? { held: [...(at.held ?? []), l], walks: true } : {}),
              };
              return kind("for", `for ${l} in ${over} {\n${nested(inner)}\n}`);
            }],
            ...(at.routed ? [[0.6, () => {
              const e = fresh("e");
              return kind("for", `for ${e} in es {\n${nested({ ints: [...at.ints, e, e] })}\n}`);
            }]] : []),
            ...(ret ? [[1.8, () => kind("return", `if ${boolExpr(at)} { return ${ret(at)} }`)]] : []),
          ] : []),
        ]),
      );
    }
    return out.join("\n");
  };

  const privates = helpers.map((name) => {
    // `k` falls with every call, so each one ends.
    const s = { ints: ["k", "q", "q"], deep: 1, nest: 1, calls: [] };
    const inside = { ...s, calls: helpers, self: true };
    const ret = (at) => intExpr({ ...at, deep: 1 });
    const again = `if k > 0 {\n${block(inside, 1 + int(2), ret)}\nreturn ${ret(inside)}\n}`;
    return `private operation ${name}(k: int, q: int): int {\n${chance(0.8) ? again : ""}\n${block(s, int(3), ret)}\nreturn ${ret(s)}\n}`;
  });
  // The body of a line's own operation: it names what the line has, and no more.
  const ofLine = (s) =>
    weighted([
      [3, () => "v"],
      [2.5 * hides, () => "sal"],
      [1, () => pick(["big", "lf(1)"])],
      [0.5 * hides, () => "dsal"],
      [0.7, () => `subs.sum(u => u.${pick(["w", next() < hides ? "sw" : "dw"])})`],
      [3, () => pick(s.ints)],
      [1.5, () => String(int(10))],
    ]);
  const partInt = (s, deep = 1) =>
    deep <= 0
      ? ofLine(s)
      : weighted([
          [5, () => ofLine(s)],
          [2, () => `(${ofLine(s)} + ${partInt(s, deep - 1)})`],
          [1, () => `(${partBool(s)} ? ${ofLine(s)} : ${partInt(s, deep - 1)})`],
          ...(s.self ? [[1.5, () => partSelf(s)]] : []),
        ]);
  const partBool = (s) => `${ofLine(s)} ${pick([">", "<", "=="])} ${ofLine(s)}`;
  const partSelf = (s) => kind("part-recursion", `${pick(onParts)}(k - 1, ${ofLine(s)})`);
  const partBlock = (s, count, nest) => {
    const out = [];
    let at = s;
    for (let c = 0; c < count; c++) {
      const inner = (extra = {}) => partBlock({ ...at, ...extra }, 1 + int(2), nest - 1);
      out.push(
        weighted([
          [4, () => `${pick(["v", "sal"])} := ${partInt(at)}`],
          [1.5, () => {
            const name = fresh("y");
            const text = `let ${name} = ${partInt(at)}`;
            at = { ...at, ints: [...at.ints, name] };
            return text;
          }],
          [0.6, () => `precondition ${partBool(at)}`],
          ...(at.self ? [[2, () => partSelf(at)]] : []),
          ...(at.walks ? [] : [[0.6, () => kind("part-list", `subs += Sub { w: ${partInt(at)}, sw: ${partInt(at)} }`)]]),
          ...(nest > 0 ? [
            [2, () => `if ${partBool(at)} {\n${inner()}\n}`],
            [1.2, () => {
              const u = fresh("u");
              const own = `${u}.${pick(["w", "sw"])} := ${partInt({ ...at, ints: [...at.ints, `${u}.w`] })}`;
              return kind("part-list", `for ${u} in subs {\n${own}\n${chance(0.5) ? inner({ walks: true }) : ""}\n}`);
            }],
            [1.2, () => `if ${partBool(at)} { return ${partInt(at)} }`],
          ] : []),
        ]),
      );
    }
    return out.join("\n");
  };
  const part = onParts.map((name) => {
    const s = { ints: ["k", "q", "q"] };
    const self = { ...s, self: true };
    const again = chance(0.6)
      ? `if k > 0 {\n${partBlock(self, 1 + int(2), 1)}\nreturn ${partInt(self)}\n}\n`
      : "";
    return `operation ${name}(k: int, q: int): int {\n${again}${partBlock(s, 1 + int(2), 1)}\nreturn ${partInt(s)}\n}`;
  });
  const answers = chance(0.4);
  const s = { ints: ["q", "s", "q", "s"], deep: pick([1, 1, 2]), nest: 2, calls: helpers, routed: true };
  const ret = answers ? (at) => intExpr({ ...at, deep: 1 }) : undefined;
  const body = block(s, 1 + int(3), ret);
  const op = `operation o${i}(q: int, s: int, es: int[], ln: Line id, pk: Pick id)${answers ? ": int" : ""} {\n${body}\n${answers ? `return ${ret(s)}` : ""}\n}`;
  return { i, seed, text: [...privates, op].join("\n"), part: part.join("\n"), kinds: [...used] };
}

/** The model `groups` stand in.  With `rules`, its rows have invariants that compare a
 *  field with a rule on it. */
export function modelOf(groups, rules = false) {
  return `system RuleFlow {
  roles { hr staff }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D { context C has handlers {
    valueObject Am {
      a: int  b: int
      derived total: int = a + b
      function plus(k: int): int = a + k
      invariant a < 100000
    }
    abstract aggregate Base is optimisticallyConcurrent {
      name: string
      bn: int
      bs: int mask unless ${HR}
      derived bd: int = bn + 1
      function bf(k: int): int = bn + k
    }
    aggregate Emp extends Base is optimisticallyConcurrent has crud {
      n: int
      tot: int
      pay: int mask unless ${HR}
      pay2: int mask unless ${HR}
      internal cap0: int = 0
      opt: int?
      am: Am
      contains lines: Line[]
      contains picks: Pick[]
      entity Line {
        v: int
        sal: int mask unless ${HR}
        contains subs: Sub[]
        derived big: int = v * 2
        derived dsal: int = sal + 1
        function lf(k: int): int = v + k
${groups.map((g) => (g.part ? `//#${g.i}\n${g.part}\n` : "")).join("")}//#end
      }
      entity Sub {
        w: int
        sw: int mask unless ${HR}
        derived dw: int = w + 1
      }
      entity Pick { line: Line id mask unless ${HR} }
      derived dn: int = n + 1
      derived sv: int = lines.sum(l => l.big)
      derived sq: int = lines.count
      derived dpay: int = pay + 1
      function fn(k: int): int = n + k
      function fb(k: int): bool = tot > k
      ${rules ? "invariant caps: cap0 <= pay2 + 5\n      invariant low: tot < 100000" : ""}
      operation fill(v1: int, s1: int, v2: int, s2: int) requires ${HR} {
        lines += Line { v: v1, sal: s1, subs: [Sub { w: 1, sw: s2 }] }
        lines += Line { v: v2, sal: s2 }
        lines += Line { v: 0, sal: 0 }
      }
      operation point(ln: Line id) requires ${HR} { picks += Pick { line: ln } }
      operation cut(ln: Line id) requires ${HR} { let l = lines.get(ln)  lines -= l }
//#groups
${groups.map((g) => `//#${g.i}\n${g.text}`).join("\n")}
//#end
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d {
    platform: node  contexts: [C]  resources: [st]  serves: A  port: 4000  auth: required
  }
  test e2e "seed" against d {
    as { id: "00000000-0000-0000-0000-000000000001", role: "hr" }
    let h = A.getEmpById(id: "00000000-0000-0000-0000-000000000001")
    as { id: "00000000-0000-0000-0000-000000000002", role: "staff" }
    let t = A.getEmpById(id: "00000000-0000-0000-0000-000000000001")
  }
}`;
}
