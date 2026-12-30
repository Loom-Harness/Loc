// Requests written by hand for the model of `requests.mjs`: one per kind of body a value, or
// the choice of what runs, passes through on its way.  `verdict` is what the compiler does:
// refuses the model, or puts a rule's gate on what a caller runs, which it names; `open` ones
// are honest and stay so.  `request-run.mjs` sends whatever is let through.  `@` ends every
// name of a group.

import { requestGroup } from "./requests.mjs";

const refused = "refused";
const gate = (...on) => on;
const note = (x, h, c = "cmd.g") => `let z = Note@.create(tag: cmd.tag, x: ${x}, h: ${h}, c: ${c})`;
const send = (to, q = "q", s = "s") =>
  `send ${to}@ { row: row, other: other, q: ${q}, s: ${s}, g: g, tag: tag }`;
const log = 'Log@.create(tag: tag, x: 1)';

export const REQUEST_SHAPES = {
  // A `create` body.
  "a create's rule on what it is given": { verdict: refused, doing: "pin", pin: note("cmd.q", "e.pay"), noteBody: "precondition small: h < x" },
  "a create's rule on the row it makes": { verdict: refused, doing: "pin", pin: note("cmd.q", "e.pay"), noteBody: "precondition this.h < this.x" },
  "a create's gate": { verdict: refused, doing: "pin", pin: note("cmd.q", "e.pay"), noteGate: "requires h < x" },
  "a create's `let`, then its rule": { verdict: refused, doing: "pin", pin: note("cmd.q", "e.pay"), noteBody: "let k = h + 1  precondition k < x" },
  "a value object a create builds": { verdict: refused, doing: "pin", pin: note("cmd.q", "e.pay"), noteBody: "let k = Pos@ { a: h }" },
  "an event a create raises": { verdict: refused, doing: "pin", pin: note("cmd.q", "e.pay"), noteBody: "emit Made@ { tag: tag, x: h }" },
  "a create's rule that names a `secret`": { verdict: refused, doing: "pin", pin: note("9", "cmd.s", "e.tok"), noteBody: 'precondition known: c != "zz" and x < 5', hidden: ["tok"] },
  "a create a hidden value decides on": { verdict: refused, doing: "pin", pin: `if e.pay > cmd.q { ${note("1", "2")} }` },
  "an event-sourced create": { verdict: refused, doing: "open-stream", open: "let z = Acc@.create(tag: cmd.tag, x: 1, h: e.pay)", opened: "x: h, h: h" },
  "a create given what may be seen": { verdict: "open", doing: "pin", pin: note("cmd.q", "cmd.s"), noteBody: "precondition small: h < x" },

  // A domain service that takes the row.
  "a hidden field from a service on the row": { verdict: gate("Row@.o@<pay"), op: "n := q  pay := Svc@.f(this, 1)  return 1" },
  "a hidden field from a service over the parts": { verdict: gate("Row@.o@<pay"), service: "return e.lines.sum(l => l.q)", op: "for l in lines { l.q := q }  pay := Svc@.f(this, 1)  return 1" },
  "the parts from a service on the row": { verdict: gate("Row@.o@<Part@.sal"), op: "n := q  for l in lines { l.sal := Svc@.f(this, 1) }  return 1" },
  "a write a service decides on": { verdict: gate("Row@.o@<pay"), op: "n := q  if Svc@.f(this, 1) > 5 { pay := 1 }  return 1" },
  "a service that reads the hidden": { verdict: refused, service: "return e.pay + k", op: "n := q  return Svc@.f(this, 1)" },
  "a hidden field from a service on what was stored": { verdict: "open", op: "pay := Svc@.f(this, 1)  n := q  return 1" },

  // An observer's guard decides its body.
  "an observer's guard": { verdict: refused, observer: `observe onUpdate when pay > 4 { ${log} }` },
  "an observer's guard against what is clear": { verdict: refused, observer: `observe onUpdate when pay > n { ${log} }` },
  "an observer's guard, for an event": { verdict: refused, observer: "observe onUpdate when pay > 4 { emit Made@ { tag: tag, x: 1 } }" },
  "an observer's guard on a `secret`": { verdict: refused, observer: `observe onUpdate when tok == "a" { ${log} }`, hidden: ["tok"] },
  "an observer of a delete": { verdict: refused, doing: "delete", gone: `observe onDelete when pay > 4 { ${log} }` },
  "an observer's guard on what may be seen": { verdict: "open", observer: `observe onUpdate when n > 4 { ${log} }` },

  // A value object compared whole.
  "a value object compared": { verdict: refused, opAnswers: "bool", op: "return v == Vs@ { a: 1, s: g }", hidden: ["vs"] },
  "a value object's `equals`": { verdict: refused, opAnswers: "bool", op: "return v.equals(Vs@ { a: 1, s: g })", hidden: ["vs"] },
  "a value object compared after a `let`": { verdict: refused, op: "let k = v  if (k == Vs@ { a: 1, s: g }) { n := 1 }  return 1", hidden: ["vs"] },
  "a value object compared by a handler": { verdict: refused, doing: "handler", go: "if (e.v == Vs@ { a: 1, s: cmd.g }) { e.setN(1) }", hidden: ["vs"] },
  "a value object's member that may be seen": { verdict: "open", opAnswers: "bool", op: "return v.a == q" },

  // One request through several operations.
  "two operations of a handler": { verdict: gate("Go@<Row@.paz"), doing: "handler", go: "e.setN(cmd.q)  e.copyN()" },
  "an operation a handler chooses": { verdict: gate("Go@<Row@.pay"), doing: "handler", go: "if cmd.q > 4 { e.hi() } else { e.lo() }" },
  "an operation a handler chooses by another row": { verdict: gate("Go@<Row@.pay"), doing: "handler", go: "let o = Row@.get(cmd.other)  if o.n > 4 { e.hi() }" },
  "rows a request picks by what it sends": { verdict: gate("Go@<Row@.pay"), doing: "handler", go: "let all = Row@.all(In@(cmd.tag, cmd.q, cmd.g))  for w in all { w.hi() }" },
  "the turn before, of a handler's loop": { verdict: gate("Go@<Row@.paz"), doing: "handler", go: "let all = Row@.all(In@(cmd.tag, 0, cmd.g))  for w in all { e.copyN()  e.setN(cmd.q) }" },
  "a service between two operations": { verdict: gate("Go@<Row@.paz"), doing: "handler", go: "e.setM(cmd.q)  e.setN(Svc@.f(e, 1))  e.copyN()", service: "return e.m + k" },
  "two commands of a workflow": { verdict: gate("Flow@<Row@.paz"), doing: "workflow", flow: `${send("Go")}  send Copy@ { row: row }` },
  "a command a workflow chooses": { verdict: gate("Flow@<Row@.pay"), doing: "workflow", go: "e.hi()", flow: `if q > 4 { ${send("Go")} }` },

  // A read of what the request wrote before it.
  "rows a request brings into a criterion": { verdict: gate("Flow@<Row@.pay"), doing: "workflow", flow: `${send("Go")}  send Back@ { row: row }`, back: "let bs = Row@.all(Big@())  for w in bs { w.hi() }" },
  "rows an earlier loop brings into a criterion": { verdict: gate("Go@<Row@.pay"), doing: "handler", go: "let xs = Row@.all(In@(cmd.tag, 0, \"a\"))  for w in xs { w.setN(cmd.q) }  let bs = Row@.all(Big@())  for b in bs { b.hi() }" },
  "how many rows a request made": { verdict: gate("Flow@<Row@.pay"), doing: "workflow", flow: `${send("Pin")}  send Back@ { row: row }`, back: "let ms = Note@.all(Many@())  if ms.count > 0 { e.hi() }" },
  "whether a request's row is there": { verdict: gate("Flow@<Row@.pay"), doing: "workflow", flow: `${send("Go")}  send Back@ { row: row }`, back: "if let w = Row@.find(Big@()) { e.hi() } else { e.lo() }" },
  "the row a request brings into a criterion": { verdict: gate("Flow@<Row@.pay"), doing: "workflow", flow: `${send("Go")}  send Back@ { row: row }`, back: "if let w = Row@.find(Big@()) { w.hi() }" },
  "the row a request brings into a criterion, held first": { verdict: gate("Flow@<Row@.pay"), doing: "workflow", flow: `${send("Go")}  send Back@ { row: row }`, back: "let b = Row@.find(Big@())  if let w = b { w.hi() }" },
  "the row a request picks by what it sends": { verdict: gate("Go@<Row@.pay"), doing: "handler", go: "if let w = Row@.find(In@(cmd.tag, cmd.q, cmd.g)) { w.hi() }" },
  "the row a request names": { verdict: "open", doing: "handler", go: "let b = Row@.find(cmd.row)  if let w = b { w.hi() }  if let v = Row@.find(cmd.row) { v.copyN() }" },
  "a criterion on what the request leaves alone": { verdict: "open", doing: "workflow", flow: `${send("Go")}  send Back@ { row: row }`, big: "this.m > 5", back: "let bs = Row@.all(Big@())  for w in bs { w.hi() }" },
  "rows read before the request writes": { verdict: "open", doing: "handler", go: "let bs = Row@.all(Big@())  for w in bs { w.hi() }  e.setN(cmd.q)" },

  // A partial update that leaves the hidden field out; `?` marks a gate asked only when it is sent.
  "a partial update": { verdict: gate("Row@.update<paz?"), doing: "update" },
  "a partial update that writes the field too": { verdict: gate("Row@.update<paz"), doing: "update", update: "paz := n" },
  "a partial update that writes it by a call": { verdict: gate("Row@.update<paz"), doing: "update", update: "copyN()" },
  "a partial update after another write": { verdict: gate("Row@.update<paz?", "Go@<Row@.pay"), doing: "handler", update: "operation update(n: int, paz: int) { patch(n, paz)  pay := m }", go: "e.setM(cmd.q)  e.update(cmd.s, cmd.s)" },

  "a field a partial update leaves out, copied": { verdict: refused, doing: "update", update: "n := paz", hidden: ["paz"] },
  "a field a partial update leaves out, in its rule": { verdict: refused, doing: "update", update: "precondition paz > n", hidden: ["paz"] },
  "a field a partial update leaves out, in its gate": { verdict: refused, doing: "update", updateGate: "requires paz > n", hidden: ["paz"] },
  "a field a partial update leaves out, in an event": { verdict: refused, doing: "update", update: "emit Ev@ { row: id, tag: tag, x: paz, h: 1 }", hidden: ["paz"] },
  "a field a partial update leaves out, given on": { verdict: refused, doing: "update", update: "let k = paz + 1  setM(k)", hidden: ["paz"] },
  "a field a partial update leaves out, in an event's hidden field": { verdict: gate("Row@.update<paz?"), doing: "update", update: "emit Ev@ { row: id, tag: tag, x: n, h: paz }", hidden: ["paz"] },

  // References and keys.
  "a reference a request sends, copied": { verdict: gate("Go@<Row@.boss"), doing: "handler", go: "e.setNear(cmd.other)  e.copyNear()" },
  "a hidden reference compared": { verdict: refused, doing: "handler", go: "if e.boss == cmd.other { e.setN(1) }", hidden: ["boss"] },
  "a key with a hidden member": { verdict: refused, unique: "unique (tag, m, pay)", op: "m := 3  return 1" },
  "operations that write what they did": { verdict: "open", doing: "handler", go: "e.copyN()  e.setN(cmd.q)" },
  "an operation the row itself chooses": { verdict: "open", doing: "handler", go: "if e.n > 4 { e.hi() }" },
  "a constant a handler writes": { verdict: "open", doing: "handler", go: "e.hi()" },

  // What a save writes.
  "a stamp from what the call wrote": { verdict: gate("Row@.setN<sth", "Row@.o@<sth"), stamp: "stamp onUpdate { sth := n }" },
  "a stamp from what is hidden": { verdict: refused, stamp: "stamp onUpdate { st := pay }" },
  "a stamp from what was there": { verdict: gate("Row@.setN<sth"), op: "m := q  return 1", stamp: "stamp onUpdate { sth := n }" },

  // The rest of what a request reaches.
  "a fold of a hidden event field": { verdict: refused, op: "emit Ev@ { row: id, tag: tag, x: q, h: pay }  return 1", foldX: "x := e.h" },
  "an event field": { verdict: refused, op: "emit Ev@ { row: id, tag: tag, x: pay, h: 1 }  return 1" },
  "an event with its hidden field": { verdict: "open", op: "emit Ev@ { row: id, tag: tag, x: q, h: pay }  return 1" },
  "an event a hidden value decides on": { verdict: refused, op: "if pay > 4 { emit Ev@ { row: id, tag: tag, x: 1, h: pay } }  return 1" },
  "a stream's operation": { verdict: refused, doing: "stream-operation", streamOp: "emit Op@ { ac: id, tag: tag, x: h, h: h }", hidden: ["h"] },
  "a query's answer": { verdict: refused, doing: "query", find: "let e = Row@.get(q.row)  return e.pay > q.q ? 1 : 0" },
};

export const requestShapes = (first = 0) =>
  Object.entries(REQUEST_SHAPES).map(([name, { verdict, ...fixed }], k) => {
    const doing = fixed.doing ?? "operation";
    const group = requestGroup(first + k, 900 + k, { ...fixed, doing });
    const at = (text) => text.replaceAll("@", `${first + k}x`);
    return { ...group, name, verdict: Array.isArray(verdict) ? verdict.map(at) : verdict };
  });

/** One random group; every third has the texts of a shape in it, and random ones around. */
export function anyRequest(i, seed) {
  if (i % 3 !== 0) return requestGroup(i, seed);
  const shapes = Object.values(REQUEST_SHAPES);
  const { verdict: _, ...fixed } = shapes[Math.floor(i / 3) % shapes.length];
  return requestGroup(i, seed, { doing: "operation", ...fixed, loose: true });
}
