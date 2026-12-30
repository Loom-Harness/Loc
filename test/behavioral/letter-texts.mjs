// What a dead letter and the log say when hand-written code fails over a value of the
// event that not everybody may see, on the generated server, on either adapter.  The model
// is `letter-texts.ddd`; the hand-written body of `Go` and the adapter of `Pay` are below.
//
//   letter    names the kind and the field, never the value: an error of the author's own
//             database client, one that wraps a database error, SQL built from text, a text
//             or a name the author chose in a class of the app
//   log       no line written while the event is handled has the value, a failed port call
//             included; the line of the letter says where in the code it failed
//   open      for an event without a protected field the log has the failure's own words
//
//   node letter-texts.mjs [drizzle|mikroorm]     (from test/behavioral, DATABASE_URL set)
//
// `run-mikroorm.mjs` runs it after the corpus.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bearer } from "../support/bearer.mjs";
import { reportChecks, runOnMikroApp } from "./mikro-app.mjs";
import { startMockIssuer } from "./oidc-mock.mjs";

const MODEL = join(dirname(fileURLToPath(import.meta.url)), "letter-texts.ddd");

/** What `Go` does with a value that starts with the key, and what its letter says. */
const CASES = {
  own: ["await own(\"select $1::uuid\", [v]);", "Error"],
  date: ["await own(\"select $1::date\", [v]);", "Error"],
  wrap: ["throw new Error(`payment for ${v} failed`, { cause: Object.assign(new Error(`Key (iban)=(${v}) exists`), { code: \"23505\" }) });", "Error"],
  text: ["await own(`select \"${v}\"`);", "Error"],
  raise: ["await own(`do $$ begin raise exception 'no ${v}' using errcode = '23514'; end $$`);", "Error"],
  forbid: ["throw new ForbiddenError(`no access for ${v}`);", "ForbiddenError"],
  domain: ["throw new DomainError(`bad ${v}`, \"precondition\");", "DomainError"],
  named: ["throw Object.assign(new Error(\"x\"), { name: v, code: v });", "Error"],
  lines: ["throw new TypeError(`${v}\\n    at ${v}`);", "TypeError"],
};

const GO = `import pg from "pg";
import { DomainError, ForbiddenError } from "../kernel/errors";
import type { GoCtx, GoRequest, GoResult } from "./go-handler-contract";

async function own(sql: string, params: unknown[] = []): Promise<void> {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql, params);
  } finally {
    await client.end();
  }
}

export async function goImpl({ v }: GoRequest, _ctx: GoCtx): Promise<GoResult> {
${Object.entries(CASES).map(([key, [body]]) => `  if (v.startsWith(${JSON.stringify(key)})) { ${body} }`).join("\n")}
}
`;
const TILL = `import type { Billing$Pay, TillSettings } from "../platform/resources/ports";

export function till(_settings: TillSettings): Billing$Pay {
  return {
    async start(v, _opts) {
      throw new Error("550 no such account " + v);
    },
  };
}
`;
const hatches = (out) => {
  for (const [path, text] of [["billing/go-handler-impl.ts", GO], ["adapters/till.ts", TILL]]) {
    const file = join(out, "d", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
};

export async function runLetterTextChecks(databaseUrl, port, persistence) {
  const before = process.env.OUTBOX_MAX_ATTEMPTS;
  process.env.OUTBOX_MAX_ATTEMPTS = "1";
  try {
    return await runOnMikroApp({ model: MODEL, databaseUrl, port, persistence, hatches }, async ({ check, q, ok, log }) => {
      const ann = bearer({ id: "ann" });
      const parked = async (n) => {
        for (let i = 0; i < 300; i++) {
          const [{ n: got }] = await q("select count(*)::int as n from d.__outbox where dead_at is not null");
          if (got >= n) return;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error("the deliveries never parked");
      };
      const secret = (key) => `${key}XPG99`;
      for (const key of Object.keys(CASES)) {
        const { id } = await ok(ann, "POST", "/api/src", {});
        await ok(ann, "POST", `/api/src/${id}/tag`, { pin: secret(key) });
      }
      const n = Object.keys(CASES).length;
      await parked(2 * n);
      const { items } = await ok(ann, "GET", "/api/dead_letters/billing?pageSize=100");
      const runs = items.filter((l) => l.destination.includes("/Runs."));
      for (const [key, [, kind]] of Object.entries(CASES)) {
        const [row] = await q("select id from d.__outbox where payload->>'pin' = $1 and destination like '%/Runs.%'", [secret(key)]);
        const said = runs.find((l) => l.id === row?.id)?.error;
        check(`letter ${key}: names the kind and the field, not the value`, said === (key === "named" ? kind : `${kind} (about the value of 'pin')`), said);
      }
      const pays = items.filter((l) => l.destination.includes("/Pays."));
      check("letter port: names the call and the field", pays.length === n && pays.every((l) => l.error === "Pay.start failed (about the value of 'pin')"), pays.map((l) => l.error));
      check("letter: no value stands anywhere in the list", !JSON.stringify(items).includes("XPG99"), items);
      const leaks = log().split("\n").filter((l) => l.includes("XPG99"));
      check("log: no line has a value of an event with a protected field", leaks.length === 0, leaks.slice(0, 5));
      check("log: a failed port call is logged without its text", log().split("\n").filter((l) => l.includes('"port_call_failed"') && l.includes("withheld")).length === n, "");
      const dead = log().split("\n").filter((l) => l.includes('"event_dead_lettered"')).map((l) => JSON.parse(l.slice(l.indexOf("{"))));
      check("log: the line of a letter says where in the code it failed",
        dead.length === 2 * n && dead.some((l) => l.at.some((place) => /\/go-handler-impl\.ts:\d+:\d+$/.test(place))) && dead.some((l) => l.at.some((place) => /\/till\.ts:\d+:\d+$/.test(place))), dead.slice(0, 3));

      const { id } = await ok(ann, "POST", "/api/src", {});
      await ok(ann, "POST", `/api/src/${id}/mark`, { pin: "forbid-open" });
      await parked(2 * n + 1);
      await new Promise((r) => setTimeout(r, 300));
      const open = (await ok(ann, "GET", "/api/dead_letters/billing?pageSize=100")).items.find((l) => l.type === "Billing.Marked");
      check("open: the letter withholds the author's text, and the log has it",
        open?.error === "ForbiddenError (about the value of 'pin'); the log has its text" && log().includes("no access for forbid-open"), open);
    });
  } finally {
    if (before === undefined) delete process.env.OUTBOX_MAX_ATTEMPTS;
    else process.env.OUTBOX_MAX_ATTEMPTS = before;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await startMockIssuer();
  const url = process.env.DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/app";
  process.exit(reportChecks(await runLetterTextChecks(url, Number(process.env.PORT ?? 8125), process.argv[2])) ? 0 : 1);
}
