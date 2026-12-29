// The long run of the field-rule property (`test/support/rule-flow/`):
//
//   npm run test:rule-flow                        3000 bodies from seed 1
//   node scripts/rule-flow.mjs --seed 7 --count 500 --jobs 3
//   node scripts/rule-flow.mjs --requests         whole requests (`requests.mjs`), not one body
//   node scripts/rule-flow.mjs --calls            calls between operations (`calls.mjs`)
//   node scripts/rule-flow.mjs --mikroorm         on MikroORM, over the Postgres at DATABASE_URL
//
// Exits 1 when a body breaks a rule, and prints the smallest one with what was seen.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CALLS } from "../test/support/rule-flow/calls.mjs";
import { onMikroOrm } from "../test/support/rule-flow/mikro.mjs";
import { REQUESTS } from "../test/support/rule-flow/request-run.mjs";
import { runBodies } from "../test/support/rule-flow/run.mjs";

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : Number(process.argv[at + 1]);
};
const flags = ["--requests", "--calls", "--mikroorm"].filter((f) => process.argv.includes(f));
const [requests, calls, mikroorm] = ["--requests", "--calls", "--mikroorm"].map((f) =>
  flags.includes(f),
);
const [seed, count, jobs, from] = [
  arg("seed", 1),
  arg("count", 3000),
  arg("jobs", 3),
  arg("from", 0),
];

const add = (into, part) => {
  for (const [k, n] of Object.entries(part)) into[k] = (into[k] ?? 0) + n;
};

async function one() {
  const out = process.env.LOOM_RULE_FLOW_OUT ?? new URL("../out/", import.meta.url).href;
  const { loadMigratableSource } = await import(`${out}api/evolve.js`);
  const { generateSystemsFromLoom } = await import(`${out}system/index.js`);
  const { createFastHost, migrationStatements } = await import(`${out}cli/fast/host.js`);
  const emit = (_, loom) => generateSystemsFromLoom(loom, { unrecordedChanges: "render-chain" });
  const kit = { loadMigratableSource, emit, createFastHost };
  return runBodies(mikroorm ? onMikroOrm({ ...kit, migrationStatements }) : kit, {
    ...(requests ? { of: REQUESTS } : calls ? { of: CALLS } : {}),
    seed,
    count,
    from,
  });
}

if (process.argv.includes("--part")) {
  process.stdout.write(`\n@@${JSON.stringify(await one())}\n`);
} else {
  const share = Math.ceil(count / jobs);
  const parts = await Promise.all(
    Array.from({ length: jobs }, (_, j) => {
      const mine = [
        "--seed",
        seed,
        "--from",
        j * share,
        "--count",
        Math.min(share, count - j * share),
      ];
      const child = spawn(
        process.execPath,
        [fileURLToPath(import.meta.url), "--part", ...flags, ...mine.map(String)],
        {
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      let text = "";
      child.stdout.on("data", (d) => {
        text += d;
      });
      return new Promise((done, fail) => {
        child.on("close", (code) => {
          const line = text.split("\n").find((l) => l.startsWith("@@"));
          if (code !== 0 || !line) fail(new Error(`a part ended with ${code}`));
          else done(JSON.parse(line.slice(2)));
        });
      });
    }),
  );
  const all = { bodies: 0, run: 0, refused: 0, invalid: {}, counts: {}, found: [] };
  for (const p of parts) {
    for (const k of ["bodies", "run", "refused"]) all[k] += p[k];
    add(all.invalid, p.invalid);
    add(all.counts, p.counts);
    all.found.push(...p.found);
  }
  const { found, ...summary } = all;
  const broken = new Set(found.map((f) => f.seed));
  console.log(JSON.stringify({ seed, ...summary, broken: broken.size }));
  const { text, ...seen } = found.sort((a, b) => a.text.length - b.text.length)[0] ?? {};
  if (text) console.log(`${text}\n${JSON.stringify(seen, null, 1)}`);
  // A generator whose bodies are all refused, or all wrong, checks nothing.
  if (found.length > 0 || all.run < all.bodies / 5) process.exitCode = 1;
}
