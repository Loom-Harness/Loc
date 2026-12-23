// node prototypes/7878-gates/boot.mjs <outDir> <postgresUrlPrefix> [gaps|orders]
// Boots today/, proof/ and function/ side by side, each on its own database,
// sends all three the same requests and compares every answer.
import { spawn } from "node:child_process";
import path from "node:path";

const [outDir, pg] = [path.resolve(process.argv[2]), process.argv[3]];
// The first pass has three apps; the second (build2.mjs) two per model.
const pass = process.argv[4];
const names = pass ? [`${pass}-today`, `${pass}-function`] : ["today", "proof", "function"];
const base = pass === "gaps" ? 4320 : pass ? 4330 : 4310;
const apps = names.map((name, i) => ({ name, port: base + i }));
const as = (role) => ({ "x-dev-claims": Buffer.from(JSON.stringify({ id: role, role })).toString("base64") });
const MISSING = "00000000-0000-4000-8000-0000000000d1";

async function script(port) {
  const log = [];
  const call = async (label, role, method, url, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${url}`, {
      method,
      headers: { ...as(role), ...(body ? { "content-type": "application/json" } : {}), ...headers },
      body: body && JSON.stringify(body),
    });
    const text = await r.text();
    const json = text ? JSON.parse(text) : undefined;
    log.push([label, r.status, json?.detail ?? ""]);
    return json;
  };
  if (pass === "gaps") {
    await gaps(call, log);
    return log;
  }
  const order = async (code) => (await call(`create ${code}`, "agent", "POST", "/orders", { code })).id;
  const read = async (label, id) => {
    const o = await call(label, "agent", "GET", `/orders/${id}`);
    log.push([`${label}: row`, o.status, o.carrier, o.discountPercent, o.rowVersion]);
  };
  await call("create refused", "clerk", "POST", "/orders", { code: "x" });
  await call("handler create refused", "clerk", "POST", "/open-order", { code: "x" });
  const h = await call("handler create", "agent", "POST", "/open-order", { code: "H" });
  await read("handler-created", h.id);
  const a = await order("A");
  const op = (id, name) => `/orders/${id}/${name}`;
  await call("ship refused", "clerk", "POST", op(a, "ship"), { carrier: "DHL" });
  await call("ship refused, stale version", "clerk", "POST", op(a, "ship"), { carrier: "DHL" }, { "if-match": '"9"' });
  await call("ship, stale version", "agent", "POST", op(a, "ship"), { carrier: "DHL" }, { "if-match": '"9"' });
  await call("ship", "agent", "POST", op(a, "ship"), { carrier: "DHL" });
  await call("ship twice", "agent", "POST", op(a, "ship"), { carrier: "UPS" });
  await read("shipped", a);
  await call("reopen (ungated)", "clerk", "POST", op(a, "reopen"), {});
  await call("archive refused", "agent", "POST", op(a, "archive"), {});
  await call("archive refused, missing row", "agent", "POST", op(MISSING, "archive"), {});
  await call("archive, missing row", "manager", "POST", op(MISSING, "archive"), {});
  await call("archive", "manager", "POST", op(a, "archive"), {});
  await call("discount 50 refused", "agent", "POST", op(a, "discount"), { percent: 50 });
  await call("discount 5", "agent", "POST", op(a, "discount"), { percent: 5 });
  await read("archived", a);
  const held = await order("hold");
  await call("ship a held order refused", "agent", "POST", op(held, "ship"), { carrier: "DHL" });
  for (const [door, url] of [["handler", "/ship-now"], ["workflow", "/workflows/ship_later"], ["hand-written", "/ship-by-hand"]]) {
    const b = await order(door);
    await call(`${door} ship refused`, "clerk", "POST", url, { order: b, carrier: "DHL" });
    await read(`${door} after refusal`, b);
    await call(`${door} ship held refused`, "agent", "POST", url, { order: held, carrier: "DHL" });
    const c = await order(`${door}2`);
    await call(`${door} ship`, "agent", "POST", url, { order: c, carrier: "DHL" });
    await read(`${door} shipped`, c);
  }
  if (pass === "orders") {
    // The reactor on OrderShipped archives the order as the system user and
    // creates a copy, whose create gate a reaction does not run.
    // It runs through the outbox relay, so wait for it.
    let items;
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`http://127.0.0.1:${port}/api/orders?pageSize=100`, { headers: as("agent") });
      items = (await r.json()).items.filter((o) => !["hold", "hand-written"].includes(o.code));
      if (!items.some((o) => o.status === "shipped") && items.some((o) => o.code === "copy")) break;
      await new Promise((d) => setTimeout(d, 250));
    }
    log.push(["after the reactor", items.map((o) => `${o.code}:${o.status}`).sort().join(" ")]);
  }
  return log;
}

