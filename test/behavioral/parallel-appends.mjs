// Requests that change one row at once, booted on a real Postgres with each node persistence
// adapter and two processes on one database (PGlite has one connection, so its requests never
// overlap).  `is optimisticallyConcurrent` is the one mechanism against lost changes, so each
// case runs on aggregates with it and on aggregates without.
//
// With it (`Row`, `Fold`, `Paper`, each stored another way: with rows of their own below the
// root, folded into it, and as one document) a write expects the version its row was loaded at.
// What a request answered with success is stored, and one that lost the race answers 409.  The
// aggregates of a context that `is optimisticallyConcurrent` are held to the same.
//
//   appends    a part, a value object, a scalar and a reference added by many at once
//   parts      two requests change two parts, or one part
//   removes    parts are added while others are removed
//   nested     a part of a part is added by many at once
//   rule       an invariant over the parts and a plain field holds while both change
//   decided    an operation, a handler, a workflow or a delete that decided by the parts loses
//              to a part added since
//   told       a listener that loses the race is delivered again
//   plain      a plain field changes beside a part, or alone, on a row with parts and on one
//              without: held to the same
//   listed     rows a handler found by a query, not by id, are held to the same
//   workflow   a workflow and a listener append while requests do
//   beside     a save precondition and the version are both asked; `If-Match` is read
//
// Without it the last save wins, and nobody is refused:
//
//   kept       parts, parts of parts and references added at once are all stored: a save writes
//              the parts its request changed
//   last       a field, a list of value objects, and a part an owner holds one of are as the
//              last save left them; none of them is mixed or stored twice
//
//   DATABASE_URL=… node parallel-appends.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { pathToFileURL } from "node:url";
import pg from "pg";
import { booted, idOf, query } from "./keyed-isolation.mjs";

const SHAPES = { Row: "relational", Fold: "embedded", Paper: "document" };

const aggregate = (name) => `
      aggregate ${name} is optimisticallyConcurrent, has crud {
        title: string
        notes: Note[]
        tags: string[]
        peers: Peer id[]
        contains targets: ${name}Target[]
        entity ${name}Target { label: string  hits: int = 0  contains marks: ${name}Mark[] }
        entity ${name}Mark { text: string }
        capacity: int = 99
        total: int = 0
        limit: int = 9999
        closed: bool = false
        invariant within: total <= limit
        invariant roomy: targets.count <= capacity
        create(title: string) { title := title }
        operation add(label: string) { targets += ${name}Target { label: label } }
        operation edit(target: ${name}Target id, label: string) { let t = targets.get(target)  t.label := label }
        operation hit(target: ${name}Target id) { let t = targets.get(target)  t.hits += 1 }
        operation mark(target: ${name}Target id, text: string) { let t = targets.get(target)  t.marks += ${name}Mark { text: text } }
        operation shrink(to: int) { capacity := to }
        operation sell(qty: int) { precondition open: not closed  targets += ${name}Target { label: "s", hits: qty }  total := total + qty }
        operation raise(limit: int) { this.limit := limit }
        operation nothing() { emit ${name}Poked { row: id } }
        operation surcharge(n: int) { total := total + n }
        operation closeTotal() { precondition unpaid: total == 0  closed := true }
        operation greet(peer: Peer id) { precondition open: not closed  peers += peer }
        operation recount() { total := targets.sum(t => t.hits) }
        operation close() { precondition empty: targets.count == 0  closed := true }
        operation seal() { closed := true }
        destroy requires targets.count == 0 { }
        operation drop(label: string) { targets := targets.where(t => t.label != label) }
        operation note(text: string) { notes += Note { text: text } }
        operation tag(text: string) { tags += text }
        operation link(peer: Peer id) { peers += peer }
        operation rename(title: string) { title := title }
        operation ping(label: string) { emit ${name}Pinged { row: id, label: label } }
      }
      event ${name}Poked { row: ${name} id }
      command Finish${name} { row: ${name} id }
      commandHandler Finish${name}(c: Finish${name}) { let r = ${name}.get(c.row)  if r.targets.count == 0 { r.seal() } }
      command Shut${name} { row: ${name} id }
      commandHandler Shut${name}(c: Shut${name}) { let r = ${name}.get(c.row)  r.seal() }
      workflow Shutting${name} { create(row: ${name} id) { let r = ${name}.get(row)  if r.targets.count == 0 { send Shut${name} { row: row } } } }
      event ${name}Pinged { row: ${name} id  label: string }
      command Append${name} { row: ${name} id  label: string }
      commandHandler Append${name}(c: Append${name}) { let r = ${name}.get(c.row)  r.add(c.label) }
      workflow Hear${name} { on(e: ${name}Pinged) { send Append${name} { row: e.row, label: e.label } } }
      workflow Start${name} { create(row: ${name} id, label: string) { send Append${name} { row: row, label: label } } }
      criterion ${name}Titled(title: string) of ${name} = this.title == title
      criterion ${name}Missing(title: string, peer: Peer id) of ${name} = this.title == title and not this.peers.contains(peer)
      command ShutAll${name} { title: string  peer: Peer id }
      commandHandler ShutAll${name}(c: ShutAll${name}) {
        let found = ${name}.all(${name}Missing(c.title, c.peer))
        for r in found { r.seal() }
      }
      command AppendAll${name} { title: string  label: string }
      commandHandler AppendAll${name}(c: AppendAll${name}) {
        let found = ${name}.all(${name}Titled(c.title))
        for r in found { r.add(c.label) }
      }`;

