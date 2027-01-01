// A save compares with the rows as its request loaded them (`rowsBefore` in
// `kit/node/platform/gate.ts`), and a load takes them from an earlier one where it can
// (`kit/node/platform/kept-rows.ts`), on a real Postgres with each node persistence adapter.
// `Plain` has no version, `Guarded` is `optimisticallyConcurrent`:
//
//   once       a change of the root reads each table below it once, for one line as for twenty
//   again      three commands of one transaction that leave the parts alone read them once with
//              a version, and twice without: the second time under the lock of the first save.
//              One that changed them has the next one read them again, as they are stored
//   reloaded   a row that is loaded again before its change is saved keeps that change
//   twice      two commands of one transaction save one row: the second save is compared
//              with what the first one stored
//   undone     what a save in a rolled-back savepoint stored is not there for the next one
//   overtaken  another writer commits between the load and the save: its line stays beside what
//              the save changed; with `optimisticallyConcurrent` the save answers 409
//   orphaned   the other writer deleted the line that the save adds a part to, or changes: it
//              stays deleted, and the save answers 404, as for a row that is gone
//   between    another writer commits between two loads of one transaction: the second one
//              answers what it stored
//   overlaps   a hand-written body reads a row while it saves it: the older rows the read
//              found do not come back with the next save (Drizzle refuses such a read)
//   deleted    the row is gone by the time of the save: 404
//
//   DATABASE_URL=… node kept-rows.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { booted, idOf, query } from "./keyed-isolation.mjs";
import { recorder } from "./part-batches.mjs";

/** `Plain` and `Guarded` differ in their row version only. */
const aggregate = (name, is, part = "") => `
      aggregate ${name}${is} {
        name: string
        tags: Note[]
        contains lines: ${part}Line[]
        entity ${part}Line { sku: string  notes: Note[]  contains subs: ${part}Sub[] }
        entity ${part}Sub { n: int }
        create(name: string) { name := name }
        operation rename(name: string) { name := name }
        operation touch() { name := name + "." }
        operation put(sku: string) {
          lines += ${part}Line { sku: sku, notes: [Note { text: sku }], subs: [${part}Sub { n: 1 }] }
          tags += Note { text: sku }
        }
        operation deepen(line: ${part}Line id) { let l = lines.get(line)  l.subs += ${part}Sub { n: 2 } }
        operation only(sku: string) { lines := lines.where(l => l.sku == sku) }
        destroy { }
      }`;

