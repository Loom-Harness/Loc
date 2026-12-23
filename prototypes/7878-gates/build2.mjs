// node prototypes/7878-gates/build2.mjs <outDir>: the second pass, option (b)
// only: gaps-{today,function}/ and orders-{today,function}/.
import fs from "node:fs";
import path from "node:path";
import { applyGatedFunctions } from "../../out/platform/hono/shared/gated-functions-prototype.js";
import { contextsOf, enriched, generate, load } from "./model.mjs";

const here = import.meta.dirname;
const outDir = path.resolve(process.argv[2]);
const loc = (t) => t.split("\n").filter((l) => l.trim() && !/^\s*(\/\/|\/?\*)/.test(l)).length;
for (const [name, file, hand] of [["gaps", "gaps.ddd", false], ["orders", "gated-orders-2.ddd", true]]) {
  const ast = await load(path.join(here, file));
  const ctx = contextsOf(enriched(ast)).find((c) => c.name === "Desk");
  const today = new Map([...generate(ast)].filter(([p]) => p.startsWith("d/")).map(([p, t]) => [p.slice(2), t]));
  for (const s of ["today", "function"]) {
    const files = s === "today" ? new Map(today) : applyGatedFunctions(today, ctx);
    if (hand) files.set("desk/ship-by-hand-handler-impl.ts", fs.readFileSync(path.join(here, "hand", `${s}.ts`), "utf8"));
    let total = 0;
    for (const [p, t] of files) {
      const q = path.join(outDir, `${name}-${s}`, p);
      fs.mkdirSync(path.dirname(q), { recursive: true });
      fs.writeFileSync(q, t);
      if (p.endsWith(".ts") && !p.includes("handler-impl")) total += loc(t);
    }
    console.log(`${name}-${s}: ${total} code lines`);
  }
}