const names = Object.keys(SHAPES);

/** `Box` holds parts and `Tally` none; `is` stands on the context. */
const small = (context, is = "") => `
    context ${context}${is} has handlers {
      valueObject ${context}Note { text: string }
      aggregate ${context}Friend has crud { name: string }
      aggregate ${context}Box has crud {
        title: string
        notes: ${context}Note[]
        friends: ${context}Friend id[]
        contains things: ${context}Thing[]
        contains lid: ${context}Lid?
        entity ${context}Thing { label: string  contains marks: ${context}Mark[]  contains seal: ${context}Seal? }
        entity ${context}Seal { label: string }
        entity ${context}Mark { text: string }
        entity ${context}Lid { label: string }
        create(title: string) { title := title }
        operation add(label: string) { things += ${context}Thing { label: label } }
        operation mark(thing: ${context}Thing id, text: string) { let t = things.get(thing)  t.marks += ${context}Mark { text: text } }
        operation put(label: string) { things += ${context}Thing { label: label, seal: ${context}Seal { label: label } } }
        operation stamp(thing: ${context}Thing id, label: string) { let t = things.get(thing)  t.seal := ${context}Seal { label: label } }
        operation drop(label: string) { things := things.where(t => t.label != label) }
        operation note(text: string) { notes += ${context}Note { text: text } }
        operation link(friend: ${context}Friend id) { friends += friend }
        operation cover(label: string) { lid := ${context}Lid { label: label } }
      }
      aggregate ${context}Tally has crud { label: string  hits: int = 0  create(label: string) { label := label }  operation raise() { hits := hits + 1 } }
      criterion ${context}Titled(title: string) of ${context}Box = this.title == title
      command ${context}AddAll { title: string  label: string }
      commandHandler ${context}AddAll(c: ${context}AddAll) { let found = ${context}Box.all(${context}Titled(c.title))  for b in found { b.add(c.label) } }
    }`;
const SMALL = ["Free", "Held"];
const MODEL = `
system ParallelAppends {
  subdomain Sales {
    context Ads has handlers {
      valueObject Note { text: string }
      aggregate Peer has crud { name: string  operation tell(row: Row id, label: string) { emit Told { row: row, label: label } } }
      aggregate Counter is optimisticallyConcurrent, has crud { label: string  hits: int = 0  create(label: string) { label := label }  operation raise() { hits := hits + 1 } }
      event Told { row: Row id  label: string }
      workflow HearTold { on(e: Told) { send AppendRow { row: e.row, label: e.label } } }
      error Locked { }
      aggregate Policy is optimisticallyConcurrent, has crud {
        title: string
        contains clauses: Clause[]
        entity Clause { text: string }
        precondition onUpdate, onDelete persisted.title != "locked" else Locked
        sealed: bool = false
        create(title: string) { title := title }
        operation add(text: string) { precondition open: not sealed  clauses += Clause { text: text } }
        operation seal() { sealed := true }
        destroy requires clauses.count == 0 { }
      }
      command FinishPolicy { row: Policy id }
      commandHandler FinishPolicy(c: FinishPolicy) { let p = Policy.get(c.row)  if p.clauses.count == 0 { p.seal() } }${names.map(aggregate).join("")}
    }${small("Free")}${small("Held", " is optimisticallyConcurrent")}
  }
  api AdsApi has routes(of: Sales) {
    httpStatus Locked -> 423
    route POST "/finish_policy" send Ads.FinishPolicy
    ${names.map((n) => `route POST "/add_all/${n.toLowerCase()}" send Ads.AppendAll${n}  route POST "/shut_all/${n.toLowerCase()}" send Ads.ShutAll${n}  route POST "/seal/${n.toLowerCase()}" send Ads.Finish${n}`).join("\n    ")}
    ${SMALL.map((c) => `route POST "/add_all/${c.toLowerCase()}" send ${c}.${c}AddAll`).join("  ")}
  }
  storage primary { type: postgres }
  resource state { for: Ads, kind: state, use: primary, shape: { ${names.map((n) => `${n}: ${SHAPES[n]}`).join(", ")} } }
  ${SMALL.map((c) => `resource ${c.toLowerCase()} { for: ${c}, kind: state, use: primary }`).join("  ")}
  deployable d { platform: __PLATFORM__  contexts: [Ads, Free, Held]  resources: [state, free, held]  serves: AdsApi  port: 4000 }
}
language Domain {
  term Peer { plural: Peers }
  term Counter { plural: Counters }
  term Policy { plural: Policies } term Clause { plural: Clauses }
  ${SMALL.flatMap((c) => ["Friend", "Thing", "Mark", "Lid", "Seal"].map((n) => `term ${c}${n} { plural: ${c}${n}s }`)).join(" ")}
  ${SMALL.map((c) => `term ${c}Box { plural: ${c}Boxes } term ${c}Tally { plural: ${c}Tallies }`).join(" ")}
  ${names.map((n) => `term ${n} { plural: ${n}s } term ${n}Target { plural: ${n}Targets } term ${n}Mark { plural: ${n}Marks }`).join("\n  ")}
}
`;

