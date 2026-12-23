// node prototypes/7878-gates/boot.mjs <outDir> <postgresUrlPrefix>
// Boots today/, proof/ and function/ side by side, each on its own database,
// sends all three the same requests and compares every answer.
import { spawn } from "node:child_process";
import path from "node:path";

const [outDir, pg] = [path.resolve(process.argv[2]), process.argv[3]];
const apps = ["today", "proof", "function"].map((name, i) => ({ name, port: 4310 + i }));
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
  return log;
}

const children = apps.map(({ name, port }) =>
  spawn("node_modules/.bin/tsx", ["host/index.ts"], {
    cwd: path.join(outDir, name),
    env: { ...process.env, DATABASE_URL: `${pg}/gates_${name}`, PORT: String(port), DEV_AUTH: "1", LOG_LEVEL: "error" },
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
  logs[0].forEach((row, i) => {
    const cells = logs.map((l) => JSON.stringify(l[i].slice(1)).replace(/[0-9a-f-]{36}/g, "<id>"));
    const same = cells.every((c) => c === cells[0]);
    if (!same) differ++;
    console.log(same ? "  " : "≠ ", row[0].padEnd(36), same ? cells[0] : cells.join("  |  "));
  });
  console.log(`${logs[0].length} answers, ${differ} differ (today | proof | function)`);
} finally {
  for (const c of children) c.kill("SIGTERM");
}
