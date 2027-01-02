// Who is answered a file, checked on the generated node code of
// `file-access.ddd` over HTTP against PGlite.  A `test e2e` block cannot upload.
//
//   holder       a file is found held wherever the row stores it: a column, a
//                list, a value object, a part, a part of a part, one JSON
//                document, a JSON column of parts, an event
//   not-held     a key written into a text field holds nothing
//   facts        a file's address, type and size are the server's, whatever the
//                client sends, in every place a row keeps one
//   attach       every storage shape refuses a key the writer may not read,
//                and stores nothing
//   raised       an event a body raises itself is held to the same rules
//   transaction  the lookup sees the rows its own transaction saved
//   name         a file keeps the name it was uploaded under, cleaned; it is in no
//                key and no header, a mask hides it, a later save cannot change it,
//                and it goes when the file does
//   kept         a row keeps the key it holds through an update by someone else
//   answer       a download carries the stored bytes under the stored type, opens in
//                place only what a browser shows as it is, and is not kept.  Checked
//                on both kinds of object store: a local disk and S3
//   index        the lookup's own queries read an index in every table that can
//                have one, and no file index goes unread
//
//   node file-access.mjs              (from test/behavioral, after `npm ci`)
//   node file-access.mjs --mikroorm   the MikroORM build, over DATABASE_URL
//
// `run.mjs` and `run-mikroorm.mjs` run it after the corpus, so both node
// behavioural legs gate it.

import { startMockIssuer } from "./oidc-mock.mjs";
import { bearer } from "../support/bearer.mjs";
import { build } from "esbuild";
import { execFileSync, spawn } from "node:child_process";
import pg from "pg";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { start as startS3 } from "../support/fakes/s3-sidecar.mjs";
import { resetDatabase } from "./cases.mjs";
import { MIGRATOR_IMPORT, applyMigrationsStmt } from "./emitted-schema.mjs";
import { stopServer, waitForPort, waitForPortFree } from "./proc.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const J = JSON.stringify;

const ann = { id: "ann", tenantId: "00000000-0000-4000-8000-0000000000a1", role: "hr", cleared: true };
const annStaff = { ...ann, role: "staff", cleared: false };
const bo = { id: "bo", tenantId: "00000000-0000-4000-8000-0000000000a1", role: "hr", cleared: true };
const annUncleared = { ...ann, cleared: false };
const gus = { id: "gus", tenantId: "00000000-0000-4000-8000-0000000000b2", role: "hr", cleared: true };

/** The header naming `user` to the development sign-in. */
const claims = (user) => ({ authorization: bearer(user) });

/** What an upload and its download answer, whatever holds the objects. */
async function answerChecks({ call, check }) {
  // What a download carries.  The request asks for another type each time.
  const served = async (type, bytes) => {
    const form = new FormData();
    form.set("file", new Blob([bytes], { type }), "Zażółć 1.bin");
    const up = await call("/api/files", { method: "POST", headers: claims(ann), body: form });
    const file = await up.json();
    const down = await call(file.url + "?contentType=text/html", {
      headers: { ...claims(ann), accept: "text/html", "content-type": "text/html" },
    });
    const header = (name) => down.headers.get(name);
    return {
      up: [up.status, Object.keys(file).join()], status: down.status,
      bytes: [...new Uint8Array(await down.arrayBuffer())].join(), type: header("content-type"),
      name: file.name, named: decodeURIComponent(file.url + file.key + J([...down.headers])).includes("1.bin"),
      disposition: header("content-disposition"), sniff: header("x-content-type-options"), cache: header("cache-control"),
    };
  };
  const png = await served("image/png", new Uint8Array([137, 0, 255, 10]));
  check("answer: an upload names its file", J(png.up) === J([201, "url,key,contentType,size,name"]), png);
  check("name: as uploaded, in no address and no header", png.name === "Zażółć 1.bin" && !png.named, png);
  check("answer: the stored bytes", png.status === 200 && png.bytes === "137,0,255,10", png);
  check("answer: the stored type, whatever the request asks", png.type === "image/png", png);
  check("answer: an image opens in place", png.disposition === "inline", png);
  check("answer: no type is guessed", png.sniff === "nosniff", png);
  check("answer: no copy is kept", png.cache === "private, no-store", png);
  for (const type of ["text/html", "image/svg+xml"]) {
    const page = await served(type, "<p>1</p>");
    check("answer: " + type + " is a download", page.type === type && page.disposition === "attachment", page);
  }
}

