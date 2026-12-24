// The compile half: the mistakes are refused, and each refusal comes from the
// mark it names (the mark is removed, and `tsc` must then object).
//   node tsc.mjs <converted app dir>
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const app = process.argv[2];
const variants = {
  "as written": [],
  "caller marks removed": [["platform/store.ts", "  private readonly minted: true;", ""]],
  "work's private state removed": [["platform/work.ts", "readonly #db: Db;", "readonly #db?: Db;"], ["sales/order.repository.ts", "work: Work<SignedIn>): OrderRepository", "work: Pick<Work<SignedIn>, keyof Work<SignedIn>>): OrderRepository"], ["sales/order.repository.ts", "new OrderRepository(work);", "new OrderRepository(work as Work<SignedIn>);"]],
  "stores take any caller": [["sales/order.repository.ts", "work: Work<SignedIn>): OrderRepository", "work: Work<unknown>): OrderRepository"], ["sales/order.repository.ts", "new OrderRepository(work);", "new OrderRepository(work as Work<SignedIn>);"]],
};
const run = (name, edits) =>
  new Promise((resolve) => {
    const dir = mkdtempSync(join(dirname(app), "tsc-"));
    cpSync(app, dir, { recursive: true, filter: (p) => !p.includes("node_modules") });
    symlinkSync(realpathSync(join(app, "node_modules")), join(dir, "node_modules"));
    for (const f of ["refused", "kept"]) cpSync(join(here, `mistakes/${f}.ts`), join(dir, `sales/${f}.ts`));
    for (const [file, find, put] of edits) {
      const text = readFileSync(join(dir, file), "utf8");
      if (!text.includes(find)) throw new Error(`${name}: ${file} has no ${find}`);
      writeFileSync(join(dir, file), text.replace(find, put));
    }
    execFile(join(dir, "node_modules/.bin/tsc"), ["--noEmit", "--preserveSymlinks"], { cwd: dir }, (_, stdout) => {
      rmSync(dir, { recursive: true });
      resolve([name, stdout.split("\n").filter((l) => l.includes("error"))]);
    });
  });
for (const [name, errors] of await Promise.all(Object.entries(variants).map(([n, e]) => run(n, e)))) {
  console.log(`${name}: ${errors.length} errors`);
  for (const e of errors) console.log("   ", e.slice(0, 150));
}
