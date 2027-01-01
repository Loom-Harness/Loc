// Two requests at once that change the same rows, booted on a real Postgres with each
// node persistence adapter (one connection, as PGlite has, never deadlocks):
//
//   swapped   two handlers that name the same two rows in opposite order write them
//             in one order, so the second waits for the first and then finds that its
//             rows are stale                               → `src/ir/plan/save-order.ts`
//   unique    rows of an aggregate with a `unique` key are written in the body's
//             order, whichever id is lower
//   deadlock  one transaction over two commands has no such order: one request is
//             refused with 409 `problem.concurrent-write`, nothing of it is stored, and
//             it runs when it is sent again                → `src/ir/plan/refused-commit.ts`
//   refused   a `serializable` handler that loses answers the same
//   effects   one that may have changed a stored file before that says so
//   forms     two rows are written together however the aggregate is stored: as a row,
//             with its parts embedded, as a document, as its events
//   tenant    rows changed inside a `with currentTenant` block are written together as
//             the block's caller: they are stored, and their events are raised, in its
//             tenant; a row of the caller's own tenant is not found there
//   referred  requests that each store a row pointing at one customer and then change that
//             customer: a save, with a precondition or without, waits for no one's foreign
//             key, so none deadlock
//   caught    a hand-written body catches the failure of two saves: the row that had been
//             stored is refused until it is loaded again, and its change is stored once;
//             a row read while it is saved keeps the change of that save
//   databases with two databases, two rows of either are written together
//   apart     a refused workflow whose command to the other database has already
//             committed says so, and does not say that it can be sent again (drizzle)
//
//   DATABASE_URL=… node save-order.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startTestIssuer } from "../support/bearer.mjs";
import { booted, idOf, query } from "./keyed-isolation.mjs";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "save-order.ddd");

const checkSaves = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, readFileSync(MODEL, "utf8"), { dir: "d", name: "save_order" }, async ({ url, post, check, log }) => {
    const wallet = async (name) => idOf(await post("/wallets", { name, bal: 0 }));
    const a = await wallet("a");
    const b = await wallet("b");
    const balances = async () => (await query(url, "select bal from ledger.wallets order by name")).map((r) => r.bal);
    // Holds each row long enough for the two requests to overlap.
    await query(url, `create function ledger.hold() returns trigger language plpgsql as $f$ begin
        perform pg_sleep(0.5); return new; end $f$;
      create trigger hold after update on ledger.wallets for each row execute function ledger.hold()`);
    const deadlocks = async () => Number((await query(url, "select deadlocks from pg_stat_database where datname = current_database()"))[0].deadlocks);

    const swaps = await Promise.all([post("/swap", { a, b, n: 1 }), post("/swap", { a: b, b: a, n: 1 })]);
    const codes = swaps.map((r) => r.status).sort();
    const overtaken = swaps.filter((r) => r.status === 409).map((r) => JSON.parse(r.body).code);
    check(
      "swapped: two handlers that change two rows in opposite order do not deadlock",
      codes[0] === 204 && codes[1] === 409 && overtaken[0] === "problem.version-conflict" && (await balances()).reduce((x, y) => x + y) === 0 && (await deadlocks()) === 0,
      { swaps, deadlocks: await deadlocks(), log: log() },
    );

    // Ids grow with time, so the row that gives up its code has the lower one once and
    // the higher one once.
    const seat = async (code) => idOf(await post("/seats", { code }));
    const lowGives = [await seat("s1"), await seat("t1")];
    const highGives = [await seat("t2"), await seat("s2")].reverse();
    const seated = [];
    for (const [[from, to], code] of [[lowGives, "s1"], [highGives, "s2"]])
      seated.push((await post("/reseat", { from, to, code })).status);
    check("unique: a row may take the value another gives up in the same handler", seated.every((s) => s === 204), { seated, log: log() });

    /** Two requests at once of which the database refuses one; both answers, the loser last. */
    const contend = async (first, second) => {
      const before = await balances();
      const [x, y] = await Promise.all([first(), second()]);
      const [won, lost, again] = x.status === 409 ? [y, x, first] : [x, y, second];
      return { won, lost, again, before, after: await balances() };
    };
    const refused = (lost) => {
      if (lost.status !== 409) return undefined;
      const { code, detail } = JSON.parse(lost.body);
      return code === "problem.concurrent-write" ? detail : undefined;
    };

    const shift = await contend(
      () => post("/workflows/shift", { a, b, n: 10 }),
      () => post("/workflows/shift", { a: b, b: a, n: 1 }),
    );
    const kept = Math.abs(shift.after[0] - shift.before[0]);
    const again = await shift.again();
    check(
      "deadlock: one of two crossing workflows answers 409, stores nothing and can be sent again",
      shift.won.status === 204 && refused(shift.lost)?.endsWith("It can be sent again as it is.") && (kept === 10 || kept === 1) && again.status === 204,
      { ...shift, again, log: log() },
    );

    const reserve = () => post("/reserve", { wallet: a });
    const reserved = await contend(reserve, reserve);
    check(
      "refused: one of two serializable handlers answers 409 and stores nothing",
      reserved.won.status === 204 && refused(reserved.lost) !== undefined && reserved.after[0] === reserved.before[0] + 1,
      { ...reserved, log: log() },
    );

    const receipt = () => post("/receipt", { wallet: a });
    const filed = await contend(receipt, receipt);
    check(
      "effects: the refusal says what may have happened outside the database",
      filed.won.status === 204 && refused(filed.lost)?.endsWith("this may have happened: a stored file was changed."),
      { ...filed, log: log() },
    );
  });

