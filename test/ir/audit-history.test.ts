// Entity history — the READ side of the `audited` command trail (docs/audit.md).
//
// IR-level half: the derived `find history(id)` injected in the auto-`findAll`
// enrichment slot, the boundary that decides which fields the per-entry diff
// covers, and the gate/`ignoring` stance it inherits from the aggregate's list
// read.
//
// The diff-boundary assertions here are SECURITY assertions, not tidiness ones.
// An audit row's `before`/`after` snapshots are written server-side inside the
// command's transaction, where there is no caller to mask against — so they
// hold raw values.  `historyDiffFields` keeps the `secret` and `internal` ones
// off the wire; who may read the rest is the gate of `read AuditEntry`.

import { describe, expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import { withChangeAuditAsAudited } from "../../src/ir/plan/frozen-change-audit.js";
import { snapshotMembers } from "../../src/ir/plan/snapshot.js";
import type { EnrichedBoundedContextIR, RepositoryIR } from "../../src/ir/types/loom-ir.js";
import { loweredFind } from "../../src/ir/types/lowered.js";
import {
  aggServesHistory,
  historyDiffFields,
  maskedHistoryFields,
} from "../../src/ir/util/audit-history.js";
import { wireMask } from "../../src/ir/util/mask-of.js";
import { DEFAULT_DENY_GATE } from "../../src/ir/util/read-gates.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { reEnrich } from "../_helpers/ir.js";
import { parseString } from "../_helpers/parse.js";

/** An audited aggregate carrying one of every access role the diff boundary
 *  has an opinion about, plus a masked field and an unaudited sibling. */
const SRC = `system S {
  roles { hr }
  user { id: string  role: string  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain M {
    permissions { unmask }
    context C has handlers {
      aggregate Employee is changeAudited, optimisticallyConcurrent {
        name: string
        salary: decimal mask unless currentUser.permissions.contains(permissions.unmask)
        secret ssn: string
        internal scratch: string
        stamped touchedAt: datetime
        stamp onCreate { touchedAt := now() }
        stamp onUpdate { touchedAt := now() }
        create(name: string, salary: decimal, ssn: string, scratch: string) {
          name := name
          salary := salary
          ssn := ssn
          scratch := scratch
        }
        operation rename(name: string) { name := name }
      }
      criterion EmployeesByName(name: string) of Employee = this.name == name

      aggregate Plain is optimisticallyConcurrent, has crud {
        code: string
      }
    }
  }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node  contexts: [C]  resources: [st]  port: 8080  auth: required   serves: none
}
}`;

/** The same model on a frozen backend, which keeps no `AuditEntry` store. */
const FROZEN = SRC.replace("platform: node", "platform: dotnet");

const POLICY_SITE = "      criterion EmployeesByName(name: string) of Employee = this.name == name";
const withPolicy = (src: string, lines: string) =>
  src.replace(POLICY_SITE, `${POLICY_SITE}\n      policy { ${lines} }`);

async function contextOf(src: string): Promise<EnrichedBoundedContextIR> {
  const { model } = await parseString(src, { validate: false });
  const ir = enrichLoomModel(lowerModel(model));
  for (const s of ir.systems) for (const sd of s.subdomains) for (const c of sd.contexts) return c;
  throw new Error("no context");
}

const repoFor = (ctx: EnrichedBoundedContextIR, agg: string): RepositoryIR => {
  const r = ctx.repositories.find((x) => x.aggregateName === agg);
  if (!r) throw new Error(`no repository for ${agg}`);
  return r;
};

describe("entity history — derived find", () => {
  it("injects `history(id)` on an audited aggregate and nowhere else", async () => {
    const ctx = await contextOf(SRC);
    const history = repoFor(ctx, "Employee").historyFind;
    expect(history?.name).toBe("history");
    expect(history?.auditHistory).toBe(true);
    expect(history?.params.map((p) => p.name)).toEqual(["id"]);
    // An unaudited aggregate has no trail to read, so no find is derived.
    expect(repoFor(ctx, "Plain").historyFind).toBeUndefined();
    expect(aggServesHistory(ctx.payloads, ctx.aggregates.find((a) => a.name === "Plain")!)).toBe(
      false,
    );
  });

  it("stays out of `finds` — the ~120 generic find consumers must not see it", async () => {
    const ctx = await contextOf(SRC);
    // A generic consumer assumes a find reads the AGGREGATE's table at
    // `/<name>`; history reads `audit_records` at `/{id}/history`.  Membership
    // in `finds` would need a skip-guard at every one of those sites, and a
    // missed guard emits a broken route rather than failing loudly.
    expect(repoFor(ctx, "Employee").finds.map((f) => f.name)).not.toContain("history");
  });

  it("is idempotent — enrich(enrich(m)) derives exactly one history find", async () => {
    const { model } = await parseString(SRC, { validate: false });
    const once = enrichLoomModel(lowerModel(model));
    const twice = reEnrich(once);
    expect(JSON.stringify(twice)).toEqual(JSON.stringify(once));
  });
});

describe("entity history — the diff boundary (security)", () => {
  it("never exposes a `secret` or `internal` field, though the snapshot holds it", async () => {
    const ctx = await contextOf(SRC);
    const names = historyDiffFields(
      ctx.payloads,
      ctx.aggregates.find((a) => a.name === "Employee")!,
    ).map((f) => f.name);
    expect(names).not.toContain("ssn");
    expect(names).not.toContain("scratch");
  });

  it("excludes `stamped` fields and the `version` token — otherwise they ARE the timeline", async () => {
    const ctx = await contextOf(SRC);
    const names = historyDiffFields(
      ctx.payloads,
      ctx.aggregates.find((a) => a.name === "Employee")!,
    ).map((f) => f.name);
    // `after` is captured post-save, so a stamp differs on EVERY entry.
    expect(names).not.toContain("touchedAt");
    // `versioned` increments per command — stamp churn by another name.
    expect(names).not.toContain("version");
    // The id never changes.
    expect(names).not.toContain("id");
    // What survives is what a caller can actually influence.
    expect(names).toEqual(["name", "salary"]);
  });

  it("masks no change on node, where `read AuditEntry` decides who sees the values", async () => {
    const ctx = await contextOf(SRC);
    const agg = ctx.aggregates.find((a) => a.name === "Employee")!;
    expect(maskedHistoryFields(ctx.payloads, agg)).toEqual([]);
    // A `snapshot(row)` a body takes is not behind that gate and keeps the mask.
    const member = snapshotMembers(ctx, agg).find((m) => m.name === "salary");
    expect(wireMask(member!.wire)).toBeDefined();
  });

  it("flags the `mask unless` field on a frozen backend, which drops its change per caller", async () => {
    const ctx = withChangeAuditAsAudited(await contextOf(FROZEN));
    const agg = ctx.aggregates.find((a) => a.name === "Employee")!;
    expect(maskedHistoryFields(ctx.payloads, agg).map((f) => f.name)).toEqual(["salary"]);
    expect(maskedHistoryFields(ctx.payloads, agg)[0].seenWhen).toBeDefined();
  });
});

describe("entity history — read gate", () => {
  const text = (gate: unknown) => JSON.stringify(gate, (k, v) => (k === "origin" ? undefined : v));
  const gates = (ctx: EnrichedBoundedContextIR) => ({
    history: text(loweredFind(repoFor(ctx, "Employee").historyFind)?.requires),
    list: text(loweredFind(repoFor(ctx, "Employee").finds.find((f) => f.name === "all"))?.requires),
  });
  const READ_ROW = "read Employee requires currentUser.role == hr";
  const READ_TRAIL =
    "read AuditEntry requires currentUser.permissions.contains(permissions.unmask)";

  it("joins the list read's gate and the trail's", async () => {
    const both = gates(await contextOf(withPolicy(SRC, `${READ_ROW}  ${READ_TRAIL}`)));
    const trail = gates(await contextOf(withPolicy(SRC, READ_TRAIL)));
    expect(trail.list).toBeUndefined();
    expect(both.list).toBeDefined();
    expect(both.history).toContain(both.list);
    expect(both.history).toContain(trail.history);
  });

  it("is closed when no line says who reads the trail, whatever gates the row", async () => {
    const none = gates(await contextOf(SRC));
    const row = gates(await contextOf(withPolicy(SRC, READ_ROW)));
    expect(none.list).toBeUndefined();
    expect(none.history).toBe(JSON.stringify(DEFAULT_DENY_GATE()));
    expect(row.history).toContain(none.history);
  });

  it("on a frozen backend, which has no store, takes the line but is not closed without one", async () => {
    const row = gates(await contextOf(withPolicy(FROZEN, READ_ROW)));
    expect(row.history).toBe(row.list);
    expect(gates(await contextOf(FROZEN)).history).toBeUndefined();
    const line = gates(await contextOf(withPolicy(FROZEN, READ_TRAIL)));
    expect(line.history).toBe(gates(await contextOf(withPolicy(SRC, READ_TRAIL))).history);
  });
});

describe("entity history — a trail nobody may read", () => {
  const closed = async (src: string) => {
    const { model } = await parseString(src, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
      (d) => d.code === "loom.audit-history-closed",
    );
  };

  it("warns, naming the aggregates and the line to write", async () => {
    const [d, ...more] = await closed(SRC);
    expect(more).toEqual([]);
    expect(d?.severity).toBe("warning");
    expect(d?.message).toContain("'Employee'");
    expect(d?.message).toContain("read AuditEntry requires");
  });

  it("is quiet once a line decides it, one that closes it too", async () => {
    expect(await closed(withPolicy(SRC, "read AuditEntry requires false"))).toEqual([]);
  });

  it("is quiet on a frozen backend, whose history the row's own gate decides", async () => {
    expect(await closed(FROZEN)).toEqual([]);
  });
});

describe("entity history — denyByDefault", () => {
  const withEnforcement = (src: string) =>
    src.replace("enforcement: opt", "enforcement: denyByDefault");

  const codesFor = async (src: string): Promise<string[]> => {
    const { model } = await parseString(src, { validate: false });
    return validateLoomModel(enrichLoomModel(lowerModel(model))).map((d) => d.code ?? "");
  };

  it("errors when an audited aggregate's history is reachable ungated", async () => {
    // `find all` itself is exempt from `loom.default-deny-ungated` (compiler-
    // synthesized, no author line).  History is synthesized too, but the author
    // HAS a surface for it — declaring the list read's gate — and an ungated
    // CHANGE history is a worse default than an ungated current-state read: one
    // request yields who changed what, when, across the row's whole lifetime.
    expect(await codesFor(withEnforcement(FROZEN))).toContain("loom.audit-history-ungated");
    // On node the trail is closed until a line opens it, so nothing is ungated.
    expect(await codesFor(withEnforcement(SRC))).not.toContain("loom.audit-history-ungated");
  });

  it("clears once the list read is gated — history inherits it", async () => {
    const gated = withPolicy(
      withEnforcement(FROZEN),
      "read Employee requires currentUser.role == hr",
    );
    expect(await codesFor(gated)).not.toContain("loom.audit-history-ungated");
  });

  it("stays silent under the default `opt` enforcement", async () => {
    expect(await codesFor(FROZEN)).not.toContain("loom.audit-history-ungated");
  });
});