/** How often each case is repeated on a row of its own. */
const ROUNDS = 8;
/** How many requests change a row at once. */
const AT_ONCE = 6;
const seq = (n) => Array.from({ length: n }, (_, i) => i);
const ok = (res) => res.status >= 200 && res.status < 300;

/** Both guards of `Policy`: its precondition and the version of its row. */
async function checkPolicies({ post, elsewhere, send, check }) {
  const read = async (id) => JSON.parse((await send("GET", `/policies/${id}`)).body);
  const write = (title, id, version) =>
    title === undefined
      ? send("DELETE", `/policies/${id}`, undefined, undefined, { "if-match": `"${version}"` })
      : send("POST", `/policies/${id}/update`, { title }, undefined, { "if-match": `"${version}"` });
  const codeOf = (res) => [res.status, JSON.parse(res.body || "{}").code ?? ""].join(" ").trim();

  const id = idOf(await post("/policies", { title: "t" }));
  const answers = [];
  for (const [title, version] of [["first", 1], ["stale", 1], [undefined, 1], ["locked", 2], ["late", 3], [undefined, 3], [undefined, 2]])
    answers.push(codeOf(await write(title, id, version)));
  const row = await read(id);
  const stale = "409 problem.version-conflict";
  check("beside a precondition: a stale `If-Match` answers 409, and the precondition its own error", answers.filter((a) => a === stale).length === 3 && [1, 2, 6].every((at) => answers[at] === stale) && [0, 3].every((at) => answers[at].startsWith("20")) && [4, 5].every((at) => answers[at].startsWith("423")) && row.title === "locked" && row.rowVersion === 3, { answers, row });

  const wrong = [];
  let refused = 0;
  for (const _ of seq(ROUNDS)) {
    const policy = idOf(await post("/policies", { title: "t" }));
    const results = await Promise.all(seq(AT_ONCE).map((i) => (i % 2 ? elsewhere : post)(`/policies/${policy}/add`, { text: `c${i}` })));
    refused += results.filter((r) => codeOf(r) === stale).length;
    const { clauses, rowVersion } = await read(policy);
    const accepted = results.filter(ok).length;
    if (clauses.length !== accepted || rowVersion !== accepted + 1) wrong.push({ accepted, clauses, rowVersion, results });
  }
  check("beside a precondition: each part whose request answered success is stored", wrong.length === 0 && refused > 0, { refused, wrong: wrong.slice(0, 2) });

  // A delete, or a handler, that decided by the parts, beside a request that adds one.
  for (const [what, decide] of [
    ["a delete of a row without parts", (policy) => send("DELETE", `/policies/${policy}`)],
    ["a handler that seals a row without parts", (policy) => elsewhere("/finish_policy", { row: policy })],
  ]) {
    const both = [];
    for (const at of seq(ROUNDS * 2)) {
      const policy = idOf(await post("/policies", { title: "t" }));
      const requests = [() => post(`/policies/${policy}/add`, { text: "c" }), () => decide(policy)];
      const results = await Promise.all((at % 2 ? requests.reverse() : requests).map((f) => f()));
      const [added] = at % 2 ? [results[1]] : results;
      const res = await send("GET", `/policies/${policy}`);
      const now = res.status === 404 ? undefined : JSON.parse(res.body);
      if (ok(added) && (now === undefined || now.sealed || now.clauses.length !== 1)) both.push({ results, now });
    }
    check(`beside a precondition: ${what} does not hold once a part was added`, both.length === 0, { both: both.length, first: both[0] });
  }
}