const FORMS = ["Row", "Emb", "Doc", "Evt"];
const moves = (name) => `
      command Move${name} { a: ${name} id, b: ${name} id }
      commandHandler Move${name}(cmd: Move${name}) {
        let x = ${name}.get(cmd.a)
        let y = ${name}.get(cmd.b)
        x.put(0 - 1)
        y.put(1)
      }`;
const STORED = `
system SaveOrderForms {
  subdomain Bank {
    context Ledger has handlers {${["Row", "Emb", "Doc"].map((name) => `
      aggregate ${name} is optimisticallyConcurrent, has crud {
        bal: int
        operation put(n: int) { bal := bal + n }
      }`).join("")}
      event Opened { evt: Evt id }
      event Put { evt: Evt id, n: int }
      aggregate Evt persistedAs: eventLog {
        bal: int
        create(bal: int) { emit Opened { evt: id } }
        operation put(n: int) { emit Put { evt: id, n: n } }
        apply(e: Opened) { bal := 0 }
        apply(e: Put) { bal := bal + e.n }
      }${FORMS.map(moves).join("")}
    }
  }
  api BankApi has routes(of: Bank) {
    ${FORMS.map((name) => `route POST "/move-${name.toLowerCase()}" send Ledger.Move${name}`).join("\n    ")}
  }
  storage primary { type: postgres }
  resource state { for: Ledger, kind: state, use: primary, shape: { Emb: embedded, Doc: document } }
  resource log { for: Ledger, kind: eventLog, use: primary }
  deployable d { platform: __PLATFORM__ contexts: [Ledger] resources: [state, log] serves: BankApi port: 4000 }
}
language Domain { ${FORMS.map((name) => `term ${name} { plural: ${name}s }`).join(" ")} }
`;

const checkForms = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, STORED, { dir: "d", name: "save_order_forms" }, async ({ post, send, check, log }) => {
    const moved = {};
    for (const name of FORMS.map((n) => n.toLowerCase())) {
      const row = async () => idOf(await post(`/${name}s`, { bal: 0 }));
      // Ids grow with time, so the body names the higher one first.
      const [low, high] = [await row(), await row()];
      const { status } = await post(`/move-${name}`, { a: high, b: low });
      const bal = async (id) => JSON.parse((await send("GET", `/${name}s/${id}`)).body).bal;
      moved[name] = [status, await bal(high), await bal(low)].join();
    }
    check("forms: two rows are written together however they are stored", Object.values(moved).every((m) => m === "204,-1,1"), { moved, log: log() });
  });

