// The suite that sends the requests of `requests.mjs`.  Each trial makes two worlds, a row
// and what stands around it, told apart by a tag, and looks at everything a caller without
// the rule can see in each: the answer with its headers, the row and its history, every
// list with its order, a paged read page by page with its total, the projections, the events
// of an event-sourced row, and the live event stream.
//
//   - `reads`: the worlds differ in one hidden field, and the same request is sent in both.
//     All that is seen is the same.  A `secret` may decide whether a request is refused
//     (docs/auth.md), so for one that holds where both worlds answer alike.
//   - `writes`: the worlds are equal, and two requests differ in what they send.  Where both
//     are accepted, the hidden fields of what was there before hold the same.  Which row a
//     request is for is the caller's to say, so that one is the same.

import { requestModel } from "./requests.mjs";

function suite(groups, trials, seed, out, { HR, STAFF, rng }) {
  const sent = groups.map(({ i, seed, call, lists, row, acc, find, hidden, key, note, turns, text }) => ({
    i, seed, call, lists, row, acc, find, hidden, key, note, turns, emits: /emit/.test(text),
  }));
  return `
import { writeFileSync } from "node:fs";
const GROUPS: any[] = ${JSON.stringify(sent)};
${rng}
describe("Requests e2e", () => { it("seed against d", async () => {
  const base = ENDPOINTS.d + "/api";
  await ensureBearer();
  const as = { hr: principalToken(${HR}), staff: principalToken(${STAFF}) };
  const req = async (who: "hr" | "staff", method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { authorization: "Bearer " + as[who], ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const headers = [...res.headers].filter(([k]) => !OWN.test(k)).sort().map((h) => h.join(": ")).join("\\n");
    return { status: res.status, text, headers, json: /^[{[]/.test(text) ? JSON.parse(text) : undefined };
  };
  // What tells one request from another, whatever it did.
  const OWN = /^(date|x-request-id|request-id|traceparent|tracestate|x-correlation-id|server-timing)$/;
  const ok = async (p: ReturnType<typeof req>) => {
    const r = await p;
    if (r.status >= 300) throw new Error("set-up: " + r.status + " " + r.text);
    return r.json;
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  // The live stream, as the caller's browser reads it.
  const live: { event: string; data: string }[] = [];
  const gone = new AbortController();
  const stream = await fetch(base + "/realtime/events", { signal: gone.signal, headers: { authorization: "Bearer " + as.staff } });
  if (stream.status !== 200) throw new Error("the live stream answers " + stream.status);
  void (async () => {
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done) return;
      text += decoder.decode(value, { stream: true });
      for (let end = text.indexOf("\\n\\n"); end >= 0; end = text.indexOf("\\n\\n")) {
        const frame = text.slice(0, end);
        text = text.slice(end + 2);
        live.push({ event: /^event: (.*)$/m.exec(frame)?.[1] ?? "", data: /^data: (.*)$/m.exec(frame)?.[1] ?? "" });
      }
    }
  })();

  // A criterion that takes nothing sees the rows of every world, so one world is live at a time.
  const turn = async (g: any, ids: Record<string, string>, k: number) => {
    for (const id of [ids.row, ids.other]) {
      const r = await req("hr", "POST", "/" + g.row + "/" + id + "/turn", { k });
      // The request may have taken the row out.
      if (r.status >= 300 && r.status !== 404) throw new Error("set-up: " + r.status + " " + r.text);
    }
  };
  const leave = async (g: any, w: World) => {
    if (!g.turns) return;
    await turn(g, w.ids, 0);
    const paged = await req("hr", "GET", "/" + g.note + "?page=1&pageSize=100");
    const notes = paged.status === 422 ? await ok(req("hr", "GET", "/" + g.note)) : paged.json;
    for (const n of notes.items ?? notes) if (n.tag === w.tag) await ok(req("hr", "DELETE", "/" + g.note + "/" + n.id));
  };
  type World = { tag: string; ids: Record<string, string>; names: Map<string, string> };
  let worlds = 0;
  const make = async (g: any, v: any): Promise<World> => {
    const tag = "w" + String(++worlds).padStart(6, "0");
    const row = async (k: any) => {
      const { id } = await ok(req("hr", "POST", "/" + g.row, { tag, n: k.n, m: k.m, pay: k.pay, paz: k.paz, tok: k.tok, v: { a: 1, s: k.vs } }));
      await ok(req("hr", "POST", "/" + g.row + "/" + id + "/fill", { q: k.q0, s: k.sal }));
      await ok(req("hr", "POST", "/" + g.row + "/" + id + "/fill", { q: 1, s: 2 }));
      return id;
    };
    const ids: Record<string, string> = { row: await row(v), other: await row({ n: v.m, m: 3, pay: 4, paz: 5, tok: "a", vs: "a", q0: 2, sal: 3 }) };
    // A row has a boss, the other one, or none; either way it was written once for it.
    await ok(req("hr", "POST", "/" + g.row + "/" + ids.row + "/tie", v.boss > 4 ? { b: ids.other } : {}));
    ids.acc = (await ok(req("hr", "POST", "/" + g.acc, { tag, x: v.n, h: v.h }))).id;
    if (g.turns) await turn(g, ids, 1);
    const names = new Map(Object.entries(ids).map(([name, id]) => [id, name.toUpperCase()] as const));
    const { lines } = await ok(req("hr", "GET", "/" + g.row + "/" + ids.row));
    lines.forEach((l: any, k: number) => names.set(l.id, "LINE" + k));
    return { tag, ids, names };
  };
  const fill = (w: World, a: any, text: string) =>
    text.replace(/\\$(\\w+)/g, (_, k) => String(k === "tag" ? w.tag : (w.ids[k] ?? a[k])));
  const send = (g: any, w: World, a: any) => {
    const at = { ...w, ids: { ...w.ids, other: w.ids[a.other]! } };
    const body = g.call.body && Object.fromEntries(Object.entries(g.call.body).map(([k, x]) => {
      const text = fill(at, a, x as string);
      return [k, x === "$q" || x === "$s" ? Number(text) : text];
    }));
    return req("staff", g.call.method, fill(at, a, g.call.path), body);
  };
  const plain = (w: World, text: string) => {
    const seen = new Map(w.names);
    let fresh = 0;
    return text
      .replaceAll(w.tag, "TAG")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => {
        if (!seen.has(u)) seen.set(u, "NEW" + fresh++);
        return seen.get(u)!;
      })
      .replace(/\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z/g, "TIME")
      .replace(/"(traceId|trace_id|requestId|request_id)":"[^"]*"/g, "");
  };
  const counts = { reads: 0, writes: 0, accepted: 0, forbidden: 0, refused: 0, failed: 0, live: 0, decided: 0 };
  const settle = (g: any) => (g.emits ? sleep(${"12"}) : undefined);
  const see = async (g: any, w: World, a: any) => {
    const from = live.length;
    const r = await send(g, w, a);
    counts[r.status < 300 ? "accepted" : r.status === 403 ? "forbidden" : r.status < 500 ? "refused" : "failed"]++;
    await settle(g);
    const seen: Record<string, string> = { answer: r.status + " " + r.headers + " " + r.text };
    const look = async (name: string, path: string, of = (x: any) => JSON.stringify(x)) => {
      const l = await req("staff", "GET", path);
      seen[name] = l.status + " " + (l.status < 300 ? of(l.json) : l.text);
      return l;
    };
    const mine = (x: any[]) => JSON.stringify(x.filter((y: any) => y.tag === w.tag));
    await look("row", "/" + g.row + "/" + w.ids.row);
    await look("other", "/" + g.row + "/" + w.ids.other);
    await look("history", "/" + g.row + "/" + w.ids.row + "/history");
    await look("events", "/" + g.acc + "/" + w.ids.acc + "/events");
    for (const l of g.lists) {
      // Folded rows and documents come as one list; the others page by page.
      const all: any[] = [];
      for (let page = 1, pages = 1; page <= pages; page++) {
        let p = await req("staff", "GET", "/" + l + "?page=" + page + "&pageSize=100");
        if (p.status === 422) p = await req("staff", "GET", "/" + l);
        // A list that filters on a masked field is refused as a whole, in both worlds.
        if (p.status === 403) { seen["list " + l] = "403"; break; }
        if (p.status !== 200) throw new Error("the list " + l + ": " + p.status + " " + p.text);
        all.push(...(Array.isArray(p.json) ? p.json : p.json.items));
        pages = p.json.totalPages ?? 1;
      }
      seen["list " + l] ??= mine(all);
    }
    if (g.find) for (const page of [1, 2]) await look("page " + page, fill(w, { page }, g.find));
    if (g.emits) seen.live = JSON.stringify(live.slice(from).filter((e) => e.data.includes(w.tag)));
    if ((seen.live ?? "[]") !== "[]") counts.live++;
    return Object.fromEntries(Object.entries(seen).map(([k, t]) => [k, plain(w, t)]));
  };
  const kept = async (g: any, w: World) => {
    const r = await req("hr", "GET", "/" + g.row + "/" + w.ids.row);
    const c = await ok(req("hr", "GET", "/" + g.acc + "/" + w.ids.acc));
    // A row that is gone holds nothing.
    if (r.status >= 300) return "" + r.status;
    return JSON.stringify([r.json.pay, r.json.paz, r.json.sth, w.names.get(r.json.boss) ?? null, c.h, r.json.lines.map((l: any) => [w.names.get(l.id), l.sal]).sort()]);
  };
  const found: unknown[] = [];
  // The app stops only once the stream is closed.
  try { for (const g of GROUPS) {
    const next = rng(g.seed ^ ${seed >>> 0});
    const int = (n: number) => Math.floor(next() * n);
    const guess = () => (next() < 0.5 ? "a" : "b");
    for (let t = 0; t < ${trials}; t++) {
      const v: any = { tok: guess(), vs: guess() };
      for (const k of ["n", "m", "pay", "paz", "q0", "sal", "h", "boss"]) v[k] = int(10);
      // The other row has the key of tag, 3 and 4: this one meets it by the request alone.
      if (g.key && v.m === 3) v.m = 2;
      const args = () => ({ q: int(10), s: int(10), g: guess(), other: next() < 0.5 ? "row" : "other" });
      const a = args();
      if (t % 3 !== 2) {
        counts.reads++;
        const f = g.hidden[(t - Math.floor(t / 3)) % g.hidden.length]!;
        const w = { ...v, [f]: f === "tok" || f === "vs" ? (v[f] === "a" ? "b" : "a") : f === "boss" ? (v.boss + 5) % 10 : next() < 0.3 ? (g.key ? 4 : 9) : (v[f] + 1 + int(9)) % 10 };
        const seen = async (of: any) => {
          const world = await make(g, of);
          const all = await see(g, world, a);
          await leave(g, world);
          return all;
        };
        const [x, y] = [await seen(v), await seen(w)];
        const [sx, sy] = [x, y].map((o) => Number(o.answer!.slice(0, 3)));
        if ((f === "tok" || f === "vs") && sx !== sy && sx! < 500 && sy! < 500) { counts.decided++; continue; }
        const differs = Object.keys(x).filter((k) => x[k] !== y[k]);
        if (differs.length > 0) found.push({ i: g.i, seed: g.seed, kind: "reads", field: f, v, w, args: a, differs, x: x[differs[0]!], y: y[differs[0]!] });
      } else {
        counts.writes++;
        const b = args();
        const sent = async (of: any) => {
          const world = await make(g, v);
          const answer = await send(g, world, of);
          await leave(g, world);
          return [world, answer] as const;
        };
        const [[p, ra], [q, rb]] = [await sent(a), await sent(b)];
        if (ra.status >= 300 || rb.status >= 300) continue;
        await settle(g);
        const [x, y] = [await kept(g, p), await kept(g, q)];
        if (x !== y) found.push({ i: g.i, seed: g.seed, kind: "writes", v, args: a, other: b, x, y });
      }
    }
  }
  } finally { gone.abort(); }
  writeFileSync(${JSON.stringify(out)}, JSON.stringify({ found, counts }));
}, 600_000); });
`;
}

/** The number of the group a diagnostic names: every name of one ends in `<i>x`. */
const named = (message) => {
  const m = /[A-Za-z](\d+)x\b/.exec(message);
  return m ? Number(m[1]) : undefined;
};

/** Few to one app: each brings a context of its own, and a big app is slow to bundle. */
// Reading a model of many groups costs more than the groups apart, booting one costs the same:
// four is the quickest.
export const REQUESTS = { model: requestModel, suite, named, apart: true, batch: 4 };
