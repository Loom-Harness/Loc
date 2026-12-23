// What the runners that boot generated node apps outside `case-loop.mjs` share
// (run-leaks.mjs, run-conform.mjs): which models there are, and generating one
// in this process.

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hatchesBeside } from "./case-source.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const CORPUS = join(REPO, "test/fixtures/corpus");
const OUT = (p) => import(new URL(`../../out/${p}`, import.meta.url).href);
const { readMigrationChain } = await OUT("cli/migrate.js");
const { validateLoomModel } = await OUT("ir/validate/validate.js");
const { generateSystemsFromLoom } = await OUT("system/index.js");

/** `cron:` timers run in process here, so their durable scheduler is imported
 *  and never used; the behavioural project does not install it. */
export const NO_CRON = {
  name: "no-cron",
  setup(b) {
    b.onResolve({ filter: /^pg-boss$/ }, () => ({ path: "pg-boss", namespace: "no-cron" }));
    b.onLoad({ filter: /.*/, namespace: "no-cron" }, () => ({ contents: "export class PgBoss {}\nexport default PgBoss;" }));
  },
};

/** The models directly in `dir`. */
export const ddds = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).flatMap((e) =>
  e.isDirectory() ? [] : e.name.endsWith(".ddd") ? [join(dir, e.name)] : []);

/** Every corpus fixture, example and leak model, or the ones `only` names. */
export function cases(only) {
  const all = [
    ...ddds(CORPUS).map((path) => ({ path, hatches: hatchesBeside(path, basename(path, ".ddd"), "node") })),
    ...ddds(join(HERE, "leaks")).map((path) => ({ path, hatches: hatchesBeside(path, basename(path, ".ddd"), "node") })),
    ...ddds(join(HERE, "systems")).map((path) => ({ path })),
    ...ddds(join(REPO, "examples")).map((path) => ({ path })),
    ...ddds(join(REPO, "web/src/examples")).map((path) => ({ path })),
  ].map((c) => ({ ...c, name: basename(c.path, ".ddd") }));
  if (only.length === 0) return all;
  return only.flatMap((o) => {
    if (o.endsWith(".ddd")) return [{ name: basename(o, ".ddd"), path: resolve(o) }];
    const hit = all.filter((c) => c.name === o);
    if (hit.length === 0) throw new Error(`no model named ${o}`);
    return hit;
  });
}

/** Generate in this process: `ddd scaffold` + `ddd generate system`, without
 *  two CLI start-ups per model.  Returns why the compiler refused, if it did. */
export function generateHere(parsed, src, gen) {
  const errors = validateLoomModel(parsed.loom).filter((d) => d.severity === "error");
  if (errors.length > 0) return errors.map((d) => d.code).join(", ");
  const emission = generateSystemsFromLoom(parsed.loom, { migrationChain: readMigrationChain(src), sourceTexts: parsed.sourceTexts });
  const put = (path, text) => {
    mkdirSync(dirname(join(gen, path)), { recursive: true });
    writeFileSync(join(gen, path), text);
  };
  for (const [path, text] of emission.files) put(path, text);
  for (const [path, h] of emission.hatches) if (!existsSync(join(gen, path))) put(path, h.stub);
  return undefined;
}