const HOME = "00000000-0000-4000-8000-0000000000a1";
const AWAY = "00000000-0000-4000-8000-0000000000b2";
const TENANTS = `
system SaveOrderTenants {
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Bank {
    tenancy using Org
    context Directory has handlers {
      aggregate Org is optimisticallyConcurrent, has crud { name: string }
      policy { write Org requires currentUser.id == "root" }
      seed default raw {
        Org { id: "${HOME}", name: "Home" }
        Org { id: "${AWAY}", name: "Away" }
      }
    }
    context Ledger has handlers, multitenancy {
      aggregate Wallet is optimisticallyConcurrent, has crud {
        name: string
        bal: int
        operation put(n: int) { bal := bal + n  emit Moved { name: name } }
      }
      aggregate Heard is optimisticallyConcurrent, has crud { name: string }
      event Moved { name: string }
      workflow hear {
        on(e: Moved) { send CreateHeard { name: e.name } }
      }
      command Open { org: string, name: string }
      commandHandler Open(cmd: Open) {
        with currentTenant = cmd.org { let w = Wallet.create(name: cmd.name, bal: 0) }
      }
      command MoveIn { org: string, a: Wallet id, b: Wallet id }
      commandHandler MoveIn(cmd: MoveIn) {
        with currentTenant = cmd.org {
          let x = Wallet.get(cmd.a)
          let y = Wallet.get(cmd.b)
          x.put(0 - 1)
          y.put(1)
        }
      }
    }
  }
  api BankApi has routes(of: Bank) {
    route POST "/open" send Ledger.Open
    route POST "/move-in" send Ledger.MoveIn
  }
  storage primary { type: postgres }
  resource directoryState { for: Directory, kind: state, use: primary }
  resource state { for: Ledger, kind: state, use: primary }
  deployable d {
    platform: __PLATFORM__ contexts: [Directory, Ledger] resources: [directoryState, state] serves: BankApi port: 4000
    auth: required tenant: user.tenantId
  }
}
language Domain { term Org { plural: Orgs } term Wallet { plural: Wallets } term Heard { plural: Heards } term hear { plural: hears } }
`;

const checkTenantBlock = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, TENANTS, { dir: "d", name: "save_order_tenants", claims: { id: "ann", tenantId: HOME } }, async ({ url, post, check, log }) => {
    const opened = [];
    for (const [org, name] of [[AWAY, "low"], [AWAY, "high"], [HOME, "own"]]) opened.push((await post("/open", { org, name })).status);
    const rows = () => query(url, "select id, name, bal, tenant_id::text as tenant from ledger.wallets order by name");
    const id = Object.fromEntries((await rows()).map((w) => [w.name, w.id]));
    // Ids grow with time, so the body names the higher one first.
    const moved = await post("/move-in", { org: AWAY, a: id.high, b: id.low });
    const stored = (await rows()).map((w) => `${w.name} ${w.bal} ${w.tenant === AWAY ? "away" : "home"}`).join();
    let heard = [];
    for (let i = 0; i < 50 && heard.length < 2; i++) {
      heard = (await query(url, "select name, tenant_id::text as tenant from ledger.heards order by id")).map((h) => `${h.name} ${h.tenant === AWAY}`);
      if (heard.length < 2) await new Promise((r) => setTimeout(r, 200));
    }
    check(
      "tenant: rows changed inside a tenant block are written together as the block's caller",
      moved.status === 204 && stored === "high -1 away,low 1 away,own 0 home" && heard.sort().join() === "high true,low true",
      { opened, moved, stored, heard, log: log() },
    );
    const foreign = await post("/move-in", { org: AWAY, a: id.low, b: id.own });
    const after = (await rows()).map((w) => w.bal).join();
    check("tenant: a row of the caller's own tenant is not found there, and nothing is stored", foreign.status === 404 && after === "-1,1,0", { foreign, after, log: log() });
  });

