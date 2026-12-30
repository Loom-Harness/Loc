// Random bodies that carry one value, or one decision, from a source over a few carriers to
// a sink: hidden to clear, or the caller's to hidden.  Where `bodies.mjs` writes anything, each
// of these has a route, and no two carriers know of each other.  Same model, same seeds.

import { rng } from "./bodies.mjs";

const SIG = "q: int, s: int, es: int[], ln: Line id, pk: Pick id";

/** One group of a random chain. */
export function chainGroup(i, seed) {
  const next = rng(seed ^ 0x5bd1e995);
  const int = (n) => Math.floor(next() * n);
  const pick = (xs) => xs[int(xs.length)];
  const privates = [];
  const pre = [];
  let names = 0;
  const fresh = (p) => `${p}${names++}`;
  /** A called body of the group; `$` in `text` is its own name. */
  const called = (text, result = "int") => {
    const name = `p${i}${"abcdefgh"[privates.length]}`;
    privates.push(`private operation ${name}(k: int, q: int): ${result} { ${text.replaceAll("$", name)} }`);
    return name;
  };
  const parts = [];
  let line;
  /** A call of an operation of the line the caller names; `$` as above. */
  const onLine = (text) => {
    const name = `p${i}${"ijklmnopqrstuvwxyz"[parts.length]}`;
    parts.push(`operation ${name}(k: int, q: int): int { ${text.replaceAll("$", name)} }`);
    if (!line) {
      line = fresh("h");
      pre.unshift(`let ${line} = lines.get(ln)`);
    }
    return `${line}.${name}`;
  };
  const reads = next() < 0.5;
  const small = () => String(int(10));
  // What stands in front of the source, so that a write is one of the turn or call before.
  const clearField = pick(["n", "bn"]);

  /** Carriers of a value: each answers the expression that now holds it. */
  const carry = [
    (v) => { const x = fresh("x"); pre.push(`let ${x} = ${v}`); return x; },
    (v) => `(${v} + ${small()})`,
    (v) => `(${v} > ${small()} ? 1 : 0)`,
    (v) => `(q > ${small()} ? ${v} : ${small()})`,
    (v) => `(match { q > ${small()} => ${small()}, else => ${v} })`,
    (v) => `(opt ?? ${v})`,
    (v) => `fn(${v})`,
    (v) => `bf(${v})`,
    (v) => `Am { a: ${v}, b: 1 }.${pick(["a", "total", "plus(1)"])}`,
    (v) => `lines.sum(m => ${v})`,
    (v) => `lines.map(m => ${v}).first()`,
    (v) => `lines.where(m => m.v > ${v}).count`,
    (v) => `(lines.any(m => m.v > ${v}) ? 1 : 0)`,
    (v) => `(lines.where(m => m.v > ${v}).firstOrNull() == null ? 1 : 0)`,
    (v) => `${called("return q")}(1, ${v})`,
    (v) => `${called("if k > 0 { return $(k - 1, q) } return q")}(${1 + int(2)}, ${v})`,
    (v) => `${called("if k > 0 { let r = $(k - 1, q)  return r + 1 } return q")}(1, ${v})`,
    (v) => `${called("if q > k { return 1 } return 0")}(${small()}, ${v})`,
    (v) => {
      const b = called("if q > 3 { return 1 } return 0");
      return `${called(`if k > 0 { return ${b}(k - 1, q) } return 0`)}(1, ${v})`;
    },
    (v) => `${onLine("return q")}(1, ${v})`,
    (v) => `${onLine("if k > 0 { return $(k - 1, q) } return q")}(1, ${v})`,
    (v) => `${onLine("if q > k { return 1 } return 0")}(${small()}, ${v})`,
    (v) => `${onLine("let y = subs.count + q  return y")}(1, ${v})`,
  ];
  /** The same through a stored field: only a value the caller may see goes there. */
  const store = [
    (v) => { pre.push(`${clearField} := ${v}`); return pick(clearField === "n" ? ["n", "dn", "fn(1)"] : ["bn", "bd", "bf(1)"]); },
    (v) => { pre.push(`for l in lines { l.v := ${v} }`); return pick(["sv", "lines.sum(m => m.big)", "lines.sum(m => m.lf(1))", "lines.first().big", "lines.where(m => m.big > 4).count"]); },
    (v) => { const g = fresh("g"); pre.push(`let ${g} = lines.get(ln)`, `${g}.v := ${v}`); return pick([`${g}.big`, `${g}.lf(1)`, "sv"]); },
    (v) => { pre.push(`let ${fresh("r")} = ${onLine("v := q  return 1")}(1, ${v})`); return pick([`${line}.big`, "sv", `${onLine("return v")}(1, 1)`]); },
    (v) => { const l = fresh("l"); pre.push(`for ${l} in lines { ${l}.${onLine("v := q  return 1").split(".")[1]}(1, ${v}) }`); return pick(["sv", "lines.sum(m => m.big)"]); },
    (v) => { pre.push(`lines += Line { v: ${v}, sal: 1 }`); return pick(["sv", "lines.sum(m => m.big)"]); },
    (v) => { pre.push(`am := Am { a: ${v}, b: 1 }`); return pick(["am.a", "am.total", "am.plus(1)"]); },
    (v) => { pre.push(`let ${fresh("r")} = ${called(`${clearField} := q return 1`)}(1, ${v})`); return clearField; },
    (v) => { pre.push(`if ${v} > ${small()} { ${clearField} := 1 }`); return clearField; },
    (v) => { pre.push(`let ${fresh("r")} = ${called(`if k > 0 { let r = $(k - 1, q) } else { ${clearField} := q } return 1`)}(1, ${v})`); return clearField; },
  ];

  let value = reads && next() < 0.3
    ? `${onLine(pick(["return sal", "return dsal", "return subs.sum(u => u.sw)", "let y = sal  return y", "if sal > 4 { return 1 } return 0"]))}(1, 1)`
    : reads
    ? pick(["pay", "pay2", "bs", "dpay", "lines.sum(m => m.sal)", "lines.sum(m => m.dsal)", "lines.first().sal", "lines.where(m => m.sal > q).count", "lines.sum(m => m.subs.sum(u => u.sw))"])
    : pick(["q", "s", "es.count", "es.sum(e => e)"]);
  for (let c = int(4); c > 0; c--) value = pick(!reads && next() < 0.5 ? store : carry)(value);

  // The effect at the end: on what everybody sees, or on what is hidden.
  const g = fresh("g");
  if (next() < 0.25) pre.unshift(`let ${g} = lines.get(ln)`);
  const held = pre[0]?.startsWith(`let ${g} `);
  const effects = reads
    ? ["tot := q", "n := 1", "am := Am { a: 1, b: 1 }", "lines += Line { v: 1, sal: 1 }", `precondition q < 0`, ...(held ? [`${g}.v := q`, `lines -= ${g}`] : [])]
    : ["pay := 1", "pay2 := pay2 + 1", "bs := 3", ...(held ? [`${g}.sal := 1`] : [])];
  const effect = pick(effects);
  const inBody = held && effect.includes(g) ? "pay2 := 1" : effect;
  const w = () => called(`${reads && inBody === "pay2 := 1" ? "tot := q" : inBody} return 1`);
  const cond = `${value} > ${pick([small(), "q"])}`;
  const direct = reads
    ? [`tot := ${value}`, `precondition ${cond}`, `lines += Line { v: ${value}, sal: 1 }`, `return ${value}`]
    : [`pay := ${value}`, `for l in lines { l.sal := ${value} }`, `bs := ${value}`, ...(held ? [`${g}.sal := ${value}`] : [])];
  const r = fresh("r");
  const sinks = [
    () => pick(direct),
    () => `if ${cond} { ${effect} }`,
    () => `if ${cond} { return 1 }\n${effect}`,
    () => `for l in lines { if ${cond} { return 1 } }\n${effect}`,
    () => `let ${r} = ${cond} ? ${w()}(1, q) : 0`,
    () => `let ${r} = ${cond} ? 0 : ${w()}(1, q)`,
    () => `let ${r} = ${cond} and ${w()}(1, q) > 0`,
    () => `let ${r} = ${cond} or ${w()}(1, q) > 0`,
    () => `let ${r} = match { ${cond} => 0, else => ${w()}(1, q) }`,
    () => `let ${r} = lines.where(z => ${cond}).sum(z => ${w()}(1, q))`,
    () => `let ${r} = lines.any(z => ${cond} and ${w()}(1, q) > 0)`,
    () => `let ${r} = lines.where(z => ${cond}).first().v`,
    ...(reads ? [
      () => `let ${r} = ${onLine("v := q  return 1")}(1, ${value})`,
      () => `let ${r} = ${onLine("if q > 4 { v := 1 } return 1")}(1, ${value})`,
      () => `let ${r} = ${onLine("if q > 4 { return 1 } v := 1  return 2")}(1, ${value})`,
      () => `let ${r} = ${onLine("precondition q > 4  return 1")}(1, ${value})`,
      () => `let ${r} = ${onLine("v := sal  return 1")}(1, 1)`,
      () => `if ${cond} { ${onLine("v := 1  return 1")}(1, 1) }`,
      () => `return ${onLine("return sal")}(1, 1)`,
    ] : [
      () => `let ${r} = ${onLine("sal := q  return 1")}(1, ${value})`,
      () => `let ${r} = ${onLine("if q > 4 { sal := 1 } return 1")}(1, ${value})`,
      () => `let ${r} = ${onLine("if q > 4 { return 1 } sal := 1  return 2")}(1, ${value})`,
      () => `let ${r} = ${onLine("if k > 0 { return $(k - 1, q) } sal := q  return 1")}(1, ${value})`,
      () => `let ${r} = ${onLine("for u in subs { u.sw := q } return 1")}(1, ${value})`,
      () => `for z in lines { z.${onLine("sal := q  return 1").split(".")[1]}(1, ${value}) }`,
      () => `for z in lines { z.v := ${value} }  for z in lines { z.${onLine("sal := v  return 1").split(".")[1]}(1, 1) }`,
      () => `if ${cond} { ${onLine("sal := 1  return 1")}(1, 1) }`,
    ]),
    () => `for z in lines.where(z => ${cond}) { ${effect.startsWith("lines") ? "tot := 1" : effect} }`,
    () => `${called(`if q > 4 { ${inBody} } return 1`)}(1, ${value})`,
    () => `let ${r} = ${called(`if k > 0 { if q > 4 { let r = $(k - 1, q) } } else { ${inBody} } return 1`)}(1, ${value})`,
    () => `let ${r} = ${called(`if k > 0 { let r = $(k - 1, q)  if r > 4 { ${inBody} } return 0 } return q`)}(1, ${value})`,
    // Two turns: what one writes the next reads.
    ...(reads ? [] : [
      () => `for l in lines { pay := ${clearField}  ${clearField} := ${value} }`,
      () => `for l in lines { l.sal := ${pick(["l.v", "l.big"])}  for m in lines { m.v := ${value} } }`,
      () => `let ${r} = lines.sum(l => ${called(`pay := ${clearField}  ${clearField} := q  return 1`)}(1, ${value}))`,
    ]),
    // A rule of the row, on a hidden field given a clear value first.
    ...(reads ? [() => `pay2 := 0  cap0 := q\nlet ${r} = ${called(`pay2 := pay return 1`)}(1, 1)`] : []),
  ];
  const last = pick(sinks)();
  const text = `${privates.join("\n")}\noperation o${i}(${SIG}): int {\n${pre.join("\n")}\n${last}\n${last.startsWith("return") ? "" : "return 1"}\n}`;
  return { i, seed, text, part: parts.join("\n"), kinds: ["chain"] };
}
