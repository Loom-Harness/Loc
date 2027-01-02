// A small outside carrier that fails on demand.
// PUT /mode {"mode":"ok"|"down"|"slow"|"refuse","when":"<destination>"}  GET /bookings  GET /calls
import { createServer } from "node:http";
let mode = { mode: "ok" };
let calls = 0;
const byKey = new Map();
createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const say = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const path = decodeURIComponent(req.url);
  if (req.method === "PUT" && path === "/mode") { mode = JSON.parse(text); return say(200, mode); }
  if (req.method === "GET" && path === "/bookings") return say(200, [...byKey.values()]);
  if (req.method === "GET" && path === "/calls") return say(200, { calls });
  calls++;
  const body = text ? JSON.parse(text) : {};
  const hit = !mode.when || mode.when === body.destination;
  if (mode.mode === "down" && hit) return say(503, { error: "down" });
  if (mode.mode === "slow" && hit) await new Promise((r) => setTimeout(r, mode.ms ?? 4000));
  if (req.method === "DELETE") {
    const b = [...byKey.values()].find((x) => x.ref === path.slice("/bookings/".length));
    if (!b) return say(404, { error: "unknown" });
    b.status = "cancelled";
    return say(200, b);
  }
  if (req.method === "POST" && path === "/bookings") {
    if (mode.mode === "refuse" && hit) return say(409, { reason: "no space" });
    const key = req.headers["idempotency-key"];
    if (!byKey.has(key)) byKey.set(key, { key, ref: `CR-${byKey.size + 1}`, status: "booked", ...body });
    return say(201, byKey.get(key));
  }
  say(404, { error: "no such path" });
}).listen(9090, () => console.log("carrier on 9090"));