/** The context `name` with two rows to change at once, on a deployable with two databases. */
const accounts = (name, more = "") => `
    context ${name} has handlers {
      aggregate ${name}Row is optimisticallyConcurrent, has crud {
        bal: int
        operation put(n: int) { bal := bal + n }
      }
      command Move${name} { a: ${name}Row id, b: ${name}Row id }
      commandHandler Move${name}(cmd: Move${name}) {
        let x = ${name}Row.get(cmd.a)
        let y = ${name}Row.get(cmd.b)
        x.put(0 - 1)
        y.put(1)
      }
      published command Put${name} { row: ${name}Row id }
      commandHandler Put${name}(cmd: Put${name}) {
        let x = ${name}Row.get(cmd.row)
        x.put(1)
      }${more}
    }`;
/** MikroORM refuses a command to another database
 *  (`loom.resource-several-databases-unsupported`), so its app has no such workflow. */
const two = (persistence) => `
system SaveOrderTwo {
  subdomain Bank {${accounts(
    "Main",
    persistence === "mikroorm" ? "" : `
      workflow Pay {
        create(bill: Side.SideRow id, a: MainRow id, b: MainRow id) {
          send Side.PutSide { row: bill }
          send PutMain { row: a }
          send PutMain { row: b }
        }
      }
      command PayBill { bill: Side.SideRow id, a: MainRow id, b: MainRow id }
      workflow Paid {
        create(cmd: PayBill) {
          send Side.PutSide { row: cmd.bill }
          send PutMain { row: cmd.a }
          send PutMain { row: cmd.b }
        }
      }`,
  )}${accounts("Side")}
  }
  api BankApi has routes(of: Bank) {
    route POST "/move-main" send Main.MoveMain
    route POST "/move-side" send Side.MoveSide${persistence === "mikroorm" ? "" : `
    route POST "/pay-bill" send Main.PayBill`}
  }
  storage primary { type: postgres }
  storage ledger { type: postgres }
  resource mainState { for: Main, kind: state, use: primary }
  resource sideState { for: Side, kind: state, use: ledger }
  deployable d { platform: __PLATFORM__ contexts: [Main, Side] resources: [mainState, sideState] serves: BankApi port: 4000 }
}
language Domain { term MainRow { plural: MainRows } term SideRow { plural: SideRows }${persistence === "mikroorm" ? "" : " term Pay { plural: Pays } term Paid { plural: Paids }"} }
`;

const checkTwoDatabases = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, two(persistence), { dir: "d", name: "save_order_two", extra: ["DATABASE_URL_LEDGER"] }, async ({ url, env, post, check, log }) => {
    const row = async (path) => idOf(await post(path, { bal: 0 }));
    const main = [await row("/main_rows"), await row("/main_rows")];
    const side = [await row("/side_rows"), await row("/side_rows")];
    const move = (path, [a, b], key) => post(path, { a, b }, key).then((r) => r.status);
    const moved = [
      await move("/move-main", main), await move("/move-main", main, "main-1"),
      await move("/move-side", side), await move("/move-side", side, "side-1"),
    ];
    check("databases: two rows of either database are written together, with a request key and without", moved.every((s) => s === 204), { moved, log: log() });
    if (persistence === "mikroorm") return;

    const balance = async (id) => (await query(env.DATABASE_URL_LEDGER, `select bal from side.side_rows where id = '${id}'`))[0].bal;
    await query(url, `create function main.hold() returns trigger language plpgsql as $f$ begin
        perform pg_sleep(0.5); return new; end $f$;
      create trigger hold after update on main.main_rows for each row execute function main.hold()`);
    // Each its own row of the other database, so that only the last two sends contend.
    const [a, b] = main;
    // The workflow's own route, and one that starts a workflow by its command.
    for (const path of ["/workflows/pay", "/pay-bill"]) {
      const before = await balance(side[0]);
      const paid = await Promise.all([
        post(path, { bill: side[0], a, b }),
        post(path, { bill: side[1], a: b, b: a }),
      ]);
      const lost = paid.find((r) => r.status === 409);
      const { code, detail } = lost ? JSON.parse(lost.body) : {};
      check(
        `apart: a workflow refused on ${path} names the change another database has stored`,
        paid.some((r) => r.status === 204) && code === "problem.concurrent-write" &&
          detail.endsWith("this may have happened: a change in another database was stored.") && (await balance(side[0])) === before + 1,
        { paid, log: log() },
      );
    }
  });

