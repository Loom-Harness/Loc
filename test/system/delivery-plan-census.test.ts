// Census: the delivery plan's facts are decided once.
//
// `src/ir/plan/delivery.ts` answers what a raised event's commit owes and how a
// relay delivers it: the rows per destination, a listener's per-key order, the
// destination name, the per-key claim, the envelope and where a new broker
// consumer starts.  A backend that answers one of these itself drifts the
// moment the plan changes (a fold keyed off the wrong field, a pick that lets a
// later row of a key overtake a parked one, an envelope attribute one consumer
// spells differently), so this census finds the hand-derived copies in the
// emitters and the platform packages.
//
// It runs as a RATCHET, like `channel-plan-census.test.ts`: `LEDGER` records
// how many copies each file holds per rule, each row with a typed waiver.  A
// frozen target keeps its copies under a standing waiver: it changes only by a
// byte-identical refactor, a mechanical flow-through or an honest refusal, and
// reads the plan when it returns through the conformance gate.  A new copy
// fails; a removed copy fails until its row is lowered in the same change.
//
// THE RULES (one line each, comment lines skipped):
//
//   order-key       a routing key read off `correlation` by hand
//                   → `listenerOrderKey` / `workflowOrderKey` / `projectionOrderKey`
//   pick            a relay claim spelled by hand (`SKIP LOCKED` and its ORM
//                   spellings) → `deliveryPickSql`
//   consumer-key    a consumer key built from its parts → `listenerDestination`
//   envelope-attr   an envelope attribute spelled as a string literal
//                   → `DELIVERY_ENVELOPE`
//   start-position  a broker start position decided by hand → `brokerStartPosition`
//   command         which binding carries a sent command, or a command's
//                   consumer key, decided by hand → `commandRow` /
//                   `commandReceipts` / `commandConsumerKey`
//                   (`src/ir/plan/command-delivery.ts`)

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { fenceProblem } from "../_helpers/live-fences.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOTS = ["src/generator", "src/platform"];

const RULES: Record<string, RegExp> = {
  "order-key": /\bconst keyExpr = [\w.]*correlation\b/,
  pick: /skip[_ ]?locked|skipLocked/i,
  "consumer-key": /\$\{[^}]*\}\/(fold|create|on)\//,
  "envelope-attr":
    /["'`](partitionkey|causedby|tenantid|correlationid|scopeid|specversion|datacontenttype)["'`]/,
  "start-position":
    /\bkafkaStartsAtEarliest\b|\.retention === "work" \|\| \w+\.delivery === "queue"/,
  command: /\.commands\.(includes|has|find|some)\(|\$\{[^}]*\}\/command\//,
};

type Waiver =
  | { standing: string }
  | { deferred: string; reviewUntil: string; blockedBy: `#${number}` };

interface Row {
  count: number;
  waiver: Waiver;
}

const MAX_DEFERRAL_DAYS = 120;

const FROZEN: Waiver = {
  standing:
    "frozen target (docs/agent-runbook.md → Frozen targets): its emitter changes only by a byte-identical refactor, a flow-through or a refusal, and reads the delivery plan when it returns through the conformance gate",
};
const SHARED_POLICY: Waiver = {
  standing:
    "the relay's claim lock in the shared delivery policy every frozen relay reads; the per-key delivery pick is `deliveryPickSql`",
};
/** Today's hand-derived copies: file → rule → row.  Only ever lowered. */
const LEDGER: Record<string, Record<string, Row>> = {
  "src/generator/_channels/delivery-policy.ts": { pick: { count: 1, waiver: SHARED_POLICY } },
  "src/generator/dotnet/emit/channels.ts": { "envelope-attr": { count: 3, waiver: FROZEN } },
  "src/generator/dotnet/projection-emit.ts": { "order-key": { count: 1, waiver: FROZEN } },
  "src/generator/dotnet/workflow-emit.ts": { "order-key": { count: 2, waiver: FROZEN } },
  "src/generator/elixir/channels-emit.ts": {
    pick: { count: 1, waiver: FROZEN },
    "envelope-attr": { count: 4, waiver: FROZEN },
  },
  "src/generator/elixir/dispatch-emit.ts": { "order-key": { count: 2, waiver: FROZEN } },
  "src/generator/elixir/vanilla/workflow-eventsourced-emit.ts": {
    "order-key": { count: 1, waiver: FROZEN },
  },
  "src/generator/java/emit/channels.ts": { "envelope-attr": { count: 6, waiver: FROZEN } },
  "src/generator/java/emit/dispatch.ts": { "order-key": { count: 3, waiver: FROZEN } },
  "src/generator/python/channels-builder.ts": { "envelope-attr": { count: 3, waiver: FROZEN } },
  "src/generator/python/dispatch-builder.ts": {
    "order-key": { count: 3, waiver: FROZEN },
    pick: { count: 2, waiver: FROZEN },
  },
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(rel));
    else if (entry.name.endsWith(".ts")) out.push(rel);
  }
  return out;
}