/** The checks, against a booted app: `call` sends it a request, `query` runs SQL
 *  on its database. */
async function fileAccessChecks({ call, query, persistence, lookups }) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const send = async (user, method, path, body) => {
      const res = await call(path, {
        method, headers: { ...claims(user), "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const text = await res.text();
      return { status: res.status, body: text === "" ? null : JSON.parse(text) };
    };
    const upload = async (user, name = "a.txt") => {
      const form = new FormData();
      form.set("file", new Blob(["bytes"], { type: "text/plain" }), name);
      const res = await call("/api/files", { method: "POST", headers: claims(user), body: form });
      return await res.json();
    };
    const download = async (user, file) =>
      (await call("/api/files/" + encodeURIComponent(file.key), { headers: claims(user) })).status;
    const create = async (user, path, body) => {
      const res = await send(user, "POST", path, body);
      if (res.status !== 201) throw new Error("create " + path + ": " + JSON.stringify(res));
      return res.body.id;
    };
    /** The uploader reads an unattached file in any role; once a row holds it, only as hr. */
    const holds = async (where, attach) => {
      const file = await upload(ann);
      const before = await download(annStaff, file);
      await attach(file);
      const after = { staff: await download(annStaff, file), hr: await download(ann, file) };
      check("holder: " + where, before === 200 && after.staff === 404 && after.hr === 200, { before, after });
    };

    await answerChecks({ call, check });

    {
      // Nobody signed in: a file follows the read rule of its row, no wider.
      const visit = async (file) => {
        const res = await call("/api/files/" + encodeURIComponent(file.key), {});
        return { status: res.status, body: (await res.text()).replaceAll(file.key, "<key>") };
      };
      const [photo, sealed, hiddenPhoto, loose, closed, both, mine] = [
        await upload(ann), await upload(ann), await upload(ann), await upload(ann), await upload(ann), await upload(ann), await upload(ann),
      ];
      const pub = await create(ann, "/api/pubs", { title: "p", photo, sealed, hidden: false });
      await create(ann, "/api/pubs", { title: "h", photo: hiddenPhoto, hidden: true });
      await create(ann, "/api/pubs", { title: "b", photo: both, hidden: false });
      await create(ann, "/api/embs", { title: "e", body: closed });
      await create(ann, "/api/embs", { title: "e", body: both });
      await send(ann, "POST", "/api/mines", { by: "ann", pic: mine });
      const row = await call("/api/pubs/" + pub, {});
      const shownRow = await row.json();
      check("visitor: reads the row, its masked file left out", row.status === 200 && shownRow.photo?.key === photo.key && shownRow.sealed === null, shownRow);
      const shownPhoto = await call(shownRow.photo.url, {});
      check("visitor: opens the photo of a row he may read", shownPhoto.status === 200 && (await shownPhoto.text()) === "bytes", shownPhoto.status);
      check("visitor: opens a file one readable row holds, whoever else holds it", (await visit(both)).status === 200);
      const unknown = { key: photo.key.replace(/[0-9a-f]{12}$/, "0".repeat(12)) };
      const refusedFiles = { sealed, hiddenPhoto, loose, closed, mine, unknown, malformed: { key: "nope" } };
      const answered = {};
      for (const [name, file] of Object.entries(refusedFiles)) answered[name] = await visit(file);
      check("visitor: a masked, hidden, unheld, private, caller-filtered or unknown file is one 401", new Set(Object.values(answered).map((a) => J(a))).size === 1 && answered.sealed.status === 401, answered);
      check("visitor: a signed-in caller's own view is unchanged", (await download(ann, loose)) === 200 && (await download(annStaff, photo)) === 200, {});
      const badToken = await call("/api/files/" + encodeURIComponent(photo.key), { headers: { authorization: "Bearer nope" } });
      check("visitor: a token that is no good is still refused", badToken.status === 401, badToken.status);
      const up = new FormData();
      up.set("file", new Blob(["x"], { type: "text/plain" }), "x.txt");
      check("visitor: uploads nothing", (await call("/api/files", { method: "POST", body: up })).status === 401);
    }

    const rel = await create(ann, "/api/rels", { title: "r", many: [], atts: [] });
    const relWith = (fields) => create(ann, "/api/rels", { title: "r", many: [], atts: [], ...fields });
    const act = async (path, body) => {
      const res = await send(ann, "POST", path, body);
      if (res.status !== 204) throw new Error(path + ": " + JSON.stringify(res));
    };
    const spare = await upload(ann);
    await holds("a column", (f) => relWith({ main: f }));
    await holds("a list of files", (f) => relWith({ many: [spare, f] }));
    await holds("a value object", (f) => relWith({ att: { note: "n", file: f } }));
    await holds("a list of value objects", (f) => relWith({ atts: [{ note: "n", file: spare }, { note: "n", file: f }] }));
    await holds("a part", (f) => act("/api/rels/" + rel + "/add_page", { scan: f, att: { note: "n", file: spare } }));
    await holds("a part's value object", (f) => act("/api/rels/" + rel + "/add_page", { scan: spare, att: { note: "n", file: f } }));
    await holds("a part of a part", async (f) => {
      const page = (await query("select id from work.pages limit 1")).rows[0].id;
      await query("insert into work.notes (id, page_id, body, tenant_id) select gen_random_uuid(), id, $2, tenant_id from work.pages where id = $1", [page, f]);
    });

    const doc = await create(ann, "/api/docs", { title: "d" });
    await holds("a document's field", (f) => create(ann, "/api/docs", { title: "d", body: f }));
    await holds("a document's value object", (f) => create(ann, "/api/docs", { title: "d", att: { note: "n", file: f } }));
    await holds("a document's part", (f) => act("/api/docs/" + doc + "/add_page", { scan: f }));

    const emb = await create(ann, "/api/embs", { title: "e" });
    await holds("an embedded aggregate's column", (f) => create(ann, "/api/embs", { title: "e", body: f }));
    await holds("an embedded part", (f) => act("/api/embs/" + emb + "/add_page", { scan: f }));

    const led = await create(ann, "/api/leds", { title: "l", proof: spare });
    await holds("a creating event", (f) => create(ann, "/api/leds", { title: "l", proof: f }));
    await holds("a later event", (f) => act("/api/leds/" + led + "/swap", { other: f }));

    for (const [shape, path, body] of [
      ["table", "/api/rels", (t) => ({ title: t, many: [], atts: [] })],
      ["document", "/api/docs", (t) => ({ title: t })],
      ["embedded", "/api/embs", (t) => ({ title: t })],
      ["event", "/api/leds", (t) => ({ title: t, proof: spare })],
    ]) {
      const file = await upload(ann);
      await create(ann, path, body("see " + file.key));
      const staff = await download(annStaff, file);
      check("not-held: a key in a " + shape + " row's text", staff === 200, { staff });
    }
    // What bo, another user of the tenant, is told about a file ann saved with
    // an address, a type and a size of her own.
    const forged = (f) => ({ ...f, url: "https://evil.example/x", contentType: "text/fake", size: 999999, name: "/etc/\u202Eb.txt" });
    const told = async (path, pick) => pick((await send(bo, "GET", path)).body ?? {});
    const facts = async (where, save, pick) => {
      const f = await upload(ann);
      const path = await save(forged(f));
      const seen = await told(path, pick);
      const same = (a, b) => ["url", "key", "contentType", "size"].every((k) => a?.[k] === b[k]);
      check("facts: " + where, same(seen, f), { uploaded: f, seen });
      check("name: cleaned in " + where, seen?.name === "b.txt", { seen });
      return { f, path };
    };
    const at = (path, body) => async (f) => path + "/" + (await create(ann, path, body(f)));
    const newRel = (fields) => at("/api/rels", (f) => ({ title: "r", many: [], atts: [], ...fields(f) }));
    const plain = await facts("a column", newRel((f) => ({ main: f })), (r) => r.main);
    await facts("a list of files", newRel((f) => ({ many: [spare, f] })), (r) => r.many?.[1]);
    await facts("a value object", newRel((f) => ({ att: { note: "n", file: f } })), (r) => r.att?.file);
    await facts("a list of value objects", newRel((f) => ({ atts: [{ note: "n", file: f }] })), (r) => r.atts?.[0]?.file);
    const added = (path, id, body) => async (f) => { await act(path + "/" + id + "/add_page", body(f)); return path + "/" + id; };
    const last = (list) => list?.[list.length - 1];
    const own = await create(ann, "/api/rels", { title: "p", many: [], atts: [] });
    await facts("a part", added("/api/rels", own, (f) => ({ scan: f, att: { note: "n", file: spare } })), (r) => last(r.pages)?.scan);
    const own2 = await create(ann, "/api/rels", { title: "p", many: [], atts: [] });
    await facts("a part's value object", added("/api/rels", own2, (f) => ({ scan: spare, att: { note: "n", file: f } })), (r) => last(r.pages)?.att?.file);
    await facts("a document's field", at("/api/docs", (f) => ({ title: "d", body: f })), (r) => r.body);
    const ownDoc = await create(ann, "/api/docs", { title: "d" });
    await facts("a document's part", added("/api/docs", ownDoc, (f) => ({ scan: f })), (r) => last(r.pages)?.scan);
    await facts("an embedded aggregate's column", at("/api/embs", (f) => ({ title: "e", body: f })), (r) => r.body);
    const ownEmb = await create(ann, "/api/embs", { title: "e" });
    await facts("an embedded part", added("/api/embs", ownEmb, (f) => ({ scan: f })), (r) => last(r.pages)?.scan);
    const opened = await facts("a creating event", at("/api/leds", (f) => ({ title: "l", proof: f })), (r) => r.proof);
    // The outbox relay delivers the event after the answer.
    let folded;
    for (let i = 0; i < 50 && !folded; i++) {
      folded = await told("/api/projections/led_proof/" + opened.path.split("/").pop(), (r) => r.proof);
      if (!folded) await new Promise((next) => setTimeout(next, 200));
    }
    check("name: cleaned in a row folded from the event", folded?.name === "b.txt", { folded });
    check("facts: a row folded from the event", folded?.url === opened.f.url && folded?.size === opened.f.size, { folded });

    // A kept key keeps its facts: the client's are not taken on a later save.
    await act(plain.path + "/update", { title: "r", many: [], atts: [], main: { ...forged(plain.f), name: "c.txt" } });
    const again = await told(plain.path, (r) => r.main);
    check("facts: a kept file", J([again?.url, again?.size]) === J([plain.f.url, plain.f.size]), { again });

    check("name: a kept file keeps it", again?.name === "b.txt", { again });

    for (const [sent, shown] of [
      ["C:\\Users\\ann\\scan.pdf", "scan.pdf"], ["../../etc/passwd", "passwd"],
      ["a\u0007\u200B\u2028b.txt", "ab.txt"], ["\u202Egpj.exe", "gpj.exe"], ["  a b.txt  ", "a b.txt"],
      ["..", undefined], ["x/", undefined], ["\u202E", undefined], ["", undefined],
      ["😀".repeat(300), "😀".repeat(255)], ['<b>"&.txt', '<b>"&.txt'],
    ]) {
      const f = await upload(ann);
      const id = await create(ann, "/api/rels", { title: "r", many: [], atts: [], main: { ...f, name: sent } });
      const seen = await told("/api/rels/" + id, (r) => r.main);
      check("name: " + J(sent).slice(0, 40) + " is shown as " + J(shown)?.slice(0, 40), seen?.key === f.key && seen.name === shown, { seen });
    }
    const slashed = await upload(ann, "..\\..\\evil\u202E.txt");
    check("name: an upload answers the cleaned one", slashed.name === "evil.txt", { slashed });

    // A row stored before a file kept its name has none, and no save gives it one.
    const relId = plain.path.split("/").pop();
    await query("update work.rels set main = main - 'name' where id = $1", [relId]);
    const nameless = await told(plain.path, (r) => r.main);
    await act(plain.path + "/update", { title: "r", many: [], atts: [], main: { ...plain.f, name: "late.txt" } });
    const still = await told(plain.path, (r) => r.main);
    check("name: a file stored without one has none", nameless?.key === plain.f.key && !("name" in nameless) && !("name" in still), { nameless, still });

    // The mask hides the whole file, its name with it.
    const sealed = await upload(ann, "salary of bo.pdf");
    const sealedAt = "/api/docs/" + (await create(ann, "/api/docs", { title: "s", sealed }));
    const cleared_ = await send(ann, "GET", sealedAt);
    const uncleared_ = [await send(annUncleared, "GET", sealedAt), await send(annUncleared, "GET", "/api/docs")];
    check("name: a mask hides it", cleared_.body?.sealed?.name === "salary of bo.pdf"
      && uncleared_.every((r) => r.status === 200) && uncleared_[0].body.sealed === null && !J(uncleared_).includes("salary of bo"), { cleared_, uncleared_ });

    // Nothing but the file's own value holds the name, so it goes with the file.
    const personal = await upload(ann, "bo kowalski.pdf");
    const holder = "/api/rels/" + (await create(ann, "/api/rels", { title: "r", many: [], atts: [], main: personal }));
    const tables = (await query("select table_schema || '.' || table_name as t from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')")).rows;
    const holding = async () => {
      const found = [];
      for (const { t } of tables) {
        if ((await query(`select 1 from ${t} r where r::text like '%kowalski%' limit 1`)).rows.length > 0) found.push(t);
      }
      return found;
    };
    const named = await holding();
    await act(holder + "/update", { title: "r", many: [], atts: [], main: null });
    check("name: erased with the file", J(named) === J(["work.rels"]) && (await holding()).length === 0, { named, after: await holding() });

    // A row stored before the server wrote the address answers the right one.
    await query(`update work.rels set main = jsonb_set(main, '{url}', '"https://evil.example/old"') where id = $1`, [plain.path.split("/").pop()]);
    const old = await told(plain.path, (r) => r.main);
    check("facts: the address of a file stored with another", old?.url === plain.f.url, { old });

    for (const [shape, path, body] of [
      ["table", "/api/rels", (f) => ({ title: "x", many: [], atts: [], main: f })],
      ["document", "/api/docs", (f) => ({ title: "x", body: f })],
      ["embedded", "/api/embs", (f) => ({ title: "x", body: f })],
      ["event", "/api/leds", (f) => ({ title: "x", proof: f })],
    ]) {
      const count = async () => (await send(bo, "GET", path)).body;
      const before = JSON.stringify(await count());
      const answers = [];
      const foreign = await upload(gus);
      const private_ = await upload(bo);
      for (const f of [foreign, private_, { ...spare, key: spare.key.slice(0, -1) + (spare.key.endsWith("0") ? "1" : "0") }]) {
        answers.push((await send(ann, "POST", path, body(f))).status);
      }
      const after = JSON.stringify(await count());
      check("attach: a " + shape + " row takes no key from another tenant, another uploader or nobody",
        answers.every((s) => s >= 400 && s < 500) && before === after, { answers });
    }

    // The same on a row that is stored already, whose other keys are kept.
    const held = await upload(ann);
    for (const [shape, path, first, act_, body] of [
      ["table", "/api/rels", { title: "h", many: [], atts: [], main: held }, "update", (f) => ({ title: "h", many: [], atts: [], main: f })],
      ["table's part", "/api/rels", { title: "h", many: [], atts: [] }, "add_page", (f) => ({ scan: f, att: { note: "n", file: spare } })],
      ["document", "/api/docs", { title: "h", body: held }, "put_body", (f) => ({ file: f })],
      ["embedded", "/api/embs", { title: "h", body: held }, "update", (f) => ({ title: "h", body: f })],
      ["event", "/api/leds", { title: "h", proof: held }, "swap", (f) => ({ other: f })],
    ]) {
      const at = path + "/" + (await create(ann, path, first));
      const before = J(await told(at, (r) => r));
      const answers = [];
      for (const f of [await upload(gus), await upload(bo)]) answers.push((await send(ann, "POST", at + "/" + act_, body(f))).status);
      check("attach: an update of a " + shape + " row takes no key from another tenant or another uploader",
        answers.every((s) => s >= 400 && s < 500) && before === J(await told(at, (r) => r)), { answers });
    }
    // A key the row holds where the caller may not see it is not theirs to show elsewhere.
    const salary = await upload(ann);
    const hides = "/api/docs/" + (await create(ann, "/api/docs", { title: "s", sealed: salary }));
    const moved = await send({ ...ann, id: "una", cleared: false }, "POST", hides + "/put_body", { file: salary });
    check("attach: a key the row hides from the writer is not taken into another field",
      moved.status >= 400 && moved.status < 500 && !(await told(hides, (r) => r.body)), { moved });

    const nobodys = { ...spare, key: spare.key.slice(0, -1) + (spare.key.endsWith("0") ? "1" : "0") };
    for (const [by, path] of [
      ["a workflow", "/api/workflows/keep"],
      ["a handler", "/api/keep_it"],
      ["a hand-written handler", "/api/keep_by_hand"],
    ]) {
      const of = await create(ann, "/api/rels", { title: "k", many: [], atts: [] });
      const raise = (f) => send(ann, "POST", path, { rel: of, file: forged(f) });
      const keptFile = async () => told("/api/projections/kept_file/" + of, (r) => r.file);
      const refused = [];
      for (const f of [await upload(gus), await upload(bo), nobodys]) refused.push((await raise(f)).status);
      // A delivery takes a moment, so a file that got through would show by now.
      await new Promise((next) => setTimeout(next, 1000));
      check("raised: " + by + " sends on no key from another tenant, another uploader or nobody",
        refused.every((s) => s >= 400 && s < 500) && !(await keptFile()), { refused, kept: await keptFile() });
      const mine = await upload(ann);
      const answer = await raise(mine);
      let seen;
      for (let i = 0; i < 50 && !seen; i++) {
        seen = await keptFile();
        if (!seen) await new Promise((next) => setTimeout(next, 200));
      }
      check("raised: " + by + " sends on the server's own facts",
        answer.status < 300 && ["url", "key", "contentType", "size"].every((k) => seen?.[k] === mine[k]), { answer, mine, seen });
    }

    const twice = async (user) => (await send(user, "POST", "/api/workflows/hold_twice", { f: await upload(ann) })).status;
    const cleared = await twice(ann);
    const embs = async () => (await query("select count(*)::int as n from work.embs")).rows[0].n;
    const before = await embs();
    const uncleared = await twice(annStaff);
    check("transaction: a row saved in it holds its key before it commits",
      cleared < 300 && uncleared >= 400 && uncleared < 500 && (await embs()) === before, { cleared, uncleared });

    const kept = await upload(bo);
    const row = await create(bo, "/api/rels", { title: "k", many: [], atts: [], main: kept });
    const update = await send(ann, "POST", "/api/rels/" + row + "/update", { title: "k2", many: [], atts: [], main: kept });
    const gone = await send(ann, "GET", "/api/rels/" + row);
    check("kept: another writer's update keeps the row's key",
      update.status === 204 && gone.body?.title === "k2" && gone.body?.main?.key === kept.key, { update, gone });

    // With table scans priced out, the plan shows what an index can answer,
    // whatever the size of the tables.  `rels` holds a list of files, stored as
    // `jsonb[]`: no index answers for it, so its table is read whole and its
    // other file columns have no index either.
    // The event log is given rows, because on a short one its primary key, which
    // leads with the stream type, is the cheaper way in.
    await query(`insert into work.work_events (stream_type, stream_id, version, type, data)
      select 'Led', gen_random_uuid(), 1, 'Opened', jsonb_build_object('proof', jsonb_build_object('key', 'other-' || i))
      from generate_series(1, 5000) i`);
    await query("vacuum analyze work.work_events");
    const read = new Set();
    const whole = [];
    await query("set enable_seqscan = off");
    for (const lookup of lookups) {
      const plan = (await query("explain " + lookup)).rows.map((r) => r["QUERY PLAN"]).join("\n");
      for (const [name] of plan.matchAll(/\w+_file_idx\b/g)) read.add(name);
      // Read whole: every row passes the filter, by whichever scan reaches them.
      for (const node of plan.split("->")) {
        const table = /Scan (?:using \w+ )?on (\w+)/.exec(node)?.[1];
        if (table && /Filter: .*'key'/.test(node) && !/(Index|Recheck) Cond:/.test(node)) whole.push(table);
      }
    }
    await query("reset enable_seqscan");
    const exist = (await query("select indexname from pg_indexes where indexname like '%\\_file\\_idx'")).rows.map((r) => r.indexname);
    const want = [
      "docs_data_file_idx", "embs_body_file_idx", "embs_pages_file_idx", "mines_pic_file_idx", "notes_body_file_idx",
      "pages_att_file_file_idx", "pages_scan_file_idx", "pubs_photo_file_idx", "pubs_sealed_file_idx", "rel_atts_file_file_idx", "work_events_data_file_idx",
    ];
    check("index: the lookup reads one in every table but the one with a list of files",
      J([...read].sort()) === J(want), { read: [...read].sort() });
    check("index: the table with a list of files is the one read whole", J([...new Set(whole)]) === J(["rels"]), { whole });
    check("index: none goes unread", J(exist.sort()) === J(want), { exist });
  } catch (err) {
    check("harness", false, err instanceof Error ? err.stack : String(err));
  }
  return checks;
}

function entrySource(dir) {
  return `
${MIGRATOR_IMPORT}
import { drizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import * as schema from ${J(join(dir, "host/schema.ts"))};
import { bootApp } from ${J(join(dir, "host/boot.ts"))};

export async function boot() {
  const db = new PGlite();
  ${applyMigrationsStmt(dir, "db")}
  const { app, stop } = await bootApp(drizzle(db, { schema }), { infra: "in-process" });
  return { db, app, stop };
}
`;
}

const BUCKET = "file-access";

/** The hand-written body of `KeepByHand`: it raises the event with the file it was sent. */
const KEEP_BY_HAND = `import type { KeepByHandCtx, KeepByHandRequest } from "./keep-by-hand-handler-contract";

export async function keepByHandImpl(request: KeepByHandRequest, ctx: KeepByHandCtx): Promise<void> {
  ctx.emit({ type: "Kept", rel: request.rel, file: request.file });
}
`;

/** Generate the model into `genDir`, on the named persistence and object store. */
function generate(genDir, persistence, store = "localDisk") {
  const src = join(genDir, "system.ddd");
  const model = readFileSync(join(HERE, "file-access.ddd"), "utf8").replace(
    "storage uploads { type: localDisk }",
    store === "s3" ? `storage uploads { type: s3, config: { bucket: "${BUCKET}" } }` : "storage uploads { type: localDisk }",
  );
  writeFileSync(src, persistence === "mikroorm"
    ? model.replace("platform: node", "platform: node { persistence: mikroorm }")
    : model);
  mkdirSync(join(genDir, "api/work"), { recursive: true });
  writeFileSync(join(genDir, "api/work/keep-by-hand-handler-impl.ts"), KEEP_BY_HAND);
  execFileSync("node", [join(REPO, "bin/cli.js"), "generate", "system", src, "-o", genDir], { stdio: "pipe" });
  return join(genDir, "api");
}

/** The queries the emitted file store finds a key's holders with, a literal in
 *  place of the key. */
function lookupsOf(dir) {
  const store = readFileSync(join(dir, "host/files.store.ts"), "utf8");
  const drizzle = [...store.matchAll(/execute\(sql`([^`]+)`\)/g)].map((m) => m[1].replaceAll("${key}", "'k'"));
  const mikro = [...store.matchAll(/execute\(("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]).replaceAll("?::text", "'k'::text"));
  return [...drizzle, ...mikro];
}

/** The checks on the drizzle build, in process over PGlite: all of them on a local
 *  disk, then what a download answers on S3. */
export async function runFileAccessChecks() {
  const disk = await onDrizzle("localDisk", (app) => fileAccessChecks({ persistence: "drizzle", ...app }));
  const checks = [];
  const s3 = await startS3({ resources: [{ name: "files", bucket: BUCKET }] });
  const env = Object.fromEntries(Object.keys(s3.env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, s3.env);
  try {
    await onDrizzle("s3", (app) =>
      answerChecks({ ...app, check: (name, ok, detail) => checks.push({ name: `${name} (s3)`, ok: !!ok, detail }) }));
  } finally {
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await s3.stop();
  }
  return [...disk, ...checks];
}

/** Boot the drizzle build with its objects on `store`, and hand `body` the ways in. */
async function onDrizzle(store, body) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-files-"));
  const workDir = join(HERE, ".work", "file-access");
  mkdirSync(workDir, { recursive: true });
  const filesDir = process.env.FILES_DIR;
  process.env.FILES_DIR = join(genDir, "uploads");
  let db;
  let stop;
  try {
    const entry = join(workDir, "entry.mts");
    const bundle = join(workDir, `bundle-${Date.now()}.mjs`);
    const dir = generate(genDir, "drizzle", store);
    writeFileSync(entry, entrySource(dir));
    await build({ entryPoints: [entry], outfile: bundle, bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", logLevel: "warning" });
    const booted = await (await import(pathToFileURL(bundle).href)).boot();
    db = booted.db;
    stop = booted.stop;
    return await body({
      lookups: lookupsOf(dir),
      call: (path, init) => booted.app.fetch(new Request(`http://x${path}`, init)),
      query: (text, params) => db.query(text, params),
    });
  } finally {
    await stop?.();
    await db?.close().catch(() => undefined);
    if (filesDir === undefined) delete process.env.FILES_DIR;
    else process.env.FILES_DIR = filesDir;
    rmSync(genDir, { recursive: true, force: true });
  }
}

