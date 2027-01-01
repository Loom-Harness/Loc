// Random requests over a model of their own: what `bodies.mjs` never writes.  Each group
// declares a row with hidden fields and everything around it, and one request runs through
// some of it: an operation, a handler, a workflow that sends commands, a query.  On the way
// stand `create` bodies, a domain service that takes the row, observers, stamps, events with
// their folds, projections, criteria, a row rule, an event-sourced aggregate, value objects
// compared whole and `secret` fields; a group's rows are stored as tables or as documents.
//
// A group writes the texts of these at random, and most of them quiet, so a request that
// is accepted passes through several.  Seeded like `bodies.mjs`.

import { HR, rng } from "./bodies.mjs";

/** What each kind writes, so a run can say that all of them were tried. */
export const REQUEST_KINDS = [
  "operation", "handler", "workflow", "query", "open-stream", "stream-operation", "delete",
  "create-body", "create-gate", "create-emit", "service", "observer-guard", "observer-body", "stamp", "event",
  "fold", "view-where", "view-select", "view-group", "criterion", "row-rule", "whole-value",
  "secret", "document", "loop", "branch", "chain", "second-row", "sort", "early-return",
  "read-back", "count-back", "if-let", "found-row", "match", "reference", "update",
];

const MASK = `mask unless ${HR}`;

/** One group: its declarations, its routes, the request a run sends, and what to look at.
 *  With `fixed`, the texts it names stand where they say and everything else is quiet
 *  (`request-shapes.mjs`), or random too where it is `loose`. */