/** A source line that is prose: a TypeScript comment, or an emitted comment
 *  line held in a string. */
function isProse(line: string): boolean {
  const t = line.trim();
  return /^(\/\/|\*|\/\*)/.test(t) || /^["'`]\s*(\*|\/\/|\/\*|#)/.test(t);
}

function census(): { files: number; hits: Record<string, Record<string, number>> } {
  const files = ROOTS.flatMap(sources);
  const hits: Record<string, Record<string, number>> = {};
  for (const file of files) {
    for (const line of fs.readFileSync(path.join(repoRoot, file), "utf8").split("\n")) {
      if (isProse(line)) continue;
      for (const [rule, re] of Object.entries(RULES)) {
        if (!re.test(line)) continue;
        hits[file] ??= {};
        hits[file][rule] = (hits[file][rule] ?? 0) + 1;
      }
    }
  }
  return { files: files.length, hits };
}

describe("delivery plan census", () => {
  it("the hand-derived delivery facts only shrink", () => {
    const { files, hits } = census();
    expectReach("emitter and platform sources", files, 700);
    const sites = Object.values(hits).flatMap((r) => Object.values(r));
    expectReach(
      "hand-derived delivery facts",
      sites.reduce((a, b) => a + b, 0),
      1,
    );
    const grown: string[] = [];
    const stale: string[] = [];
    for (const file of new Set([...Object.keys(hits), ...Object.keys(LEDGER)])) {
      for (const rule of Object.keys(RULES)) {
        const now = hits[file]?.[rule] ?? 0;
        const was = LEDGER[file]?.[rule]?.count ?? 0;
        if (now > was) grown.push(`${file} ${rule}: ${was} → ${now}`);
        if (now < was) stale.push(`${file} ${rule}: ${was} → ${now}`);
      }
    }
    expect(grown, "ask the delivery plan (src/ir/plan/delivery.ts) instead").toEqual([]);
    expect(stale, "a copy is gone: lower its LEDGER entry in this change").toEqual([]);
  });

  it("every ledger row carries a live waiver", () => {
    const bad: string[] = [];
    const now = Date.now();
    for (const [file, rules] of Object.entries(LEDGER)) {
      for (const [rule, row] of Object.entries(rules)) {
        const id = `${file} ${rule}`;
        if (row.count < 1) bad.push(`${id}: a row with no copies — delete it`);
        const w = row.waiver;
        if ("standing" in w) {
          if (w.standing.trim().length < 20) bad.push(`${id}: a standing waiver needs its reason`);
          continue;
        }
        const fence = fenceProblem(w.blockedBy);
        if (fence !== "") bad.push(`${id}: ${fence}`);
        const due = /^\d{4}-\d{2}-\d{2}$/.test(w.reviewUntil)
          ? Date.parse(`${w.reviewUntil}T23:59:59Z`)
          : Number.NaN;
        if (Number.isNaN(due)) bad.push(`${id}: reviewUntil "${w.reviewUntil}" is not YYYY-MM-DD`);
        else if (due < now)
          bad.push(`${id}: deferral expired on ${w.reviewUntil} (${w.blockedBy})`);
        else if ((due - now) / 86_400_000 > MAX_DEFERRAL_DAYS)
          bad.push(`${id}: reviewUntil ${w.reviewUntil} is past the ${MAX_DEFERRAL_DAYS}-day cap`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("every rule matches the spelling it names", () => {
    const samples: Record<string, string> = {
      "order-key": "const keyExpr = on.correlation",
      pick: '.for("update", { skipLocked: true });',
      "consumer-key": "const key = `${ctx.name}/fold/${p.name}.${ev}`;",
      "envelope-attr": '      "specversion" => "1.0",',
      "start-position": 'b.retention === "work" || b.delivery === "queue"',
      command: "if (b.commands.includes(send.record)) return b;",
    };
    for (const [rule, re] of Object.entries(RULES)) expect(re.test(samples[rule]), rule).toBe(true);
    expect(RULES.pick.test('lock: "FOR UPDATE SKIP LOCKED"')).toBe(true);
    expect(RULES.pick.test(".with_for_update(skip_locked=True)")).toBe(true);
    expect(RULES.command.test("const key = `${ctx}/command/${record}`;")).toBe(true);
    expect(isProse('    " *  onto the outbox row and the channel envelope (`tenantid` /",')).toBe(
      true,
    );
  });
});