/** The checks on the MikroORM build: a server process over the Postgres at
 *  `databaseUrl`, whose tables are dropped first. */
export async function runFileAccessChecksOnMikroorm({ databaseUrl, port }) {
  const genDir = mkdtempSync(join(tmpdir(), "loom-files-mk-"));
  let server;
  let client;
  try {
    const dir = generate(genDir, "mikroorm");
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: "pipe" });
    await resetDatabase(databaseUrl);
    await waitForPortFree(port);
    server = spawn("npm", ["run", "dev"], {
      cwd: dir,
      stdio: "pipe",
      detached: true,
      env: { ...process.env, DATABASE_URL: databaseUrl, PORT: String(port), FILES_DIR: join(genDir, "uploads") },
    });
    let log = "";
    server.stdout.on("data", (d) => { log += d; });
    server.stderr.on("data", (d) => { log += d; });
    const exited = new Promise((_, reject) => server.on("exit", (code) => reject(new Error(`the server exited early (code ${code})\n${log.slice(-2000)}`))));
    await Promise.race([waitForPort(port, 90_000), exited]);
    client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    return await fileAccessChecks({
      persistence: "mikroorm",
      lookups: lookupsOf(dir),
      call: (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init),
      query: (text, params) => client.query(text, params),
    });
  } finally {
    await client?.end().catch(() => undefined);
    await stopServer(server);
    rmSync(genDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const checks = process.argv.includes("--mikroorm")
    ? await runFileAccessChecksOnMikroorm({
        databaseUrl: process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app",
        port: Number(process.env.PORT ?? 8126),
      })
    : await runFileAccessChecks();
  for (const c of checks) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`${checks.length - failed}/${checks.length} file-access checks passed`);
  process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}