export function requestGroup(i, seed, fixed) {
  const quiet = fixed !== undefined && !fixed.loose;
  /** The text `fixed` names, the usual quiet one, or undefined for a random one. */
  const said = (name, usual) => (fixed?.[name] ?? (quiet ? usual : undefined))?.replaceAll("@", `${i}x`);
  const slot = (name, usual, random) => said(name, usual) ?? random();
  const next = rng(seed ^ 0x2f6b1a77);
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
  const fresh = (p) => `${p}${"abcdefghijklmnopqrstuvwxyz"[names % 26]}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(names++ / 26)]}`;
  const N = (name) => `${name}${i}x`;
  // How much of the hidden the group reads: one that reads a little is accepted more often.
  let hides = pick([0.02, 0.05, 0.05, 0.5]);
  let secrets = pick([0, 0.1, 0.5]);
  const small = () => String(int(10));

  /** An expression.  `at.rows` are the rows in reach, each with what stands before a member
   *  and what names the row whole; `ints` and `strs` the names in scope. */
  const member = (at) => {
    const { p, self } = pick(at.rows);
    return weighted([
      [5, () => `${p}${pick(["n", "m", "n", "m", "st"])}`],
      [4 * hides, () => `${p}${pick(["pay", "paz"])}`],
      [0.7, () => `${p}${pick(["dn", "v.a"])}`],
      [0.5 * hides, () => `${p}dpay`],
      [0.5, () => `${p}fn(${small()})`],
      [0.6, () => `${p}lines.sum(l => l.${pick(["q", "big", next() < hides ? "sal" : "q"])})`],
      ...(self && at.service !== false ? [[1.2, () => kind("service", `${N("Svc")}.f(${self}, ${leaf(at)})`)]] : []),
    ]);
  };
  const leaf = (at) =>
    weighted([
      [2, small],
      ...(at.ints.length > 0 ? [[4, () => pick(at.ints)]] : []),
      ...(at.rows.length > 0 ? [[at.service === undefined ? 4 : 3, () => member({ ...at, service: at.nested ? false : at.service, nested: true })]] : []),
    ]);
  const text = (at) => (at.strs.length > 0 && chance(0.8) ? pick(at.strs) : `"${pick(["a", "b"])}"`);
  const num = (at) =>
    weighted([
      [5, () => leaf(at)],
      [1.5, () => `(${leaf(at)} ${pick(["+", "-"])} ${leaf(at)})`],
      [1.5, () => `(${cond(at)} ? ${leaf(at)} : ${leaf(at)})`],
      [0.5, () => kind("match", `(match { ${cond(at)} => ${leaf(at)}, else => ${leaf(at)} })`)],
    ]);
  const cond = (at) =>
    weighted([
      [6, () => `${leaf(at)} ${pick([">", "<", "=="])} ${leaf(at)}`],
      [0.6, () => `(${leaf(at)} > ${leaf(at)} ${pick(["and", "or"])} ${leaf(at)} < ${leaf(at)})`],
      ...(at.rows.length > 0 && at.ids
        ? [[0.6, () => kind("reference", `${pick(at.rows).p}${chance(hides) ? "boss" : "near"} == ${at.ids}`)]]
        : []),
      ...(at.rows.length > 0 && secrets > 0
        ? [
            [1.2 * secrets, () => kind("secret", `${pick(at.rows).p}tok == ${text(at)}`)],
            [1.2 * secrets, () => {
              const { p } = pick(at.rows);
              const other = `${N("Vs")} { a: 1, s: ${text(at)} }`;
              return kind("whole-value", pick([`${p}v == ${other}`, `${p}v.equals(${other})`, `${p}v != ${other}`]));
            }],
          ]
        : []),
    ]);

  /** `name`, a hidden one, as often as the group reads the hidden. */
  const seldom = (...name) => (chance(hides * 2) ? name : []);
  /** What a read may ask of one row: a column against a value. */
  const where = (p, values, guess) =>
    weighted([
      [3, () => `${p}${pick(["n", "m", "v.a"])} ${pick([">", "<", "=="])} ${pick(values)}`],
      [2 * hides, () => `${p}${pick(["pay", "paz"])} ${pick([">", "<"])} ${pick(values)}`],
      ...(guess && secrets > 0 ? [[secrets, () => kind("secret", `${p}tok == ${guess}`)]] : []),
    ]);

  const self = { rows: [{ p: "", self: "this" }] };
  const document = quiet ? fixed.document === true : chance(0.2);
  if (document) used.add("document");

  // What stands around the request is quiet more often than the request itself.
  const loud = { hides, secrets };
  if (chance(0.7)) [hides, secrets] = [hides / 10, 0];

  // ── Around the row ─────────────────────────────────────────────────────────

  const service = slot("service", "return e.n + k", () => chance(0.5)
    ? `return ${num({ rows: [{ p: "e." }], ints: ["k"], strs: [], service: false })}`
    : "return e.n + k");
  const stamp = slot("stamp", "", () => chance(0.35)
    ? kind("stamp", `stamp onUpdate { ${pick(["st", "st", "sth"])} := ${num({ ...self, ints: [], strs: [] })} }`)
    : "");
  const watched = { rows: [{ p: "", self: "this" }, { p: "persisted." }], ints: [], strs: [], service: false };
  const observer = slot("observer", "", () => chance(0.4)
    ? `observe onUpdate ${chance(0.8) ? kind("observer-guard", `when (${cond(watched)})`) : ""} { ${kind(
        "observer-body",
        chance(0.7)
          ? `${N("Log")}.create(tag: tag, x: ${num(watched)})`
          : `emit ${N("Ev")} { row: id, tag: tag, x: ${num(watched)}, h: pay }`,
      )} }`
    : "");
  const gone = slot("gone", "", () => chance(0.15) ? `observe onDelete when (${cond({ ...watched, rows: watched.rows.slice(0, 1) })}) { ${N("Log")}.create(tag: tag, x: 1) }` : "");

  const reads = chance(0.4);
  const given = { rows: [], ints: ["x", "x", ...(reads ? ["h"] : [])], strs: ["c"] };
  const own = { rows: [], ints: ["x", "this.x", ...(reads ? ["h", "this.h"] : [])], strs: ["c"] };
  const guessed = (at) => (secrets > 0 && chance(0.4) ? `c == "${pick(["a", "b"])}"` : cond(at));
  const noteBody = said("noteBody", "") !== undefined ? [said("noteBody", "")] : Array.from({ length: pick([0, 1, 1, 2]) }, () =>
    weighted([
      [2, () => `precondition ${pick(["", `r${fresh("c")}: `])}${guessed(pick([given, own]))}`],
      [1, () => `let ${fresh("k")} = ${N("Pos")} { a: ${leaf(given)} }`],
      [1, () => `let ${fresh("k")} = ${num(given)}`],
      [1, () => kind("create-emit", `emit ${N("Made")} { tag: tag, x: ${leaf(given)} }`)],
    ]),
  );
  if (noteBody.length > 0) used.add("create-body");
  const noteGate = slot("noteGate", "", () => (chance(0.15) ? kind("create-gate", `requires (${cond(given)})`) : ""));

  const folded = { rows: [], ints: ["e.x", "x", ...seldom("e.h")], strs: [] };
  const foldX = slot("foldX", "x := x + e.x", () => weighted([
    [3, () => "x := x + e.x"],
    [2, () => `x := ${num(folded)}`],
    [1, () => `let k = ${num(folded)}  x := k`],
  ]));
  used.add("fold");

  const viewRow = { rows: [{ p: "r." }], ints: [], strs: [], service: false };
  const projections = document
    ? ""
    : `projection ${N("View")} { tag: string  t: int
      from ${N("Row")} as r
      ${slot("viewWhere", "", () => (chance(0.6) ? kind("view-where", `where ${where("r.", [small()])}`) : ""))}
      select tag = r.tag, t = ${slot("viewSelect", "r.n", () => kind("view-select", num(viewRow)))} }
    projection ${N("Sum")} { tag: string  t: int  c: int
      from ${N("Row")} as r
      group by ${kind("view-group", "r.tag")}
      select tag = r.tag, t = sum(r.${slot("viewSum", "n", () => pick(["n", "m", chance(hides) ? "pay" : "n"]))}), c = count() }`;

  const criterion = `criterion ${N("In")}(t: string, k: int, g: string) of ${N("Row")} = tag == t and ${slot("criterion", "this.n > k", () => kind("criterion", where("this.", ["k", small()], "g")))}`;
  const rule = !quiet && chance(0.12) && !document
    ? kind("row-rule", `policy { allow local on ${N("Row")} as r where currentUser.role == hr or ${where("r.", [small()])} }`)
    : "";
  // What these ask of a row, a request may have written earlier: they take nothing it sends,
  // the tag of its world included, so the rows of one world are `live` at a time.
  const big = `criterion ${N("Big")}() of ${N("Row")} = live == 1 and ${slot("big", "this.n > 5", () => kind("criterion", where("this.", ["5", small()])))}
    criterion ${N("Many")}() of ${N("Note")} = x > 5`;
  const sort = slot("sort", "n", () => kind("sort", pick(["n", "m", "n desc", chance(hides) ? "pay" : "tag"])));

  ({ hides, secrets } = loud);

  // ── What a request runs ────────────────────────────────────────────────────

  /** A call of one of the row's fixed operations, or of the group's own. */
  const act = (e, at) =>
    weighted([
      [2, () => `${e}.setN(${num(at)})`],
      [1, () => `${e}.setM(${num(at)})`],
      [1.5, () => kind("chain", `${e}.copyN()`)],
      [1, () => `${e}.hi()`],
      [0.7, () => `${e}.lo()`],
      [1, () => `${e}.tell(${num(at)})`],
      [1.5, () => `${e}.${N("o")}(${num(at)}, ${num(at)}, ${text(at)})`],
      [0.5, () => `${e}.setPay(${num(at)})`],
      ...(at.ids ? [[0.8, () => kind("reference", `${e}.${pick([`setNear(${at.ids})`, `setBoss(${at.ids})`, "copyNear()", "copyNear()"])}`)]] : []),
    ]);
  const params = "q: int  s: int  g: string  tag: string";
  const cmd = { ints: ["cmd.q", "cmd.s", "cmd.q", "cmd.s"], strs: ["cmd.g", "cmd.g"], ids: "cmd.other" };

  /** A handler that changes the row `cmd.row`. */
  const rowHandler = (name, answers) => {
    let at = { rows: [{ p: "e.", self: "e" }], ...cmd };
    const pre = [`let e = ${N("Row")}.get(cmd.row)`];
    if (chance(0.25)) {
      pre.push(kind("second-row", `let o = ${N("Row")}.get(cmd.other)`));
      at = { ...at, rows: [...at.rows, { p: "o.", self: "o" }] };
    }
    const block = (count, deep) => {
      const out = [];
      for (let c = 0; c < count; c++)
        out.push(
          weighted([
            [4, () => act("e", at)],
            [1.5, () => {
              const x = fresh("y");
              const s = `let ${x} = ${num(at)}`;
              if (deep === 0) at = { ...at, ints: [...at.ints, x, x] };
              return s;
            }],
            [0.8, () => `precondition ${cond(at)}`],
            ...(deep < 1
              ? [
                  [2, () => {
                    const c0 = cond(at);
                    return kind("branch", `if (${c0}) { ${block(1, 1)} }${chance(0.4) ? ` else { ${block(1, 1)} }` : ""}`);
                  }],
                  [0.9, () => kind("read-back", `let ${fresh("r")} = ${N("Row")}.all(${N("Big")}())  for w in ${lastName()} { ${act("w", at)} }`)],
                  [0.5, () => kind("count-back", `let ${fresh("r")} = ${N("Note")}.all(${N("Many")}())  if ${lastName()}.count > ${pick(["0", "1"])} { ${act("e", at)} }`)],
                  [0.6, () => kind("if-let", `if let ${fresh("r")} = ${N("Row")}.find(${pick([`${N("Big")}()`, `${N("In")}(cmd.tag, ${leaf(at)}, "a")`])}) { ${act("e", at)} } else { ${act("e", at)} }`)],
                  [0.6, () => {
                    const w = fresh("r");
                    const by = pick([`${N("Big")}()`, `${N("In")}(cmd.tag, ${leaf(at)}, "a")`, "cmd.row"]);
                    return kind("found-row", chance(0.7)
                      ? `if let ${w} = ${N("Row")}.find(${by}) { ${act(w, at)} }`
                      : `let ${w}o = ${N("Row")}.find(${by})  if let ${w} = ${w}o { ${act(w, at)} }`);
                  }],
                  [0.7, () => kind("loop", `let ${names > 0 ? "" : ""}all${fresh("r")} = ${N("Row")}.all(${N("In")}(cmd.tag, ${leaf(at)}, cmd.g))  for w in all${lastName()} { ${act("w", { ...at, rows: [...at.rows, { p: "w.", self: "w" }] })} }`)],
                ]
              : []),
          ]),
        );
      return out.join("\n");
    };
    const lastName = () => {
      const k = names - 1;
      return `r${"abcdefghijklmnopqrstuvwxyz"[k % 26]}${"abcdefghijklmnopqrstuvwxyz"[Math.floor(k / 26)]}`;
    };
    const go = said("go", "e.setN(cmd.q)");
    const body = go === undefined ? block(1 + int(3), 0) : "";
    if (go !== undefined) pre.splice(1, 9, go);
    return `command ${N(name)} { row: ${N("Row")} id  other: ${N("Row")} id  ${params} }
    commandHandler ${N(name)}(cmd: ${N(name)})${answers ? ": int" : ""} { ${pre.join("\n")}\n${body}\n${answers ? `return ${num(at)}` : ""} }`;
  };

  /** A handler that makes a note or a stream from the row. */
  const makes = (name, agg, extra) => {
    const at = { rows: [{ p: "e.", self: "e" }], ...cmd };
    const hidden = chance(0.6) ? pick(["e.pay", "e.paz", "e.dpay"]) : num(at);
    const secret = secrets > 0 && chance(0.6) ? "e.tok" : text(at);
    const usual = `let z = ${N(agg)}.create(tag: cmd.tag, x: cmd.q, h: cmd.s${extra ? ", c: cmd.g" : ""})`;
    const make = slot(name === "Pin" ? "pin" : "open", usual, () => `let z = ${N(agg)}.create(tag: cmd.tag, x: ${num(at)}, h: ${hidden}${extra ? `, c: ${secret}` : ""})`);
    return `command ${N(name)} { row: ${N("Row")} id  other: ${N("Row")} id  ${params} }
    commandHandler ${N(name)}(cmd: ${N(name)}) { let e = ${N("Row")}.get(cmd.row)
      ${!quiet && chance(0.25) ? `if (${cond(at)}) { ${make} }` : make} }`;
  };

  const flow = () => {
    const at = { rows: [{ p: "e.", self: "e" }], ints: ["q", "s", "q", "s"], strs: ["g"] };
    const send = () => chance(0.3) ? `send ${N(pick(["Copy", "Back"]))} { row: row }` : `send ${N(pick(["Go", "Go", "Pin"]))} { row: row, other: other, q: ${num(at)}, s: ${num(at)}, g: g, tag: tag }`;
    const steps = Array.from({ length: 1 + int(3) }, () =>
      chance(0.3) ? kind("branch", `if (${cond(at)}) { ${send()} }${chance(0.3) ? ` else { ${send()} }` : ""}`) : send(),
    );
    return `workflow ${N("Flow")} { create(row: ${N("Row")} id, other: ${N("Row")} id, q: int, s: int, g: string, tag: string) {
      let e = ${N("Row")}.get(row)
      ${slot("flow", `send ${N("Go")} { row: row, other: other, q: q, s: s, g: g, tag: tag }`, () => steps.join("\n      "))} } }`;
  };

  const op = () => {
    let at = { ...self, ints: ["q", "s", "q", "s"], strs: ["g"] };
    const write = () =>
      weighted([
        [4, () => `${pick(["n", "m", "n", "pay", "paz"])} := ${num(at)}`],
        [1, () => `for l in lines { l.${pick(["q", "sal"])} := ${num({ ...at, ints: [...at.ints, "l.q", "l.big"] })} }`],
        [2, () => `emit ${N("Ev")} { row: id, tag: tag, x: ${num(at)}, h: ${num(at)} }`],
        [0.6, () => `precondition ${cond(at)}`],
        [0.7, () => `if (${cond(at)}) { ${pick(["n", "m", "pay", "paz"])} := ${num(at)} }`],
        [0.5, () => kind("early-return", `if (${cond(at)}) { return 1 }`)],
        [1, () => {
          const x = fresh("y");
          const s = `let ${x} = ${num(at)}`;
          at = { ...at, ints: [...at.ints, x] };
          return s;
        }],
      ]);
    const whole = said("op", "n := q  return 1");
    if (whole !== undefined) {
      return `operation ${N("o")}(q: int, s: int, g: string): ${fixed.opAnswers ?? "int"} { ${whole} }`;
    }
    const body = Array.from({ length: 1 + int(3) }, write).join("\n");
    if (/emit/.test(body)) used.add("event");
    return `operation ${N("o")}(q: int, s: int, g: string): int { ${body}\nreturn ${num(at)} }`;
  };

  const streamed = { rows: [], ints: ["x", ...seldom("h")], strs: [] };
  const plain = "x: x, h: h";
  const opened = slot("opened", plain, () => (chance(0.7) ? plain : `x: ${num(streamed)}, h: h`));
  const streamOp = `operation add(q: int, s: int) { ${slot("streamOp", `emit ${N("Op")} { ac: id, tag: tag, x: q, h: h }`, () => `${pick(["", `precondition ${cond({ rows: [], ints: ["q", "s", "x", ...seldom("h")], strs: [] })}`])} emit ${N("Op")} { ac: id, tag: tag, x: ${num({ rows: [], ints: ["q", "s", "x"], strs: [] })}, h: ${pick(["h", "h", num({ rows: [], ints: ["q", "x"], strs: [] })])} }`)} }`;
  const streamFold = slot("streamFold", "x := e.x  h := e.h", () => pick(["x := e.x  h := e.h", "h := e.h  x := e.x", `x := ${num({ rows: [], ints: ["e.x", "x", ...seldom("e.h")], strs: [] })}  h := e.h`, ...seldom("x := e.x  h := e.x")]));

  const answersOf = fixed?.find ? { type: "int", body: slot("find") } : weighted([
    [quiet ? 1e9 : 2, () => ({ type: `${N("Row")} paged`, body: `let r = ${N("Row")}.all(${N("In")}(q.tag, q.q, q.g), sort: [${sort}])  return r` })],
    [1, () => ({ type: "int", body: `let e = ${N("Row")}.get(q.row)  return ${num({ rows: [{ p: "e.", self: "e" }], ints: ["q.q", "q.s"], strs: ["q.g"] })}` })],
  ]);

  // ── The request ────────────────────────────────────────────────────────────

  const doing = fixed?.doing ?? weighted([
    [3, () => "operation"],
    [4, () => "handler"],
    [2.5, () => "workflow"],
    [2, () => "pin"],
    [1, () => "query"],
    [1, () => "open-stream"],
    [1, () => "stream-operation"],
    [0.6, () => "delete"],
    [0.8, () => "update"],
  ]);
  // A partial update: what it writes beside its `patch(…)` it writes whatever was sent, and
  // `paz`, which no request sends, holds what is stored.
  const left = { ...self, ints: ["n", "paz"], strs: [] };
  const update = doing === "update"
    ? `operation update(n: int, paz: int) ${slot("updateGate", "", () => (chance(0.1) ? `requires (${cond(left)})` : ""))} { patch(n, paz)  ${slot("update", "", () => pick(["", "copyN()", "m := n", `paz := ${num({ ...self, ints: ["n"], strs: [] })}`, `if (${cond({ ...self, ints: ["n"], strs: [] })}) { hi() }`,
        `m := ${num(left)}`, `precondition ${cond(left)}`, `if (${cond(left)}) { m := 1 }`,
        `let k = ${num(left)}  setM(k)`, `emit ${N("Ev")} { row: id, tag: tag, x: ${num(left)}, h: ${num(left)} }`]))} }`
    : slot("update", "", () => "");
  used.add(doing === "pin" ? "handler" : doing);
  const sent = { row: "$row", other: "$other", q: "$q", s: "$s", g: "$g", tag: "$tag" };
  const { q, s, g } = sent;
  const call = {
    operation: { method: "POST", path: `/${N("row")}/$row/${N("o")}`, body: { q, s, g } },
    handler: { method: "POST", path: `/${N("go")}`, body: sent },
    workflow: { method: "POST", path: `/workflows/${N("flow")}`, body: sent },
    pin: { method: "POST", path: `/${N("pin")}`, body: sent },
    query: { method: "GET", path: `/${N("find")}?row=$row&tag=$tag&q=$q&s=$s&g=$g&page=1&pageSize=2` },
    "open-stream": { method: "POST", path: `/${N("open")}`, body: sent },
    "stream-operation": { method: "POST", path: `/${N("acc")}/$acc/add`, body: { q, s } },
    update: { method: "POST", path: `/${N("row")}/$row/update`, body: { n: q } },
    delete: { method: "DELETE", path: `/${N("row")}/$row` },
  }[doing];

  // A field a stamp sets is `stamped`, and takes its first value from a stamp too.
  const st = stamp.includes("{ st ")
    ? "stamped st: int  stamp onCreate { st := 0 }"
    : "st: int = 0";
  const body = `
  context ${N("C")} has handlers {
    policy { read AuditEntry requires ${HR} }
    valueObject ${N("Vs")} { a: int  secret s: string }
    valueObject ${N("Pos")} { a: int  invariant a > 3 }
    event ${N("Ev")} { row: ${N("Row")} id  tag: string  x: int  h: int ${MASK} }
    event ${N("Made")} { tag: string  x: int }
    channel ${N("Live")} { carries: [${N("Ev")}, ${N("Made")}]  delivery: broadcast  retention: ephemeral }
    aggregate ${N("Row")} is changeAudited, optimisticallyConcurrent {
      tag: string  n: int  m: int  ${st}  live: int = 0  tied: int = 0  ${stamp.includes("{ sth") ? "stamped " : ""}sth: int? ${MASK}
      near: ${N("Row")} id?  boss: ${N("Row")} id? ${MASK}
      pay: int ${MASK}  paz: int ${MASK}
      secret tok: string  v: ${N("Vs")}
      contains lines: ${N("Part")}[]
      entity ${N("Part")} { q: int  sal: int ${MASK}  derived big: int = q * 2 }
      derived dn: int = n + 1
      derived dpay: int = pay + 1
      function fn(k: int): int = n + k
      create(tag: string, n: int, m: int, pay: int, paz: int, tok: string, v: ${N("Vs")}) requires ${HR} { }
      destroy { }
      operation fill(q: int, s: int) requires ${HR} { lines += ${N("Part")} { q: q, sal: s } }
      operation setN(k: int) { n := k }
      operation setM(k: int) { m := k }
      operation copyN() { paz := n }
      operation tie(b: ${N("Row")} id?) requires ${HR} { boss := b  tied := tied + 1 }
      operation turn(k: int) requires ${HR} { live := k }
      operation setNear(b: ${N("Row")} id) { near := b }
      operation setBoss(b: ${N("Row")} id) { boss := b }
      operation copyNear() { boss := near }
      operation hi() { pay := 9 }
      operation lo() { pay := 1 }
      operation setPay(k: int) { pay := k }
      operation tell(k: int) { emit ${N("Ev")} { row: id, tag: tag, x: k, h: pay } }
      ${op()}
      ${update}
      ${said("unique", "") ?? ""}
      ${stamp}
      ${observer}
      ${gone}
    }
    aggregate ${N("Log")} is appendOnly, optimisticallyConcurrent { tag: string  x: int  create(tag: string, x: int) { } }
    aggregate ${N("Note")} is optimisticallyConcurrent {
      tag: string  x: int  h: int ${MASK}  secret c: string
      create(tag: string, x: int, h: int, c: string) ${noteGate} { ${noteBody.join("\n")} }
      destroy requires ${HR} { }
    }
    domainService ${N("Svc")} { operation f(e: ${N("Row")}, k: int): int { ${service} } }
    ${rule ? "" : `projection ${N("Fold")} key: row { row: ${N("Row")} id  tag: string  x: int  h: int ${MASK}
      on(e: ${N("Ev")}) { tag := e.tag  ${foldX}  h := e.h } }`}
    ${projections}
    ${criterion}
    ${big}
    ${rule}
    query ${N("Find")} { row: ${N("Row")} id  ${params} }
    queryHandler ${N("Find")}(q: ${N("Find")}): ${answersOf.type} { ${answersOf.body} }
    ${rowHandler("Go", fixed?.go === undefined && !quiet && doing === "handler" && chance(0.6))}
    command ${N("Copy")} { row: ${N("Row")} id }
    commandHandler ${N("Copy")}(cmd: ${N("Copy")}) { let e = ${N("Row")}.get(cmd.row)  e.copyN() }
    command ${N("Back")} { row: ${N("Row")} id }
    commandHandler ${N("Back")}(cmd: ${N("Back")}) { let e = ${N("Row")}.get(cmd.row)  ${slot("back", "e.hi()", () => pick([
      `let bs = ${N("Row")}.all(${N("Big")}())  for w in bs { w.${pick(["hi", "copyN"])}() }`,
      `let ms = ${N("Note")}.all(${N("Many")}())  if ms.count > ${pick(["0", "1"])} { e.hi() }`,
      `if let w = ${N("Row")}.find(${N("Big")}()) { e.hi() } else { e.lo() }`,
      `if let w = ${N("Row")}.find(${N("Big")}()) { w.${pick(["hi", "copyN"])}() }`,
    ]))} }
    ${makes("Pin", "Note", true)}
    ${flow()}
    event ${N("Op")} { ac: ${N("Acc")} id  tag: string  x: int  h: int ${!quiet && chance(hides / 4) ? "" : MASK} }
    aggregate ${N("Acc")} persistedAs: eventLog { tag: string  x: int = 0  h: int ${MASK}
      create(tag: string, x: int, h: int) { emit ${N("Op")} { ac: id, tag: tag, ${opened} } }
      ${streamOp}
      apply(e: ${N("Op")}) { tag := e.tag  ${streamFold} } }
    ${makes("Open", "Acc", false)}
  }`;
  const routes = `route POST "/${N("go")}" send ${N("C")}.${N("Go")}  route POST "/${N("pin")}" send ${N("C")}.${N("Pin")}
    route POST "/${N("open")}" send ${N("C")}.${N("Open")}  route GET "/${N("find")}" send ${N("C")}.${N("Find")}`;
  const lists = [N("row"), N("log"), N("note"), N("acc"), ...(rule ? [] : [`projections/${N("fold")}`]),
    ...(document ? [] : [`projections/${N("view")}`, `projections/${N("sum")}`])];
  const mine = `${doing} ${body}`;
  return {
    i, seed, text: body, routes, call, lists, document, kinds: [...used],
    row: N("row"), acc: N("acc"), key: fixed?.unique !== undefined,
    note: N("note"), turns: /\b(Big|Many)\d+x\(\)(?! of)/.test(body),
    find: answersOf.type.endsWith("paged") ? `/${N("find")}?row=$row&tag=$tag&q=1&s=1&g=a&page=$page&pageSize=1` : undefined,
    // What whoever opens a stream sends is theirs to tell: only a create that puts it nowhere
    // else hides it.
    hidden: quiet ? (fixed.hidden ?? ["pay"]) : ["pay", "paz", "sal", "boss", ...(opened === plain ? ["h"] : []), ...(/tok|\bv(\.equals| [!=]= )/.test(mine) ? ["tok", "vs"] : [])],
  };
}

/** The model `groups` stand in, a context each. */
export function requestModel(groups) {
  const stores = groups.map(({ i, document }) => `
  resource st${i}x { for: C${i}x, kind: state, use: pg${document ? `, shape: { Row${i}x: document, Note${i}x: document }` : ""} }
  resource el${i}x { for: C${i}x, kind: eventLog, use: pg }`);
  const id = 'id: "00000000-0000-0000-0000-00000000000';
  const read = `A.getRow${groups[0].i}xById(${id}1")`;
  return `system Requests {
  roles { hr staff }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain D {
//#groups
${groups.map((g) => `//#${g.i}\n${g.text}`).join("\n")}
//#end
  }
  api A has routes(of: D) {
    ${groups.map((g) => g.routes).join("\n    ")}
  }
  storage pg { type: postgres }${stores.join("")}
  deployable d {
    platform: node  contexts: [${groups.map((g) => `C${g.i}x`).join(", ")}]
    resources: [${groups.map((g) => `st${g.i}x, el${g.i}x`).join(", ")}]
    serves: A  port: 4000  auth: required
  }
  test e2e "seed" against d {
    as { ${id}1", role: "hr" }
    let h = ${read}
    as { ${id}2", role: "staff" }
    let t = ${read}
  }
}`;
}