const CAUGHT = `
system Caught {
  subdomain S {
    context Store has handlers {
      event Paid { purse: Purse id  n: int }
      aggregate Purse is optimisticallyConcurrent, has crud {
        name: string
        bal: int
        operation put(n: int) { bal := bal + n  emit Paid { purse: id, n: n } }
      }
      aggregate Note has crud { n: int }
      command AddNote { n: int }
      commandHandler AddNote(c: AddNote) { let note = Note.create(n: c.n) }
      workflow Book { on(e: Paid) { send AddNote { n: e.n } } }
      command PayBoth { a: Purse id  b: Purse id }
      commandHandler PayBoth(c: PayBoth) { let x = Purse.get(c.a)  let y = Purse.get(c.b)  x.put(1)  y.put(1) }
      command PayOne { a: Purse id  b: Purse id }
      commandHandler PayOne(c: PayOne): int extern;
      aggregate Box has crud { bal: int  operation put(n: int) { bal := bal + n } }
      // Drizzle reads the tables of a crate without parts one after the other all the same,
      // and its save asks for fewer, so the save is over first.
      aggregate Crate has crud {
        bal: int
        tags: Tag[]
        contains lines: Line[]
        contains slips: Slip[]
        contains seals: Seal[]
        entity Line { sku: string  tags: Tag[]  contains bits: Bit[] }
        entity Bit { n: int }
        entity Slip { n: int }
        entity Seal { n: int }
        operation put(n: int) { bal := bal + n }
      }
      valueObject Tag { text: string }
      command OverlapList { crate: Crate id  wait: int }
      commandHandler OverlapList(c: OverlapList): int extern;
      command Overlap { box: Box id }
      commandHandler Overlap(c: Overlap): int extern;
    }
  }
  api A has routes(of: S) { route POST "/pay-both" send Store.PayBoth  route POST "/pay-one" send Store.PayOne  route POST "/overlap" send Store.Overlap  route POST "/overlap-list" send Store.OverlapList }
  storage pg { type: postgres }
  resource st { for: Store, kind: state, use: pg }
  deployable d { platform: __PLATFORM__ contexts: [Store] resources: [st] serves: A port: 4000 }
}
language Domain { term Purse { plural: Purses } term Note { plural: Notes } term Box { plural: Boxes } term Crate { plural: Crates } term Line { plural: Lines } term Bit { plural: Bits } term Slip { plural: Slips } term Seal { plural: Seals } }
`;

/** Saves both and catches the failure.  Saves the first one alone: as it is, and loaded again.
 *  Answers how often it was refused. */
const PAY_ONE = `
import type { PayOneCtx, PayOneRequest, PayOneResult } from "./pay-one-handler-contract";
import { putPurse } from "./purse.gates";
export async function payOneImpl(request: PayOneRequest, ctx: PayOneCtx): Promise<PayOneResult> {
  const { purses } = ctx.repositories;
  const x = await putPurse(ctx.work, await purses.getById(request.a), 5);
  const y = await putPurse(ctx.work, await purses.getById(request.b), 5);
  await purses.saveAll([x, y]).catch(() => undefined);
  let refused = 0;
  await purses.save(x).catch(() => refused++);
  await purses.save(await putPurse(ctx.work, await purses.getById(request.a), 5));
  return refused;
}
`;

/** Reads a row while it is saved, and changes what the read answers. */
const OVERLAP = `
import type { OverlapCtx, OverlapRequest, OverlapResult } from "./overlap-handler-contract";
import { putBox } from "./box.gates";
export async function overlapImpl(request: OverlapRequest, ctx: OverlapCtx): Promise<OverlapResult> {
  const { boxes } = ctx.repositories;
  const x = await putBox(ctx.work, await boxes.getById(request.box), 5);
  const [read] = await Promise.all([boxes.getById(request.box), boxes.save(x)]);
  await boxes.save(await putBox(ctx.work, read, 3));
  return 1;
}
`;