/** The aggregates of a context, `held` to the version they were loaded at or not. */
async function checkSmall({ context, held, friends, post, elsewhere, send, check }) {
  const of = context.toLowerCase();
  const path = `/${of}_boxes`;
  const label = held ? "a context with the capability" : "without the capability";
  const read = async (id) => JSON.parse((await send("GET", `${path}/${id}`)).body);
  const made = async (things = []) => {
    const id = idOf(await post(path, { title: "t" }));
    for (const thing of things) await post(`${path}/${id}/add`, { label: thing });
    return id;
  };
  const sent = seq(AT_ONCE).map((i) => `n${i}`);
  /** Sends `requests` at once on `ROUNDS` rows; `wrong` says what is not as it should be. */
  const rounds = async (what, things, requests, wrong) => {
    const found = [];
    const answers = {};
    for (const at of seq(ROUNDS)) {
      const id = await made(things);
      const before = await read(id);
      const results = await Promise.all((await requests(id, before, at)).map(([to, body], i) => (i % 2 ? elsewhere : post)(to, body)));
      for (const { status } of results) answers[status] = (answers[status] ?? 0) + 1;
      const other = results.find((r) => !ok(r) && !(held && r.status === 409 && JSON.parse(r.body).code === "problem.version-conflict"));
      const problem = other ?? wrong(await read(id), results, before);
      if (problem) found.push(problem);
    }
    check(`${label}: ${what} (${Object.entries(answers).map(([s, n]) => `${n} × ${s}`).join(", ")})`, found.length === 0 && (!held || answers[409] > 0), { wrong: found.length, first: found.slice(0, 2) });
  };
  const sorted = (list) => JSON.stringify([...list].sort());
  /** What answered success is stored; without the capability that is everything. */
  const lost = (stored, results, all) => {
    const due = all.filter((_, i) => ok(results[i]));
    return sorted(stored) === sorted(due) ? undefined : { due, stored };
  };

  await rounds("parts added at once are all stored", [], (id) => sent.map((l) => [`${path}/${id}/add`, { label: l }]), (row, results) => lost(row.things.map((t) => t.label), results, sent));
  await rounds(
    "parts of parts added at once are all stored", ["a", "b"],
    (id, { things }) => sent.map((text, i) => [`${path}/${id}/mark`, { thing: things[i % 2].id, text }]),
    (row, results) => lost(row.things.flatMap((t) => t.marks.map((m) => m.text)), results, sent),
  );
  await rounds("references added at once are all stored", [], (id) => friends.map((friend) => [`${path}/${id}/link`, { friend }]), (row, results) => lost(row.friends, results, friends));
  await rounds(
    "parts added beside others that are removed: each request holds", ["x", "y"],
    (id) => [["add", "n0"], ["drop", "x"], ["add", "n1"], ["drop", "y"]].map(([op, l]) => [`${path}/${id}/${op}`, { label: l }]),
    (row, results) => {
      const due = [...(ok(results[0]) ? ["n0"] : []), ...(ok(results[1]) ? [] : ["x"]), ...(ok(results[2]) ? ["n1"] : []), ...(ok(results[3]) ? [] : ["y"])];
      const stored = row.things.map((t) => t.label);
      return sorted(stored) === sorted(due) ? undefined : { due, stored };
    },
  );
  await rounds(
    "rows found by a query keep the parts added to them at once", [],
    async (id, _, at) => {
      await post(`${path}/${id}/update`, { title: `found ${at}` });
      return sent.map((l) => [`/add_all/${of}`, { title: `found ${at}`, label: l }]);
    },
    (row, results) => lost(row.things.map((t) => t.label), results, sent),
  );
  // What has no key to tell one request's from another's: the last save wins, and is whole.
  await rounds(
    held ? "an element of a list, added at once, is stored where its request succeeded" : "a list of value objects is as one of the requests left it", [],
    (id) => sent.map((text) => [`${path}/${id}/note`, { text }]),
    (row, results) => (held ? lost(row.notes.map((n) => n.text), results, sent) : row.notes.length >= 1 && new Set(row.notes.map((n) => n.text)).size === row.notes.length ? undefined : { notes: row.notes }),
  );
  await rounds(
    "a reference that every request adds is stored once", [],
    (id) => sent.map(() => [`${path}/${id}/link`, { friend: friends[0] }]),
    (row) => (sorted(row.friends) === sorted([friends[0]]) ? undefined : { friends: row.friends }),
  );
  /** The seal of each thing, `-` for none. */
  const seals = (row) => Object.fromEntries(row.things.map((t) => [t.label, t.seal?.label ?? "-"]));
  await rounds(
    "a part that each part holds one of: a request leaves those of the others alone", ["a", "b", "c", "d"],
    async (id, { things }) => [
      ...(await post(`${path}/${id}/stamp`, { thing: things.find((t) => t.label === "d").id, label: "old" }), ["a", "b", "c"]).map((l) => [`${path}/${id}/stamp`, { thing: things.find((t) => t.label === l).id, label: `new ${l}` }]),
      [`${path}/${id}/put`, { label: "e" }],
      [`${path}/${id}/drop`, { label: "d" }],
    ],
    (row, results) => {
      const due = { a: "-", b: "-", c: "-", d: "old" };
      for (const [i, l] of ["a", "b", "c"].entries()) if (ok(results[i])) due[l] = `new ${l}`;
      if (ok(results[3])) due.e = "e";
      if (ok(results[4])) delete due.d;
      const stored = seals(row);
      return sorted(Object.entries(stored).map(String)) === sorted(Object.entries(due).map(String)) ? undefined : { due, stored };
    },
  );
  let covered = [];
  await rounds(
    "a part the aggregate holds one of is the one of a request that succeeded", [],
    (id) => { covered.push(id); return sent.map((l) => [`${path}/${id}/cover`, { label: l }]); },
    (row, results) => (ok(results[sent.indexOf(row.lid?.label)] ?? { status: 0 }) ? undefined : { lid: row.lid }),
  );
  // Each row ends with one lid, which one more change replaces.
  const left = [];
  for (const id of covered) {
    await post(`${path}/${id}/cover`, { label: "end" });
    const { lid } = await read(id);
    if (lid?.label !== "end") left.push(lid);
  }
  check(`${label}: no row keeps a second part of that kind`, left.length === 0, left);

  let wrong = 0;
  let refused = 0;
  for (const _ of seq(ROUNDS)) {
    const id = idOf(await post(`/${of}_tallies`, { label: "c" }));
    const results = await Promise.all(seq(AT_ONCE).map((i) => (i % 2 ? elsewhere : post)(`/${of}_tallies/${id}/raise`, {})));
    const { hits, ...shown } = JSON.parse((await send("GET", `/${of}_tallies/${id}`)).body);
    const accepted = results.filter(ok).length;
    refused += AT_ONCE - accepted;
    if (held ? hits !== accepted || !("rowVersion" in shown) : accepted !== AT_ONCE || hits < 1 || "rowVersion" in shown) wrong++;
  }
  check(
    held ? `${label}: every increment of an aggregate without parts is counted, and the others answer 409` : `${label}: an aggregate without parts refuses nobody, and the last save wins`,
    wrong === 0 && refused > 0 === held, { wrong, refused },
  );
}