/** The generic update, delete, `exists` gate and event-sourced create. */
async function gaps(call, log) {
  const id = (await call("create note", "agent", "POST", "/notes", { title: "t", size: 1, tags: ["a"] })).id;
  const row = async (label) => {
    const n = await call(label, "manager", "GET", `/notes/${id}`);
    log.push([`${label}: row`, n?.title, n?.size, n?.tags, n?.secret, n?.rowVersion]);
  };
  const upd = (label, role, body, h) => call(label, role, "POST", `/notes/${id}/update`, body, h);
  await call("create note refused", "manager", "POST", "/notes", { title: "t", size: 1, tags: [] });
  await upd("update refused", "manager", { size: 2 });
  await upd("update one field", "agent", { size: 2 });
  await row("after size");
  await upd("masked field refused", "agent", { size: 9, secret: "s" });
  await upd("masked field refused, stale", "agent", { secret: null }, { "if-match": '"9"' });
  await upd("update, stale", "agent", { size: 9 }, { "if-match": '"9"' });
  await upd("wrong type, refused caller", "manager", { size: "x" });
  await upd("wrong type", "agent", { size: "x" });
  await row("after refusals");
  const missing = `/notes/${MISSING}`;
  await call("update refused, missing", "manager", "POST", `${missing}/update`, { size: 2 });
  await call("update, missing", "agent", "POST", `${missing}/update`, { size: 2 });
  await call("add line", "clerk", "POST", `/notes/${id}/add_line`, { text: "l" });
  await call("relabel", "clerk", "POST", `/notes/${id}/relabel`, { to: "sealed" });
  await call("seal", "clerk", "POST", "/seals", { category: "sealed" });
  await call("relabel sealed refused", "clerk", "POST", `/notes/${id}/relabel`, { to: "x" });
  await call("relabel sealed refused, stale", "clerk", "POST", `/notes/${id}/relabel`, { to: "x" }, { "if-match": '"9"' });
  await row("after relabel");
  await call("delete refused", "manager", "DELETE", `/notes/${id}`);
  await call("handler delete refused", "manager", "DELETE", `/drop/${id}`);
  await call("delete refused, missing", "manager", "DELETE", missing);
  await call("delete, missing", "agent", "DELETE", missing);
  await call("delete, stale", "agent", "DELETE", `/notes/${id}`, undefined, { "if-match": '"9"' });
  await call("handler delete", "agent", "DELETE", `/drop/${id}`);
  await call("deleted", "agent", "GET", `/notes/${id}`);
  await call("event-sourced create refused", "manager", "POST", "/ledgers", { owner: "o" });
  await call("event-sourced handler create refused", "manager", "POST", "/open-ledger", { owner: "o" });
  await call("event-sourced handler create", "agent", "POST", "/open-ledger", { owner: "h" });
  const l = (await call("event-sourced create", "agent", "POST", "/ledgers", { owner: "o" }))?.id;
  if (!l) return; // today a gated event-sourced create cannot run
  await call("bump", "agent", "POST", `/ledgers/${l}/bump`, {});
  await call("bump refused", "manager", "POST", `/ledgers/${l}/bump`, {});
  await call("add", "agent", "POST", `/ledgers/${l}/add`, { n: 99 });
  await call("add refused at 100", "agent", "POST", `/ledgers/${l}/add`, { n: 1 });
}

const children = apps.map(({ name, port }) =>
  spawn("node_modules/.bin/tsx", ["host/index.ts"], {
    cwd: path.join(outDir, name),
    env: { ...process.env, DATABASE_URL: `${pg}/gates_${name.replace("-", "_")}`, PORT: String(port), DEV_AUTH: "1", LOG_LEVEL: "error" },
    stdio: ["ignore", "ignore", "inherit"],
  }),
);
try {
  const logs = await Promise.all(
    apps.map(async ({ name, port }) => {
      for (let i = 0; ; i++) {
        if (await fetch(`http://127.0.0.1:${port}/ready`).then((r) => r.ok, () => false)) break;
        if (i > 120) throw new Error(`${name} did not start`);
        await new Promise((r) => setTimeout(r, 250));
      }
      return script(port);
    }),
  );
  let differ = 0;
  const longest = logs.reduce((a, b) => (b.length > a.length ? b : a));
  longest.forEach((row, i) => {
    const cells = logs.map((l) => (JSON.stringify(l[i]?.slice(1)) ?? "-").replace(/[0-9a-f-]{36}/g, "<id>"));
    const same = cells.every((c) => c === cells[0]);
    if (!same) differ++;
    console.log(same ? "  " : "≠ ", row[0].padEnd(36), same ? cells[0] : cells.join("  |  "));
  });
  console.log(`${longest.length} answers, ${differ} differ (${names.join(" | ")})`);
} finally {
  for (const c of children) c.kill("SIGTERM");
}
