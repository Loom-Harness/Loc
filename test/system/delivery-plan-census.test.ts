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

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { fenceProblem } from "../_helpers/live-fences.js";
import { liveSourceFiles } from "../_helpers/live-sources.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ROOTS = ["src/generator", "src/platform"];

const RULES: Record<string, RegExp> = {
  "order-key": /\bconst keyExpr = [\w.]*correlation\b/,
  pick: /skip[_ ]?locked|skipLocked/i,
  "consumer-key": /\$\{[^}]*\}\/(fold|create|on)\//,
  "envelope-attr":
    /["'`](partitionkey|causedby|tenantid|sentfrom|correlationid|scopeid|specversion|datacontenttype)["'`]/,
  "start-position":
    /\bkafkaStartsAtEarliest\b|\.retention === "work" \|\| \w+\.delivery === "queue"/,
};

type Waiver =
  | { standing: string }
  | { deferred: string; reviewUntil: string; blockedBy: `#${number}` };

interface Row {
  count: number;
  waiver: Waiver;
}

const MAX_DEFERRAL_DAYS = 120;

const SHARED_POLICY: Waiver = {
  standing:
    "the relay's claim lock in the shared delivery policy every frozen relay reads; the per-key delivery pick is `deliveryPickSql`",
};
/** Today's hand-derived copies: file → rule → row.  Only ever lowered. */
const LEDGER: Record<string, Record<string, Row>> = {
  "src/generator/_channels/delivery-policy.ts": { pick: { count: 1, waiver: SHARED_POLICY } },
  "src/generator/typescript/repository-find-builder.ts": {
    pick: {
      count: 1,
      waiver: {
        standing:
          "not a relay pick: drizzle's spelling of the claim `claimsReadRows` (the delivery plan) decides for a bulk dead-letter retry",
      },
    },
  },
  "src/platform/hono/shared/uploads-store-builder.ts": {
    pick: {
      count: 1,
      waiver: {
        standing:
          "not a relay pick: the cleanup locks one upload's record to delete its file, and passes over one a save is taking",
      },
    },
  },
};

/** A source line that is prose: a TypeScript comment, or an emitted comment
 *  line held in a string. */
function isProse(line: string): boolean {
  const t = line.trim();
  return /^(\/\/|\*|\/\*)/.test(t) || /^["'`]\s*(\*|\/\/|\/\*|#)/.test(t);
}

function census(): { files: number; hits: Record<string, Record<string, number>> } {
  const files = ROOTS.flatMap(liveSourceFiles);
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
    expectReach("emitter and platform sources", files, 380);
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
    };
    for (const [rule, re] of Object.entries(RULES)) expect(re.test(samples[rule]), rule).toBe(true);
    expect(RULES.pick.test('lock: "FOR UPDATE SKIP LOCKED"')).toBe(true);
    expect(RULES.pick.test(".with_for_update(skip_locked=True)")).toBe(true);
    expect(isProse('    " *  onto the outbox row and the channel envelope (`tenantid` /",')).toBe(
      true,
    );
  });
});