const checkAppends = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, MODEL, { dir: "d", name: "parallel_appends", second: true }, async ({ url, post, send, elsewhere, check, log }) => {
    const peers = [];
    for (const i of seq(AT_ONCE)) peers.push(idOf(await post("/peers", { name: `p${i}` })));
    // Holds each save a moment, so requests sent together have all loaded the row by then.
    for (const name of names)
      await query(url, `create function ads.hold_${name}() returns trigger language plpgsql as $f$ begin perform pg_sleep(0.02); return new; end $f$;
        create trigger hold before update on ads.${name.toLowerCase()}s for each row execute function ads.hold_${name}()`);
    await query(url, `create trigger hold before update on ads.counters for each row execute function ads.hold_Row();
      create trigger hold before update on ads.policies for each row execute function ads.hold_Row()`);

    // A listener that loses the race is delivered again, and then adds to what is there.
    const heard = idOf(await post("/rows", { title: "t" }));
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query("begin");
      await client.query("update ads.rows set title = 'theirs', row_version = row_version + 1 where id = $1", [heard]);
      await post(`/peers/${peers[0]}/tell`, { row: heard, label: "told" });
      const waits = async () => (await query(url, "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"))[0].n > 0;
      let waited = false;
      for (let tries = 0; tries < 200 && !(waited = await waits()); tries++) await new Promise((r) => setTimeout(r, 25));
      await client.query("commit");
      const row = async () => JSON.parse((await send("GET", `/rows/${heard}`)).body);
      for (let tries = 0; tries < 80 && (await row()).targets.length === 0; tries++) await new Promise((r) => setTimeout(r, 100));
      const { title, targets } = await row();
      const runs = log(500_000).split("\n").filter((l) => l.includes('"operation_invoked"') && l.includes('"op":"add"') && l.includes(heard)).length;
      check("relational: a listener whose save is refused is delivered again, and adds its part once", waited && runs === 2 && title === "theirs" && targets.length === 1, { waited, runs, title, targets, log: log() });
    } finally {
      await client.end();
    }

    // An aggregate without parts: every accepted increment counts.
    let increments = 0;
    let refused = 0;
    for (const _ of seq(ROUNDS)) {
      const id = idOf(await post("/counters", { label: "c" }));
      const results = await Promise.all(seq(AT_ONCE).map((i) => (i % 2 ? elsewhere : post)(`/counters/${id}/raise`, {})));
      const { hits, ...shown } = JSON.parse((await send("GET", `/counters/${id}`)).body);
      const lost = results.filter((r) => r.status === 409 && JSON.parse(r.body).code === "problem.version-conflict").length;
      const accepted = results.filter(ok).length;
      if (hits !== accepted || accepted + lost !== AT_ONCE || shown.rowVersion !== accepted + 1) increments++;
      refused += lost;
    }
    check("without parts: every increment answered with success is counted, and the others answer 409", increments === 0 && refused > 0, { increments, refused });

    await checkPolicies({ post, elsewhere, send, check });
    const friends = {};
    for (const c of SMALL) {
      const of = c.toLowerCase();
      friends[c] = [];
      for (const i of seq(AT_ONCE)) friends[c].push(idOf(await post(`/${of}_friends`, { name: `f${i}` })));
      await query(url, `create trigger hold before update on ${of}.${of}_boxes for each row execute function ads.hold_Row();
        create trigger hold before update on ${of}.${of}_tallies for each row execute function ads.hold_Row()`);
    }
    await Promise.all(SMALL.map((c) => checkSmall({ context: c, held: c === "Held", friends: friends[c], post, elsewhere, send, check })));

    // The shapes at once: no row of one is a row of another.
    await Promise.all(names.map(async (name) => {
      const path = `/${name.toLowerCase()}s`;
      const read = async (id) => JSON.parse((await send("GET", `${path}/${id}`)).body);
      const made = async (labels = []) => {
        const id = idOf(await post(path, { title: "t" }));
        for (const label of labels) {
          const res = await post(`${path}/${id}/add`, { label });
          if (!ok(res)) throw new Error(`add: ${res.status} ${res.body}\n${log()}`);
        }
        return id;
      };
      /** Sends the requests at once, in turn to either process. */
      const together = (requests) =>
        Promise.all(requests.map(([to, body], i) => (i % 2 ? elsewhere : post)(to, body)));
      /** Runs `round` on `ROUNDS` rows, which answers what is wrong, and reports how often. */
      const rounds = async (label, round) => {
        const wrong = [];
        const answers = {};
        const noted = (results) => {
          for (const { status } of results) answers[status] = (answers[status] ?? 0) + 1;
          const other = results.find((r) => !ok(r) && !(r.status === 409 && JSON.parse(r.body).code === "problem.version-conflict"));
          if (other) wrong.push(other);
          return results;
        };
        for (const at of seq(ROUNDS)) {
          if (wrong.length > 2) break;
          const problem = await round(noted, at);
          if (problem) wrong.push(problem);
        }
        check(`${SHAPES[name]}: ${label} (${Object.entries(answers).map(([s, n]) => `${n} × ${s}`).join(", ")})`, wrong.length === 0, { wrong: wrong.length, first: wrong.slice(0, 2) });
        return answers;
      };
      /** Whether exactly the requests that answered success are stored. */
      const differs = (results, stored, sent) => {
        const accepted = sent.filter((_, i) => ok(results[i])).sort();
        return JSON.stringify([...stored].sort()) === JSON.stringify(accepted) ? undefined : { accepted, stored };
      };

      const labels = seq(AT_ONCE).map((i) => `n${i}`);
      const appends = {
        "a part": ["add", (v) => ({ label: v }), labels, (r) => r.targets.map((t) => t.label)],
        "a value object": ["note", (v) => ({ text: v }), labels, (r) => r.notes.map((n) => n.text)],
        "a scalar": ["tag", (v) => ({ text: v }), labels, (r) => r.tags],
        "a reference": ["link", (v) => ({ peer: v }), peers, (r) => r.peers],
      };
      for (const [what, [op, body, sent, stored]] of Object.entries(appends)) {
        const answers = await rounds(`${AT_ONCE} requests append ${what}, and each that answered success is stored`, async (noted) => {
          const id = await made();
          const results = noted(await together(sent.map((v) => [`${path}/${id}/${op}`, body(v)])));
          const lost = differs(results, stored(await read(id)), sent);
          if (lost) return lost;
          // The others can be sent again as they are.
          for (const [i, v] of sent.entries()) if (!ok(results[i])) noted([await post(`${path}/${id}/${op}`, body(v))]);
          const all = stored(await read(id));
          return all.length === sent.length ? undefined : { all };
        });
        check(`${SHAPES[name]}: requests that append ${what} overlapped`, (answers[409] ?? 0) > 0, answers);
      }

      await rounds("two parts changed at once keep both changes, or one answers 409", async (noted) => {
        const id = await made(["a", "b"]);
        const { targets } = await read(id);
        const results = noted(await together(targets.map((t) => [`${path}/${id}/edit`, { target: t.id, label: `${t.label}!` }])));
        const expected = targets.map((t, i) => (ok(results[i]) ? `${t.label}!` : t.label)).sort();
        const stored = (await read(id)).targets.map((t) => t.label).sort();
        return JSON.stringify(stored) === JSON.stringify(expected) ? undefined : { expected, stored };
      });
      await rounds("one part counted up at once counts every success", async (noted) => {
        const id = await made(["a"]);
        const [target] = (await read(id)).targets;
        const results = noted(await together(seq(AT_ONCE).map(() => [`${path}/${id}/hit`, { target: target.id }])));
        const { hits } = (await read(id)).targets[0];
        return hits === results.filter(ok).length ? undefined : { hits, accepted: results.filter(ok).length };
      });
      await rounds(`${AT_ONCE} requests append a part of a part, and each that answered success is stored`, async (noted) => {
        const id = await made(["a", "b"]);
        const { targets } = await read(id);
        const results = noted(await together(labels.map((text, i) => [`${path}/${id}/mark`, { target: targets[i % 2].id, text }])));
        return differs(results, (await read(id)).targets.flatMap((t) => t.marks.map((m) => m.text)), labels);
      });
      await rounds("a plain field an invariant holds together with the parts: the invariant stays true", async (noted, at) => {
        const id = await made();
        const sent = [["add", { label: "n" }], ["shrink", { to: 0 }]];
        if (at % 2) sent.reverse();
        // Sent one after the other, the second of the two breaks the rule and answers 422.
        const results = await together(sent.map(([op, body]) => [`${path}/${id}/${op}`, body]));
        noted(results.filter((r) => r.status !== 422));
        const { capacity, targets } = await read(id);
        return targets.length <= capacity && results.filter(ok).length === 1 ? undefined : { capacity, targets, results };
      });
      await rounds("parts added while others are removed: every success holds", async (noted) => {
        const id = await made(["x", "y"]);
        const sent = [["add", "n0"], ["drop", "x"], ["add", "n1"], ["drop", "y"]];
        const results = noted(await together(sent.map(([op, label]) => [`${path}/${id}/${op}`, { label }])));
        const expected = new Set(["x", "y"]);
        for (const [i, [op, label]] of sent.entries()) if (ok(results[i])) expected[op === "add" ? "add" : "delete"](label);
        const stored = (await read(id)).targets.map((t) => t.label);
        return stored.length === expected.size && stored.every((l) => expected.has(l)) ? undefined : { expected: [...expected], stored };
      });

      await rounds("a part added beside a rename: every success holds", async (noted, at) => {
        const id = await made();
        const sent = [["add", { label: "n" }], ["rename", { title: "new" }]];
        if (at % 2) sent.reverse();
        const results = noted(await together(sent.map(([op, body]) => [`${path}/${id}/${op}`, body])));
        const [added, renamed] = at % 2 ? [results[1], results[0]] : results;
        const { title, targets } = await read(id);
        return title === (ok(renamed) ? "new" : "t") && targets.length === (ok(added) ? 1 : 0) ? undefined : { title, targets, added, renamed };
      });
      // Another operation beside `sell`, which adds a part and keeps the total in step with it.
      const beside = (what, op, body, wrong) =>
        rounds(`${what} beside a part that is added`, async (noted, at) => {
          const id = await made();
          const sent = [["sell", { qty: 1 }], [op, body(id)]];
          const to = ([o, b]) => [o.startsWith("/") ? o : `${path}/${id}/${o}`, b];
          const results = await together((at % 2 ? sent.reverse() : sent).map(to));
          const [, other] = at % 2 ? [results[1], results[0]] : results;
          // Run after the part, a rule over the parts refuses the other one.
          noted(results.filter((r) => ![403, 422].includes(r.status)));
          const row = await read(id);
          return wrong(row, other) ? { row, other } : undefined;
        });
      const apart = (row) => row.total !== row.targets.reduce((n, t) => n + t.hits, 0);
      // `sell` refuses a closed row, so whichever came first, a closed one has no part.
      const shut = (row) => row.closed && row.targets.length > 0;
      await beside("a rename: the total agrees with the parts,", "rename", () => ({ title: "new" }), (row, renamed) => apart(row) || row.title !== (ok(renamed) ? "new" : "t"));
      await beside("an operation that changes nothing: the total agrees with the parts,", "nothing", () => ({}), apart);
      await beside("a field an invariant ties to the total: the total agrees with the parts,", "raise", () => ({ limit: 5 }), (row, raised) => apart(row) || (ok(raised) && row.limit !== 5));
      await beside("a recount: the total agrees with the parts,", "recount", () => ({}), apart);
      await beside("a close of an empty row: no closed row has a part", "close", () => ({}), shut);
      await beside("a close at a total of nothing: no closed row has a part", "close_total", () => ({}), shut);
      await beside("a handler that read the parts: no sealed row has a part", `/seal/${name.toLowerCase()}`, (id) => ({ row: id }), shut);
      await beside("a workflow that read the parts: no sealed row has a part", `/workflows/shutting_${name.toLowerCase()}`, (id) => ({ row: id }), shut);
      await rounds("a part added beside a delete of an empty row: not both", async (noted, at) => {
        const id = await made();
        const both = [() => elsewhere(`${path}/${id}/add`, { label: "n" }), () => send("DELETE", `${path}/${id}`)];
        const results = await Promise.all((at % 2 ? both.reverse() : both).map((f) => f()));
        noted(results.filter((r) => ![403, 404].includes(r.status)));
        return results.filter(ok).length === 1 ? undefined : { results };
      });

      await rounds("a surcharge beside a part that is added: the total holds every success", async (noted) => {
        const id = await made();
        const results = noted(await together([[`${path}/${id}/sell`, { qty: 5 }], [`${path}/${id}/surcharge`, { n: 1 }]]));
        const row = await read(id);
        const due = (ok(results[0]) ? 5 : 0) + (ok(results[1]) ? 1 : 0);
        return row.total === due && row.targets.length === (ok(results[0]) ? 1 : 0) ? undefined : { row, results };
      });
      // A query over an `X id[]` of an embedded aggregate fails by itself (#9384).
      if (SHAPES[name] !== "embedded")
        await rounds("a handler that picked rows by a list: no shut row has what it was picked without", async (noted, at) => {
          const id = await made();
          const title = `picked ${at}`;
          await post(`${path}/${id}/rename`, { title });
          const sent = [[`${path}/${id}/greet`, { peer: peers[0] }], [`/shut_all/${name.toLowerCase()}`, { title, peer: peers[0] }]];
          const results = await together(at % 2 ? sent.reverse() : sent);
          noted(results.filter((r) => r.status !== 422));
          const row = await read(id);
          return row.closed && row.peers.length > 0 ? { row, results } : undefined;
        });

      const renames = await rounds("plain fields alone: one of the accepted renames is stored", async (noted) => {
        const id = await made(["a"]);
        const results = noted(await together(seq(AT_ONCE).map((i) => [`${path}/${id}/rename`, { title: `t${i}` }])));
        const { title, targets } = await read(id);
        return ok(results[Number(title.slice(1))] ?? { status: 0 }) && targets.length === 1 ? undefined : { title, targets };
      });
      check(`${SHAPES[name]}: requests that rename overlapped`, (renames[409] ?? 0) > 0, renames);

      await rounds("rows found by a query are held to the same", async (noted, at) => {
        const id = await made();
        const title = `found ${at}`;
        await post(`${path}/${id}/rename`, { title });
        const results = noted(await together(labels.map((label) => [`/add_all/${name.toLowerCase()}`, { title, label }])));
        return differs(results, (await read(id)).targets.map((t) => t.label), labels);
      });

      await rounds("a workflow and a listener append beside the requests", async (noted) => {
        const id = await made();
        const sent = ["r0", "w0", "r1", "w1"];
        const pinged = together([0, 1].map((i) => [`${path}/${id}/ping`, { label: `heard${i}` }]));
        const results = noted(
          await together(sent.map((label) => (label.startsWith("w") ? [`/workflows/start_${name.toLowerCase()}`, { row: id, label }] : [`${path}/${id}/add`, { label }]))),
        );
        // `ping` saves the row too, so it can lose the race; then nobody hears of it.
        const heard = noted(await pinged);
        const due = heard.filter(ok).length;
        const stored = async () => (await read(id)).targets.map((t) => t.label);
        for (let tries = 0; tries < 40 && (await stored()).filter((l) => l.startsWith("heard")).length < due; tries++)
          await new Promise((r) => setTimeout(r, 250));
        return differs([...results, ...heard], await stored(), [...sent, "heard0", "heard1"]);
      });
    }));
  });

/** Print the checks for both adapters; returns how many failed. */
export async function reportParallelAppends(databaseUrl) {
  process.stdout.write("\n▶ parallel-appends  [drizzle and mikroorm]\n");
  let failed = 0;
  const run = (persistence) => checkAppends(databaseUrl, persistence);
  for (const c of (await Promise.all([run("drizzle"), run("mikroorm")])).flat()) {
    if (!c.ok) failed++;
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail).slice(0, 1500)}`}\n`);
  }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportParallelAppends(url)) === 0 ? 0 : 1);
}