const MODEL = `
system Kept {
  subdomain S {
    context Store has handlers {
      error Refused { why: string }
      valueObject Note { text: string }${aggregate("Plain", "")}${aggregate("Guarded", " is optimisticallyConcurrent", "Guarded")}
      command Reload { id: Plain id }
      commandHandler PutThenReload(c: Reload) {
        let first = Plain.get(c.id)
        first.put("new")
        let second = Plain.get(c.id)
        second.rename("again")
      }
      command RetitleGuarded { id: Guarded id  name: string }
      commandHandler RetitleGuarded(c: RetitleGuarded) { let p = Guarded.get(c.id)  p.rename(c.name) }
      workflow ThriceGuarded transactional: default {
        create(id: Guarded id) {
          send RetitleGuarded { id: id, name: "1" }  send RetitleGuarded { id: id, name: "2" }  send RetitleGuarded { id: id, name: "3" }
        }
      }
      command Put { id: Plain id }
      commandHandler Put(c: Put) { let p = Plain.get(c.id)  p.put("new") }
      command Rename { id: Plain id  name: string }
      commandHandler Rename(c: Rename) { let p = Plain.get(c.id)  p.rename(c.name) }
      workflow Thrice transactional: default {
        create(id: Plain id) {
          send Rename { id: id, name: "1" }  send Rename { id: id, name: "2" }  send Rename { id: id, name: "3" }
        }
      }
      workflow PutTwice transactional: default {
        create(id: Plain id) { send Rename { id: id, name: "1" }  send Put { id: id }  send Put { id: id } }
      }
      command Look { id: Plain id }
      commandHandler Look(c: Look): int { let p = Plain.get(c.id)  return p.lines.count }
      workflow LookThenPut transactional: default {
        create(id: Plain id, other: Plain id) {
          send Look { id: id }  send Rename { id: other, name: "slow" }  send Put { id: id }
        }
      }
      command OnlyA { id: Plain id }
      commandHandler OnlyA(c: OnlyA) { let p = Plain.get(c.id)  p.only("a") }
      workflow Twice transactional: default {
        create(id: Plain id) { send Put { id: id }  send OnlyA { id: id } }
      }
      command ClearRefused { id: Plain id }
      commandHandler ClearRefused(c: ClearRefused): int or Refused extern;
      command Overlap { id: Plain id  wait: int }
      commandHandler Overlap(c: Overlap): int extern;
      command Clear { id: Plain id }
      commandHandler Clear(c: Clear): int { let p = Plain.get(c.id)  p.only("none")  return 1 }
      workflow Undone transactional: default {
        create(id: Plain id): int {
          let refused = send ClearRefused { id: id }
          match refused {
            int n => { return n }
            Refused r => { let cleared = send Clear { id: id }  return cleared }
          }
        }
      }
    }
  }
  api A has routes(of: S) { route POST "/reload" send Store.Reload  route POST "/overlap" send Store.Overlap }
  storage pg { type: postgres }
  resource st { for: Store, kind: state, use: pg }
  deployable d { platform: __PLATFORM__ contexts: [Store] resources: [st] serves: A port: 4000 }
}
language Domain {
  term Plain { plural: Plains } term Guarded { plural: Guardeds }
  term Line { plural: Lines } term Sub { plural: Subs }
  term GuardedLine { plural: GuardedLines } term GuardedSub { plural: GuardedSubs }
}
`;

/** Clears the lines and saves, then answers its declared error. */
const REFUSED = `
import type { ClearRefusedCtx, ClearRefusedRequest, ClearRefusedResult } from "./clear-refused-handler-contract";
import { onlyPlain } from "./plain.gates";
export async function clearRefusedImpl(request: ClearRefusedRequest, ctx: ClearRefusedCtx): Promise<ClearRefusedResult> {
  const { plains } = ctx.repositories;
  await plains.save(await onlyPlain(ctx.work, await plains.getById(request.id), "none"));
  return { type: "Refused", why: "undone" };
}
`;

/** Reads the row and saves it `wait` milliseconds later, then changes what the read answered.
 *  Both change the root alone, so the save is over before the read has all its tables. */
const OVERLAP = `
import type { OverlapCtx, OverlapRequest, OverlapResult } from "./overlap-handler-contract";
import { touchPlain } from "./plain.gates";
export async function overlapImpl(request: OverlapRequest, ctx: OverlapCtx): Promise<OverlapResult> {
  const { plains } = ctx.repositories;
  const first = await touchPlain(ctx.work, await plains.getById(request.id));
  const save = async () => {
    if (request.wait > 0) await new Promise((r) => setTimeout(r, request.wait));
    await plains.save(first);
  };
  const [read] = await Promise.all([plains.getById(request.id), save()]);
  await plains.save(await touchPlain(ctx.work, read));
  return 1;
}
`;

