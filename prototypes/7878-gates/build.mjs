// node prototypes/7878-gates/build.mjs <outDir>: writes today/, proof/, function/.
import fs from "node:fs";
import path from "node:path";
import { applyGatePrototype } from "../../out/platform/hono/shared/gate-prototype.js";
import { contextsOf, enriched, generate, load } from "./model.mjs";

const here = import.meta.dirname;
const outDir = path.resolve(process.argv[2]);
const ast = await load(path.join(here, "gated-orders.ddd"));
const ctx = contextsOf(enriched(ast)).find((c) => c.name === "Desk");
const today = new Map(
  [...generate(ast)].filter(([p]) => p.startsWith("d/")).map(([p, t]) => [p.slice(2), t]),
);
const loc = (t) => t.split("\n").filter((l) => l.trim() && !/^\s*(\/\/|\/?\*)/.test(l)).length;
for (const s of ["today", "proof", "function"]) {
  const files = s === "today" ? new Map(today) : applyGatePrototype(today, ctx, "Order", s);
  files.set("desk/ship-by-hand-handler-impl.ts", fs.readFileSync(path.join(here, "hand", `${s}.ts`), "utf8"));
  const dir = path.join(outDir, s);
  for (const [p, t] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), t);
  }
  let total = 0;
  for (const [p, t] of files) if (p.endsWith(".ts") && !p.includes("handler-impl")) total += loc(t);
  const changed = [...files].filter(([p, t]) => today.get(p) !== t && !p.includes("handler-impl"));
  console.log(s, "code lines:", total);
  for (const [p, t] of changed) console.log("  ", p, loc(today.get(p) ?? ""), "->", loc(t));
}
