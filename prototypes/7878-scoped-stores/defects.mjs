// Plants one defect at a time in the converted app, boots it, and lists which
// results change.  A defect no result notices is a hole in boot.mjs.
//   node defects.mjs <converted app dir> <expected json> <pg url without db> <first port> [part of a name]
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [app, expected, pg, first, only] = process.argv.slice(2);
const mikro = existsSync(join(app, "mikro-orm.config.ts"));
const defects = {
  // On MikroORM the ended transaction refuses by itself.
  ...(!mikro && { "a store outlives its work": [["platform/work.ts", "if (u.ended)", "if (false)"]] }),
  "a call left running is not waited for": [["platform/work.ts", "  while (within.calls.size > 0) await Promise.allSettled(within.calls);\n  within.ended = true;\n  return left;", "  within.ended = true;\n  return false;"]],
  // MikroORM finds the open transaction itself, in its own async context.
  ...(!mikro && { "a transaction hands on the outer handle": [["platform/work.ts", "new Work(this.#connections, tx, this.caller", "new Work(this.#connections, this.#db, this.caller"]] }),
  "events go out before the commit is known": [["platform/work.ts", "if (this.#unit.level !== undefined) this.#unit.raised.push(...rest);\n    else", ""], ["host/workflows.ts", 'new Set(["NightFell", "NightIn", "OrderPlaced"])', "new Set([])", true], ["host/workflows.ts", 'new Set(["OrderPlaced"])', "new Set([])", true]],
  "events are recorded outside the transaction": [["platform/work.ts", "const rest = await this.run((db) => this.#delivery.record(raised, db));", "const rest = raised;"], ["platform/work.ts", "await this.#deliver(inner.raised)", "await this.#deliver(await this.run((db) => this.#delivery.record(inner.raised, db)))"]],
  "a tenant block uses the outer work": [["host/workflows.ts", /async \(work\) => \{\n(\s*const currentUser = work\.caller\.user;\n\s*void currentUser;\n\s*await dispatchCreateNote)/g, "async (_work) => {\n$1"]],
  "a principal block uses the outer work": [["sales/dispatch.ts", /(asPrincipal\([^\n]*)async \(work\)/, "$1async (_work)"]],
  "reads take no scope": [mikro ? ["host/entities.ts", /cond: \(\{ caller \}: Within\) => \(\{ tenantId: [^}]*\}\)/g, "cond: (_: Within) => ({})"] : ["sales/read-scopes.ts", /eq\(schema\.orders\.tenantId, [^)]*\)\)/, "undefined"]],
  "the stamp takes the wrong tenant": [["platform/auth/callers.ts", "  return caller.tenant;\n}\n\n/** A log", "  return caller.enteredFrom ?? caller.tenant;\n}\n\n/** A log"]],
  ...(mikro && {
    "a store leaves its handle's transaction": [["platform/idempotency.store.ts", "await conn.execute(\"update", "await conn.getConnection().execute(\"update"]],
  }),
  ...(!mikro && { "the stored answer is outside the transaction": [["host/idempotency.ts", "await tx.run((handle) =>\n          openRequestKeys(handle, systemScope(\"request keys\"))", "await tx.run(() =>\n          keys"]] }),
};
const flat = (o, at = "") =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) ? flat(v, `${at}${k}.`) : [[at + k, JSON.stringify(v)]]));
const good = new Map(flat(JSON.parse(readFileSync(expected, "utf8"))));
const run = (name, edits, i) =>
  new Promise((resolve) => {
    const dir = mkdtempSync(join(dirname(app), "defect-"));
    cpSync(app, dir, { recursive: true, filter: (p) => !p.includes("node_modules") });
    symlinkSync(realpathSync(join(app, "node_modules")), join(dir, "node_modules"));
    for (const [file, find, put, optional] of edits) {
      const text = readFileSync(join(dir, file), "utf8");
      const next = text.replace(find, put);
      if (next === text && !optional) throw new Error(`${name}: ${file} has no ${find}`);
      writeFileSync(join(dir, file), next);
    }
    execFile("node", [join(here, "boot.mjs"), dir, `${pg}/defect_${mikro ? "m" : "d"}${i}`, String(+first + i)], { timeout: 50_000 }, (err, stdout, stderr) => {
      rmSync(dir, { recursive: true });
      // A hang is a result (each request holds a connection and waits for a second);
      // any other stop is a broken run and proves nothing.
      if (err?.killed) return resolve([name, ["(hangs)"]]);
      if (err) return resolve([name, [], stderr.slice(-300)]);
      const got = new Map(flat(JSON.parse(stdout)));
      resolve([name, [...good.keys()].filter((k) => got.get(k) !== good.get(k))]);
    });
  });
const all = Object.entries(defects).filter(([name]) => !only || name.includes(only));
let missed = 0;
for (let at = 0; at < all.length; at += 3)
  for (const [name, changed, broken] of await Promise.all(all.slice(at, at + 3).map(([n, e], j) => run(n, e, at + j)))) {
    if (changed.length === 0) missed++;
    console.log(`${broken ? "BROKEN" : changed.length ? "caught" : "MISSED"}  ${name}: ${broken ?? changed.join(", ")}`);
  }
process.exitCode = missed ? 1 : 0;
