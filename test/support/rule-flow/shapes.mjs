// Bodies written by hand for the model of `bodies.mjs`: one per way a value, or the choice
// of what runs, passes from one place of a body to another.  The compiler refuses each, or
// puts a rule's gate on it; `run.mjs` calls whatever it lets through.

const SIG = "q: int, s: int, es: int[], ln: Line id, pk: Pick id";

const op = (body, { answers = false, before = "" } = {}) => (i) =>
  `${before.replaceAll("@", `p${i}`)}\noperation o${i}(${SIG})${answers ? ": int" : ""} {\n${body.replaceAll("@", `p${i}`)}\n}`;

const effect = "private operation @a(k: int, q: int): int { tot := q return 1 }";
const effectOn = "private operation @a(k: int, q: int): int { pay := q return 1 }";

export const SHAPES = {
  "a part found by a reference": op("let k = picks.get(pk)  let l = lines.get(k.line)  l.v := 9"),
  "a part the caller picks": op("let l = lines.get(ln)  l.sal := 0"),
  "a return in a loop, then a write": op(
    "for l in lines { if l.sal > q { return 1 } }\ntot := q\nreturn 1", { answers: true }),
  "a return in a loop of a called body": op("let r = @a(1, q)", {
    before: "private operation @a(k: int, q: int): int { for l in lines { if l.sal > q { return 1 } } tot := q return 1 }",
  }),
  "a return in a loop, then a gated write": op(
    "for e in es { if e > 3 { return 1 } }\npay := 1\nreturn 2", { answers: true }),
  "a value of the turn before": op("for l in lines { pay := n  n := s }"),
  "a value of the turn before, in parts": op(
    "for l in lines { l.sal := l.v  for k in lines { k.v := s } }"),
  "a derived member of a part, in a loop": op("for l in lines { l.v := s  l.sal := l.big }"),
  "a derived member of a part, summed": op(
    "for l in lines { l.v := s }\npay := lines.sum(l => l.big)"),
  "a derived member over parts": op("for l in lines { l.v := s }\npay := sv"),
  "the answer of a body that calls itself, tested": op("let r = @a(1, q)", {
    before: "private operation @a(k: int, q: int): int { if k > 0 { let r = @a(k - 1, q)  precondition r == 1  return 1 } if pay > q { return 0 } return 1 }",
  }),
  "the answer of a body that calls itself, stored": op("n := s  let r = @a(1, 0)", {
    before: "private operation @a(k: int, q: int): int { if k > 0 { let r = @a(k - 1, q)  pay := r  return 0 } return n }",
  }),
  "what decides that a body calls itself": op("let r = @a(1, q)", {
    before: "private operation @a(k: int, q: int): int { if k > 0 { if q > 4 { let r = @a(k - 1, q) } } else { pay := 1 } return 1 }",
  }),
  "a field written again by a call in an expression": op("pay2 := 0  cap0 := q  let r = @a(1, 1)", {
    before: "private operation @a(k: int, q: int): int { pay2 := pay return 1 }",
  }),
  "a call in an arm of a ternary": op("let r = pay > q ? @a(1, q) : 0", { before: effect }),
  "a call in the other arm of a ternary": op("let r = pay > q ? 0 : @a(1, q)", { before: effect }),
  "a call in the second operand of and": op("let r = pay > q and @a(1, q) > 0", { before: effect }),
  "a call in the second operand of or": op("let r = q > 5 or @a(1, 1) > 0", { before: effectOn }),
  "a call in a later arm of a match": op("let r = match { pay > q => 0, else => @a(1, q) }", { before: effect }),
  "a call for each row a lambda keeps": op(
    "let r = lines.where(l => l.sal > q).sum(l => @a(1, q))", { before: effect }),
  "the first row a lambda keeps": op("let r = lines.where(l => l.sal > q).first().v"),
  "a part another one refers to is taken out": op("let l = lines.get(ln)  lines -= l"),
};

export const shapeGroups = (first = 0) =>
  Object.entries(SHAPES).map(([name, text], k) => ({
    i: first + k, seed: 77 + k, name, text: text(first + k), kinds: [],
  }));