/** The same with a list, and the save `wait` milliseconds into it. */
const OVERLAP_LIST = `
import type { OverlapListCtx, OverlapListRequest, OverlapListResult } from "./overlap-list-handler-contract";
import { putCrate } from "./crate.gates";
export async function overlapListImpl(request: OverlapListRequest, ctx: OverlapListCtx): Promise<OverlapListResult> {
  const { crates } = ctx.repositories;
  const x = await putCrate(ctx.work, await crates.getById(request.crate), 5);
  const save = async () => {
    if (request.wait > 0) await new Promise((r) => setTimeout(r, request.wait));
    await crates.save(x);
  };
  const [page] = await Promise.all([crates.all(1, 500, "id", "asc"), save()]);
  await crates.save(await putCrate(ctx.work, page.items.find((c) => c.id === x.id)!, 3));
  return 1;
}
`;

const HATCHES = { "pay-one": PAY_ONE, overlap: OVERLAP, "overlap-list": OVERLAP_LIST };
const writeHatches = (dir) => {
  for (const [name, text] of Object.entries(HATCHES)) writeFileSync(join(dir, `store/${name}-handler-impl.ts`), text);
};

export const checkCaught = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, CAUGHT, { dir: "d", name: "save_caught", write: writeHatches }, async ({ url, post, check, log }) => {
    const purse = async (name) => idOf(await post("/purses", { name, bal: 0 }));
    // The first one has the lower id, so it is stored before the second one fails.
    const [a, b] = [await purse("good"), await purse("bad")];
    await query(url, `create function store.refuse() returns trigger language plpgsql as $f$ begin
        if new.name = 'bad' then raise exception 'refused' using errcode = '23505'; end if; return new; end $f$;
      create trigger refuse before update on store.purses for each row execute function store.refuse()`);
    const answer = await post("/pay-one", { a, b });
    const stored = (await query(url, "select name, bal, row_version from store.purses order by name")).map((r) => `${r.name} ${r.bal} v${r.row_version}`).join(", ");
    // The listener runs after the commit.
    let n = 0;
    for (let tries = 0; n === 0 && tries < 100; tries++) {
      [{ n }] = await query(url, "select count(*)::int as n from store.notes");
      if (n === 0) await new Promise((r) => setTimeout(r, 100));
    }
    check(
      "caught: a row whose save was undone with the other one's is loaded again, and stored once with its event",
      answer.status < 300 && JSON.parse(answer.body) === 1 && stored === "bad 0 v1, good 5 v2" && n === 1,
      { answer, stored, notes: n, log: log() },
    );

    const lost = [];
    for (let wait = 0; wait < 24; wait++) {
      const crate = idOf(await post("/crates", { bal: 0 }));
      const { status } = await post("/overlap-list", { crate, wait: wait % 8 });
      const [{ bal }] = await query(url, `select bal from store.crates where id = '${crate}'`);
      if (status >= 300 || bal !== 8) lost.push({ wait: wait % 8, status, bal });
    }
    check("caught: a list read while one of its rows is saved keeps the change of that save", lost.length === 0, { runs: lost.length, first: lost.slice(0, 3), log: log(300) });

    // Drizzle's by-id read of a table opens a body of its own, so it is refused instead.
    const box = idOf(await post("/boxes", { bal: 0 }));
    const overlap = await post("/overlap", { box });
    const [{ bal }] = await query(url, "select bal from store.boxes");
    check(
      "caught: a row read while it is saved keeps the change of that save",
      persistence === "mikroorm" ? overlap.status < 300 && bal === 8 : overlap.status === 500 && bal === 0,
      { overlap, bal, log: log() },
    );
  });