async function checkKept(databaseUrl, persistence) {
  const dir = mkdtempSync(join(tmpdir(), "loom-kept-"));
  const [sent, preload] = [join(dir, "sent"), join(dir, "record.mjs")];
  writeFileSync(sent, "");
  writeFileSync(preload, recorder(sent));
  const vars = { NODE_OPTIONS: `--import ${preload}` };
  const write = (deployable) => {
    for (const [name, text] of Object.entries({ "clear-refused": REFUSED, overlap: OVERLAP }))
      writeFileSync(join(deployable, `store/${name}-handler-impl.ts`), text);
  };
  try {
    return await booted(databaseUrl, persistence, MODEL, { dir: "d", name: "kept_rows", vars, write }, async ({ url, post, send, check, log }) => {
      const made = async (path, skus) => {
        const id = idOf(await post(path, { name: "n" }));
        for (const sku of skus) {
          const res = await post(`${path}/${id}/put`, { sku });
          if (res.status >= 300) throw new Error(`put: ${res.status} ${res.body}\n${log()}`);
        }
        return id;
      };
      const linesOf = async (path, id) => JSON.parse((await send("GET", `${path}/${id}`)).body).lines.map((l) => l.sku).sort().join(" ");

      const reads = async (path, body, part = "") => {
        writeFileSync(sent, "");
        const { status } = await post(path, body);
        const all = readFileSync(sent, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
        const from = (table) => all.filter((s) => /^select/i.test(s) && new RegExp(`from [^ ]*"${table}"`).test(s.replace(/\(SELECT.*?\) as/g, ""))).length;
        return { status, statements: all.length, lines: from(`${part}lines`), subs: from(`${part}subs`) };
      };
      const small = await reads(`/plains/${await made("/plains", ["a"])}/rename`, { name: "x" });
      const large = await reads(`/plains/${await made("/plains", Array.from({ length: 20 }, (_, i) => `s${i}`))}/rename`, { name: "x" });
      check(
        `once: a rename reads the lines and what is in them once, in ${small.statements} statements for one line and ${large.statements} for twenty`,
        [small, large].every((r) => r.status < 300 && r.lines === 1 && r.subs === 1) && small.statements === large.statements,
        { small, large, log: log() },
      );

      const thrice = await reads("/workflows/thrice", { id: await made("/plains", ["a", "b"]) });
      check("again: three renames in one transaction read the lines and what is in them twice", thrice.status < 300 && thrice.lines === 2 && thrice.subs === 2, { thrice, log: log() });
      const versioned = await reads("/workflows/thrice_guarded", { id: await made("/guardeds", ["a", "b"]) }, "guarded_");
      check("again: with a version they read them once", versioned.status < 300 && versioned.lines === 1 && versioned.subs === 1, { versioned, log: log() });
      const grown = await made("/plains", ["a"]);
      const putTwice = await reads("/workflows/put_twice", { id: grown });
      check("again: the lines are read again once one of them was added, and both are stored", putTwice.status < 300 && putTwice.lines === 3 && (await linesOf("/plains", grown)) === "a new new", { putTwice, lines: await linesOf("/plains", grown), log: log() });

      const again = await made("/plains", ["a"]);
      const reloaded = await post("/reload", { id: again });
      check("reloaded: a line added before the row is loaded again is stored", reloaded.status < 300 && (await linesOf("/plains", again)) === "a new", { reloaded, lines: await linesOf("/plains", again), log: log() });

      const two = await made("/plains", ["a", "b"]);
      const both = await post("/workflows/twice", { id: two });
      check("twice: the second save takes away the line the first one added", both.status < 300 && (await linesOf("/plains", two)) === "a", { both, lines: await linesOf("/plains", two), log: log() });

      const undone = await made("/plains", ["a", "b"]);
      const cleared = await post("/workflows/undone", { id: undone });
      check("undone: the lines a rolled-back save had deleted are deleted by the next one", cleared.status < 300 && (await linesOf("/plains", undone)) === "", { cleared, lines: await linesOf("/plains", undone), log: log() });

      /** Sends `only a`, or another operation, for the row and, once its save waits for the row's lock, commits what
       *  `other` did: another writer that finished between the load and the save. */
      const overtaken = async (path, id, other, [op, body] = ["only", { sku: "a" }]) => {
        const client = new pg.Client({ connectionString: url });
        await client.connect();
        try {
          await client.query("begin");
          await client.query(other);
          const answer = post(`${path}/${id}/${op}`, body);
          for (let waiting = 0, tries = 0; waiting === 0; tries++) {
            if (tries > 200) throw new Error(`the save never waited for the row: ${JSON.stringify(await answer)}`);
            await new Promise((r) => setTimeout(r, 25));
            waiting = (await query(url, "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"))[0].n;
          }
          await client.query("commit");
          return await answer;
        } finally {
          await client.end();
        }
      };
      const added = (table, part, owner, id, set) => `update store.${table} set ${set} where id = '${id}';
        insert into store.${part} (id, ${owner}, sku) values (gen_random_uuid(), '${id}', 'theirs')`;

      const plain = await made("/plains", ["a", "b"]);
      const last = await overtaken("/plains", plain, added("plains", "lines", "plain_id", plain, "name = 'theirs'"));
      check("overtaken: the save takes away the line it was asked to, and the one another writer added stays", last.status < 300 && (await linesOf("/plains", plain)) === "a theirs", { last, lines: await linesOf("/plains", plain), log: log() });

      const guarded = await made("/guardeds", ["a", "b"]);
      const refused = await overtaken("/guardeds", guarded, added("guardeds", "guarded_lines", "guarded_id", guarded, "name = 'theirs', row_version = row_version + 1"));
      check("overtaken: with a row version the save answers 409 and the other writer's lines stay", refused.status === 409 && (await linesOf("/guardeds", guarded)) === "a b theirs", { refused, lines: await linesOf("/guardeds", guarded), log: log() });

      const orphaned = await made("/plains", ["a", "b"]);
      const [line] = JSON.parse((await send("GET", `/plains/${orphaned}`)).body).lines;
      const orphan = await overtaken("/plains", orphaned, `update store.plains set name = 'theirs' where id = '${orphaned}'; delete from store.lines where id = '${line.id}'`, ["deepen", { line: line.id }]);
      check("orphaned: a part added to a line that another writer deleted answers 404, and the line stays deleted", orphan.status === 404 && (await linesOf("/plains", orphaned)) === "b", { orphan, lines: await linesOf("/plains", orphaned), log: log(300) });

      // The rename in between waits, long enough for the other writer to commit.
      await query(url, `create function store.slow() returns trigger language plpgsql as $f$ begin
          if new.name = 'slow' then perform pg_sleep(1); end if; return new; end $f$;
        create trigger slow before update on store.plains for each row execute function store.slow()`);
      const looked = await made("/plains", ["a"]);
      const answer = post("/workflows/look_then_put", { id: looked, other: await made("/plains", []) });
      await new Promise((r) => setTimeout(r, 400));
      await query(url, added("plains", "lines", "plain_id", looked, "name = 'theirs'"));
      const put = await answer;
      check("between: the second load answers the line another writer added", put.status < 300 && (await linesOf("/plains", looked)) === "a new theirs", { put, lines: await linesOf("/plains", looked), log: log() });
      const lost = [];
      for (let i = 0; i < 40; i++) {
        const id = await made("/plains", ["a"]);
        const { status } = await post("/overlap", { id, wait: i % 8 });
        const { name } = JSON.parse((await send("GET", `/plains/${id}`)).body);
        const whole = status < 300 ? name === "n.." : persistence === "drizzle" && status === 500 && name === "n";
        if (!whole) lost.push({ wait: i % 8, status, name });
      }
      check("overlaps: a read under way during a save does not take its change back, in 40 runs", lost.length === 0, { lost: lost.length, first: lost.slice(0, 3), log: log(300) });

      const gone = await made("/plains", ["a", "b"]);
      const late = await overtaken("/plains", gone, `delete from store.plains where id = '${gone}'`);
      check("deleted: a save of a row that is gone answers 404", late.status === 404 && (await send("GET", `/plains/${gone}`)).status === 404, { late, log: log() });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Print the checks for both adapters; returns how many failed. */
export async function reportKeptRows(databaseUrl) {
  process.stdout.write("\n▶ kept-rows  [drizzle and mikroorm]\n");
  const run = (persistence) => checkKept(databaseUrl, persistence);
  let failed = 0;
  for (const c of (await Promise.all([run("drizzle"), run("mikroorm")])).flat()) {
    if (!c.ok) failed++;
    process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
  }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportKeptRows(url)) === 0 ? 0 : 1);
}
