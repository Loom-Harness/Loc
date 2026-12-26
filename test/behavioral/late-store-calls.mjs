// A store that hand-written code keeps past its request (`LateStoreCall`), booted as a
// server on Postgres.  Each check names what it rests on:
//
//   kept      a handler builds its repository once, in a module variable: every later
//             request answers 500 and leaves no transaction open     → the call rejects
//   nobody    a timer, and a call without its `await`, reach the store after the
//             request: the server goes on, logs and counts each
//                                       → `surviveLateStoreCalls` in `host/index.ts`
//   other     any other unhandled rejection ends the process with the code and the
//             message it has without that guard            → it is rejected again
//
//   DATABASE_URL=… node late-store-calls.mjs      (from test/behavioral)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { booted, query } from "./keyed-isolation.mjs";

const HANDLERS = {
  Keep: `let items: KeepCtx["repositories"]["items"] | undefined;
export async function keepImpl(_request: KeepRequest, ctx: KeepCtx): Promise<KeepResult> {
  items ??= ctx.repositories.items;
  return (await items.findById(ID)) === null ? 0 : 1;
}`,
  Tick: `export async function tickImpl(_request: TickRequest, ctx: TickCtx): Promise<TickResult> {
  setTimeout(() => void ctx.repositories.items.findById(ID), 100);
  return 1;
}`,
  Forget: `export async function forgetImpl(_request: ForgetRequest, ctx: ForgetCtx): Promise<ForgetResult> {
  void (async () => {
    await new Promise((r) => setTimeout(r, 100));
    await ctx.repositories.items.findById(ID);
  })();
  return 1;
}`,
  Break: `export async function breakImpl(_request: BreakRequest, _ctx: BreakCtx): Promise<BreakResult> {
  setTimeout(() => void Promise.reject(new Error("somebody else's mistake")), 100);
  return 1;
}`,
};

const kebab = (name) => name.toLowerCase();

const SOURCE = `
system Late {
  subdomain Shop {
    context Sales has handlers {
      aggregate Item is optimisticallyConcurrent, has crud { name: string }
${Object.keys(HANDLERS)
  .map((h) => `      command ${h} { name: string }\n      commandHandler ${h}It(cmd: ${h}): int extern;`)
  .join("\n")}
    }
  }
  api LateApi has routes(of: Shop) {
${Object.keys(HANDLERS)
  .map((h) => `    route POST "/${kebab(h)}" send Sales.${h}`)
  .join("\n")}
  }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d {
    platform: __PLATFORM__
    contexts: [Sales]
    dataSources: [st]
    serves: LateApi
    port: 4000
  }
}
language Domain { term Item { plural: Items } }
`;

/** The handlers' bodies; without the guard, the server is the one a plain node gives. */
const write = (guarded) => (dir) => {
  for (const [name, body] of Object.entries(HANDLERS)) {
    const own = body.replaceAll(new RegExp(`\\b${name}(Ctx|Request|Result)\\b`, "g"), `${name}It$1`).replace(`${kebab(name)}Impl`, `${kebab(name)}ItImpl`);
    writeFileSync(
      join(dir, "sales", `${kebab(name)}-it-handler-impl.ts`),
      `import { ItemId } from "../sales/ids";
import type { ${name}ItCtx, ${name}ItRequest, ${name}ItResult } from "./${kebab(name)}-it-handler-contract";

const ID = ItemId("00000000-0000-4000-8000-000000000001");
${own}
`,
    );
  }
  if (guarded) return;
  const index = join(dir, "host", "index.ts");
  const text = readFileSync(index, "utf8");
  if (!text.includes("surviveLateStoreCalls();")) throw new Error("the server entry starts no guard");
  writeFileSync(index, text.replace("surviveLateStoreCalls();", ""));
};

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Boot, break something else, and say how the process ended. */
const broken = async (databaseUrl, persistence, guarded) => {
  let end;
  const results = await booted(databaseUrl, persistence, SOURCE, { dir: "d", name: "late_break", write: write(guarded) }, async ({ post, ended, log }) => {
    await post("/break", { name: "x" });
    const code = await Promise.race([ended, pause(10_000).then(() => "still running")]);
    end = { code, said: log().split("\n").filter((l) => /somebody else's mistake|^Node\.js v/.test(l)) };
  });
  return end ?? { code: "harness", said: results };
};

async function check(databaseUrl, persistence) {
  const results = await booted(databaseUrl, persistence, SOURCE, { dir: "d", name: "late", write: write(true) }, async ({ url, env, post, check, log }) => {
    const kept = [];
    for (let i = 0; i < 4; i++) kept.push(await post("/keep", { name: "x" }).then((r) => r.status, (e) => e.name));
    const [{ open }] = await query(url, "select count(*)::int as open from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'");
    check("kept: a request on an earlier one's store answers 500 and leaves no transaction open", kept.join() === "200,500,500,500" && open === 0, { kept, open, log: log() });

    const late = [(await post("/tick", { name: "x" })).status, (await post("/forget", { name: "x" })).status];
    await pause(500);
    const after = await post("/items", { name: "still here" }).then((r) => r.status, (e) => e.name);
    const logged = log(100_000).split("\n").filter((l) => l.includes('"late_store_call"') && l.includes("ItemRepository")).length;
    const metrics = await fetch(`http://127.0.0.1:${env.PORT}/metrics`, { headers: { authorization: "Bearer scrape" } }).then((r) => r.text());
    const counted = /^domain_faults_total\{kind="late_store_call"\} (\d+)/m.exec(metrics)?.[1];
    check("nobody: a late call in a timer, or without its await, is logged and counted, and the server goes on", late.join() === "200,200" && after === 201 && logged === 2 && counted === "2", { late, after, logged, counted, log: log() });
  });
  const [guarded, plain] = [await broken(databaseUrl, persistence, true), await broken(databaseUrl, persistence, false)];
  results.push({
    name: `${persistence}: other: another unhandled rejection ends the process as it does without the guard`,
    ok: typeof guarded.code === "number" && guarded.said.length > 0 && JSON.stringify(guarded) === JSON.stringify(plain),
    detail: { guarded, plain },
  });
  return results;
}

/** Print the checks; returns how many failed. */
export async function reportLateStoreCalls(databaseUrl) {
  const checks = [...(await check(databaseUrl, "drizzle")), ...(await check(databaseUrl, "mikroorm"))];
  process.stdout.write("\n▶ late-store-calls\n");
  for (const c of checks) process.stdout.write(`  ${c.ok ? "✓" : "✗"} ${c.name}${c.ok ? "" : `\n    ${JSON.stringify(c.detail)}`}\n`);
  return checks.filter((c) => !c.ok).length;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit((await reportLateStoreCalls(url)) === 0 ? 0 : 1);
}
