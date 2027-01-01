// Requests that change the parts and lists of one row at once, booted on a real Postgres with
// each node persistence adapter and two processes on one database (PGlite has one connection,
// so its requests never overlap).  Each aggregate is stored another way: with rows of their
// own below the root, folded into it, and as one document.
//
// The rule (`kit/node/platform/kept-rows.ts`): what a request answered with success is stored,
// and one that lost the race answers 409 and can be sent again.
//
//   appends    a part, a value object, a scalar and a reference added by many at once
//   parts      two requests change two parts, or one part
//   removes    parts are added while others are removed
//   plain      a plain field changes beside a part: neither takes the other back.  Plain
//              fields alone stay last-write-wins: nobody is refused
//   listed     rows a handler found by a query, not by id, are held to the same
//   workflow   a workflow and a listener append while requests do
//
//   DATABASE_URL=… node parallel-appends.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { pathToFileURL } from "node:url";
import { booted, idOf, query } from "./keyed-isolation.mjs";

const SHAPES = { Row: "relational", Fold: "embedded", Paper: "document" };

const aggregate = (name) => `
      aggregate ${name} has crud {
        title: string
        notes: Note[]
        tags: string[]
        peers: Peer id[]
        contains targets: ${name}Target[]
        entity ${name}Target { label: string  hits: int = 0 }
        create(title: string) { title := title }
        operation add(label: string) { targets += ${name}Target { label: label } }
        operation edit(target: ${name}Target id, label: string) { let t = targets.get(target)  t.label := label }
        operation hit(target: ${name}Target id) { let t = targets.get(target)  t.hits += 1 }
        operation drop(label: string) { targets := targets.where(t => t.label != label) }
        operation note(text: string) { notes += Note { text: text } }
        operation tag(text: string) { tags += text }
        operation link(peer: Peer id) { peers += peer }
        operation rename(title: string) { title := title }
        operation ping(label: string) { emit ${name}Pinged { row: id, label: label } }
      }
      event ${name}Pinged { row: ${name} id  label: string }
      command Append${name} { row: ${name} id  label: string }
      commandHandler Append${name}(c: Append${name}) { let r = ${name}.get(c.row)  r.add(c.label) }
      workflow Hear${name} { on(e: ${name}Pinged) { send Append${name} { row: e.row, label: e.label } } }
      workflow Start${name} { create(row: ${name} id, label: string) { send Append${name} { row: row, label: label } } }
      criterion ${name}Titled(title: string) of ${name} = this.title == title
      command AppendAll${name} { title: string  label: string }
      commandHandler AppendAll${name}(c: AppendAll${name}) {
        let found = ${name}.all(${name}Titled(c.title))
        for r in found { r.add(c.label) }
      }`;

const names = Object.keys(SHAPES);
const MODEL = `
system ParallelAppends {
  subdomain Sales {
    context Ads has handlers {
      valueObject Note { text: string }
      aggregate Peer has crud { name: string }${names.map(aggregate).join("")}
    }
  }
  api AdsApi has routes(of: Sales) {
    ${names.map((n) => `route POST "/add_all/${n.toLowerCase()}" send Ads.AppendAll${n}`).join("\n    ")}
  }
  storage primary { type: postgres }
  resource state { for: Ads, kind: state, use: primary, shape: { ${names.map((n) => `${n}: ${SHAPES[n]}`).join(", ")} } }
  deployable d { platform: __PLATFORM__  contexts: [Ads]  resources: [state]  serves: AdsApi  port: 4000 }
}
language Domain {
  term Peer { plural: Peers }
  ${names.map((n) => `term ${n} { plural: ${n}s } term ${n}Target { plural: ${n}Targets }`).join("\n  ")}
}
`;

/** How often each case is repeated on a row of its own. */
const ROUNDS = 8;
/** How many requests change a row at once. */
const AT_ONCE = 6;
const seq = (n) => Array.from({ length: n }, (_, i) => i);
const ok = (res) => res.status >= 200 && res.status < 300;

const checkAppends = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, MODEL, { dir: "d", name: "parallel_appends", second: true }, async ({ url, post, send, elsewhere, check, log }) => {
    const peers = [];
    for (const i of seq(AT_ONCE)) peers.push(idOf(await post("/peers", { name: `p${i}` })));
    // Holds each save a moment, so requests sent together have all loaded the row by then.
    for (const name of names)
      await query(url, `create function ads.hold_${name}() returns trigger language plpgsql as $f$ begin perform pg_sleep(0.02); return new; end $f$;
        create trigger hold before update on ads.${name.toLowerCase()}s for each row execute function ads.hold_${name}()`);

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
          const other = results.find((r) => !ok(r) && !(r.status === 409 && JSON.parse(r.body).code === "problem.concurrent-write"));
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
      await rounds("parts added while others are removed: every success holds", async (noted) => {
        const id = await made(["x", "y"]);
        const sent = [["add", "n0"], ["drop", "x"], ["add", "n1"], ["drop", "y"]];
        const results = noted(await together(sent.map(([op, label]) => [`${path}/${id}/${op}`, { label }])));
        const expected = new Set(["x", "y"]);
        for (const [i, [op, label]] of sent.entries()) if (ok(results[i])) expected[op === "add" ? "add" : "delete"](label);
        const stored = (await read(id)).targets.map((t) => t.label);
        return stored.length === expected.size && stored.every((l) => expected.has(l)) ? undefined : { expected: [...expected], stored };
      });

      await rounds("a part added beside a rename: both hold, or the append answers 409", async (noted, at) => {
        const id = await made();
        const sent = [["add", { label: "n" }], ["rename", { title: "new" }]];
        if (at % 2) sent.reverse();
        const results = noted(await together(sent.map(([op, body]) => [`${path}/${id}/${op}`, body])));
        const [added, renamed] = at % 2 ? [results[1], results[0]] : results;
        const { title, targets } = await read(id);
        return ok(renamed) && title === "new" && targets.length === (ok(added) ? 1 : 0) ? undefined : { title, targets, added, renamed };
      });
      const renames = await rounds("plain fields alone: every rename is answered with success", async (noted) => {
        const id = await made(["a"]);
        noted(await together(seq(AT_ONCE).map((i) => [`${path}/${id}/rename`, { title: `t${i}` }])));
        const { title, targets } = await read(id);
        return /^t\d$/.test(title) && targets.length === 1 ? undefined : { title, targets };
      });
      check(`${SHAPES[name]}: no rename is refused`, renames[409] === undefined, renames);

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
        noted(await pinged);
        const stored = async () => (await read(id)).targets.map((t) => t.label);
        for (let tries = 0; tries < 40 && (await stored()).filter((l) => l.startsWith("heard")).length < 2; tries++)
          await new Promise((r) => setTimeout(r, 250));
        return differs([...results, { status: 200 }, { status: 200 }], await stored(), [...sent, "heard0", "heard1"]);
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