const REFERRED = `
system Referred {
  subdomain Sales {
    context Shop has handlers {
      error Closed { }
      aggregate Customer has crud { name: string  orders: int  create(name: string) { name := name  orders := 0 }  operation bump() { orders := orders + 1 } }
      aggregate Order { customer: Customer id  code: string  create(customer: Customer id, code: string) { customer := customer  code := code } }
      aggregate Buyer is optimisticallyConcurrent, has crud {
        name: string  orders: int  create(name: string) { name := name  orders := 0 }  operation bump() { orders := orders + 1 }
        precondition onUpdate persisted.name != "closed" else Closed
      }
      aggregate Visit { buyer: Buyer id  code: string  create(buyer: Buyer id, code: string) { buyer := buyer  code := code } }
      command Call { buyer: Buyer id  code: string }
      commandHandler Call(c: Call) { let v = Visit.create(buyer: c.buyer, code: c.code) }
      command Count { buyer: Buyer id }
      commandHandler Count(c: Count) { let who = Buyer.get(c.buyer)  who.bump() }
      workflow Calls transactional: default { create(buyer: Buyer id, code: string) { send Call { buyer: buyer, code: code }  send Count { buyer: buyer } } }
      command Add { customer: Customer id  code: string }
      commandHandler Add(c: Add) { let o = Order.create(customer: c.customer, code: c.code) }
      command Bump { customer: Customer id }
      commandHandler Bump(c: Bump) { let who = Customer.get(c.customer)  who.bump() }
      workflow Both transactional: default { create(customer: Customer id, code: string) { send Add { customer: customer, code: code }  send Bump { customer: customer } } }
    }
  }
  api ShopApi has routes(of: Sales)
  storage primary { type: postgres }
  resource state { for: Shop, kind: state, use: primary }
  deployable d { platform: __PLATFORM__ contexts: [Shop] resources: [state] serves: ShopApi port: 4000 }
}
language Domain { term Customer { plural: Customers } term Order { plural: Orders } term Buyer { plural: Buyers } term Visit { plural: Visits } }
`;

const checkReferred = (databaseUrl, persistence) =>
  booted(databaseUrl, persistence, REFERRED, { dir: "d", name: "save_referred" }, async ({ url, post, check, log }) => {
    const deadlocks = async () => (await query(url, "select deadlocks::int as n from pg_stat_database where datname = current_database()"))[0].n;
    /** Six requests at once for one row, twelve times; answers what is wrong. */
    const rounds = async (path, workflow, of, right) => {
      const wrong = [];
      for (let round = 0; round < 12; round++) {
        const id = idOf(await post(path, { name: "c" }));
        const sent = Array.from({ length: 6 }, (_, i) => post(workflow, { [of]: id, code: `o${i}` }));
        const accepted = (await Promise.all(sent)).filter(({ status }) => status < 300).length;
        const [row] = await query(url, right.replaceAll("$1", `'${id}'`));
        if (!(accepted > 0 && row.pointing === accepted && (row.counted === undefined ? accepted === 6 : row.counted === accepted))) wrong.push({ accepted, ...row });
      }
      return wrong.slice(0, 3);
    };
    const customers = await rounds("/customers", "/workflows/both", "customer", "select count(*)::int as pointing from shop.orders where customer_id = $1");
    check("referred: requests that point at one customer and change it all succeed", customers.length === 0 && (await deadlocks()) === 0, { customers, deadlocks: await deadlocks(), log: log(300) });
    const buyers = await rounds("/buyers", "/workflows/calls", "buyer", "select (select count(*)::int from shop.visits where buyer_id = $1) as pointing, orders as counted from shop.buyers where id = $1");
    check("referred: with a version and a precondition none deadlocks, and what was accepted is stored", buyers.length === 0 && (await deadlocks()) === 0, { buyers, deadlocks: await deadlocks(), log: log(300) });
  });

/** Print the checks for both adapters; returns how many failed. */
export async function reportSaveOrder(databaseUrl) {
  process.stdout.write("\n▶ save-order  [drizzle and mikroorm]\n");
  let failed = 0;
  for (const persistence of ["drizzle", "mikroorm"])
    for (const c of [...(await checkSaves(databaseUrl, persistence)), ...(await checkForms(databaseUrl, persistence)), ...(await checkTenantBlock(databaseUrl, persistence)), ...(await checkReferred(databaseUrl, persistence)), ...(await checkCaught(databaseUrl, persistence)), ...(await checkTwoDatabases(databaseUrl, persistence))]) {
      if (!c.ok) failed++;
      process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
    }
  return failed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startTestIssuer();
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportSaveOrder(url)) === 0 ? 0 : 1);
}
