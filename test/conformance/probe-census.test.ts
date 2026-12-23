// The probe census: every entry kind, gate rung, mask point and row-scope
// route the plan can produce has a probe decision, and every decision that
// promises a probe is reached on the corpus.
//
//   - completeness: `ENTRY_KIND_PROBES`, `GATE_STEP_PROBES`,
//     `MASK_POINT_PROBES` and `ROW_SCOPE_VIA_PROBES` are typed by the plan's
//     own unions (`satisfies Record<…>`), so a new kind does not compile
//     without a decision; this suite also pins the key sets at runtime;
//   - agreement: an entry whose ladder carries a rung, or whose answer carries
//     a mask point, that the tables say is probed must have an entry kind that
//     probes it — or be listed in `UNPROBED_ON_KIND` with the reason;
//   - reach: over the corpus fixtures with authentication or tenancy, the
//     generator runs without throwing, every rule kind is probed somewhere,
//     and the rules it could not derive stay under a ratcheted ceiling.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENTRY_KIND_PROBES,
  familiesOf,
  GATE_STEP_PROBES,
  MASK_POINT_PROBES,
  type ProbeFamily,
  ROW_SCOPE_VIA_PROBES,
  type RuleKind,
  SWEPT_FOR_MASKS,
} from "../../src/conformance/probes.js";
import { ENTRY_KINDS, entrySurface, httpEntries } from "../../src/ir/plan/entry-surface.js";
import { GATE_STEPS } from "../../src/ir/plan/gate-ladder.js";
import { expectReach } from "../_helpers/census-reach.js";
import { loadFixture, probesOf } from "./_load.js";

const CORPUS = join(__dirname, "..", "fixtures", "corpus");

/** Entry kinds that carry a rung or mask point the gate does not probe on
 *  them yet, with the reason.  Ratchets: a stale entry fails. */
const UNPROBED_ON_KIND: Record<string, string> = {
  "workflowStart/invariant":
    "a workflow body's `requires` (its own, a read gate, a `remove`'s destroy gate) is not probed by the gate; the fixture's `test e2e` and `authzLadder` drive it",
  "gateProbe/requires":
    "a `can_<op>` probe folds its gates into `{ allowed }`; covered by the operation's own probe",
  "projectionList/tenancy-floor":
    "a projection read loads its own rows; it is leak-scanned instead",
  "projectionGet/tenancy-floor": "a projection read loads its own rows; it is leak-scanned instead",
  "queryProjection/tenancy-floor":
    "a projection read loads its own rows; it is leak-scanned instead",
  "explicitRoute/invariant":
    "a handler's writes check the aggregate's invariants in its body; they are probed on the aggregate's own create and update",
};

/** Rule kinds no corpus fixture reaches, with where they are proved. */
const UNREACHED_IN_CORPUS: Partial<Record<RuleKind, string>> = {};

/** Every rule kind a probe can carry, and whether the corpus reaches it. */
const RULE_KINDS: readonly RuleKind[] = [
  "authn",
  "tenancy",
  "reference",
  "requires",
  "deny-by-default",
  "invariant",
  "mask",
  "concurrency",
  "merge-patch",
];

/** The most rules the corpus sweep may leave not probed.  Lower it when a
 *  change derives more; raising it is a reviewed act.  Three of them are
 *  principal-copy's masked reads: its masked `phone` is written by an
 *  operation, never by the create, so the planner has no row to read it on;
 *  that fixture's `test e2e` and ladder carry the mask instead.  Twenty are
 *  tenant-membership's: under `tenantMembership` the role comes from the
 *  caller's membership row, never a claim, so no claim values satisfy a role
 *  gate, and its registry gate, its row-owner `leave` gate and its
 *  operation-only `email` fall outside the planner as well.  Four are
 *  org-context's, five registry-rung's (its `GET /access` handler route too),
 *  seven access-record's and four access-record-ungated's: the registry rung
 *  brings the built-in `AccessRecord`, which only the switch gate writes, and
 *  the last two fixtures' registry `Org` has no create (its rows are seeded),
 *  so no probe can seed a row for either.  One is
 *  scaffold-exists-gated-op's `relabel` gate: it reads another aggregate's
 *  table through `exists`, so the planner has no value to satisfy it.  Two
 *  are audit-entry-store's by-id read, and two change-audited's (the by-id read and its `read AuditEntry` gate): the built-in
 *  `AuditEntry` store has no create route, so the planner has no row to seed;
 *  audit-entry-store's ladder carries the gate on a missing id instead, and
 *  change-audited's `test e2e` reads the rows its observers append.  Twenty-five
 *  are effective-permissions', for tenant-membership's reasons: its permission
 *  gates are met by a membership role's grants, never by claim values, and the
 *  planner seeds no membership; its `test e2e` drives each gate from both sides.
 *  Fifteen more are the membership's invite, `changeRole` and `revoke` gates
 *  across those fixtures: they admit a holder of the manage permission, which
 *  only a membership role grants.
 *  Six are exists-cross-context's: `Doc`'s create gate and its `Passed`
 *  criterion read `Pass` through `exists`, so, as with `relabel`, the planner
 *  has no value to satisfy them; that fixture's `test e2e` drives both arms.
 *  Ten are tenant-links-sharing's `DocShare` surface, as `shareable`'s are: its
 *  create and revoke gates read rows through `exists` and its grantee
 *  invariants admit no value the planner derives; that fixture's `test e2e`
 *  drives the share through a link, an unlink and a re-link.
 *  Six are tenant-membership's `DocShare` surface likewise: its create also
 *  reads the grantee's membership row through `exists`, and that fixture's
 *  `test e2e` drives both arms.  One hundred and fifty-six
 *  are the two `tenant: header` / `tenant: path` fixtures' (tenant-source,
 *  tenant-source-path): the deployable names its org per request and the caller
 *  has no home org, so every family but sign-in needs an org the gate cannot yet
 *  enter by membership; each is reported with that reason.  Their membership's
 *  invite, `changeRole` and `revoke` gates count in each of those families too,
 *  as does the own-memberships feed `routes` mounts at `/me/memberships`.
 *  Thirty-three are support-cause's: effective-permissions' membership surface,
 *  plus a registry rung and writes keyed on the support org's id, which no
 *  claim value the planner derives satisfies; that fixture's `test e2e`
 *  drives the support person, the member and the clerk.  Eighteen are
 *  registry-founded's: its membership's gates, for the reasons
 *  tenant-membership's are; its `test e2e` drives the founding both with and
 *  without an owner.  Two are workflow-entry-gates': its `Draft` delete gate
 *  compares a row field, which the planner does not evaluate, and it counts on
 *  the derived DELETE and on the workflow that removes a `Draft`; that
 *  fixture's `test e2e` drives both.  A membership that names no `founderRole:`
 *  gives the gate no way to seat a member in an org it creates, so there every
 *  probe needing a member is reported "no invite route": tenant-membership,
 *  support-cause and effective-permissions add twenty-nine that way, and
 *  registry-founded, which names one, gives six back.  The member model of the
 *  exit proof (`member-model.ts`) is where those gates are driven.  Nine are
 *  ephemeral-listeners': its `Receipt` writes require `currentUser.isSystem`,
 *  which no claim value the planner derives satisfies or negates (five), and
 *  the built-in `DeadLetter` has no create to seed a row for its by-id routes
 *  (four); that fixture's `test e2e` and its `authzLadder` drive both gates
 *  from every caller.  Four are builtin-records-ungated's: the by-id,
 *  retry and discard gates of a `DeadLetter` and an `AuditEntry`, whose rows no
 *  request creates; its ladder refuses a caller on each.  Eight are
 *  tenant-source's folded projection: its tenant floor under a header source,
 *  on rows no route writes; that fixture's `test e2e` drives both orgs.
 *  One is workflow-create-gate's `Both` start,
 *  whose own gate and whose create's gate name different roles, so no claim
 *  values satisfy both; its `test e2e` drives the refusal.
 *  Two are mask-rule-params' masked `derived margin` on the two reads: no create writes it; its wire golden pins it.
 *  Three are es-tenant-bypass's registry reads: it declares no `create`, so the gate has no `Organization` row to seed.
 *  Three are workflow-instance-tenancy's registry reads: its `Org` has no
 *  create, so the planner has no row to seed.  Rules that need a caller to
 *  reach a row the `policy {}` rules close to every caller (`deny`) are the
 *  rest: policy-deny, policy-document, exists-quantifier,
 *  policy-row-rules-scaffolded, tenancy-hierarchy and shareable; or one the
 *  aggregate's own filter hides: exists-quantifier and tenancy-filter.  Ten are
 *  gates a body reaches only once it has found a row, and
 *  ten are reads `ignoring` the tenant floor; the attack sweep judges both. */
const NOT_PROBED_CEILING = 521;

describe("probe decision tables", () => {
  it("decide every entry kind, gate rung, mask point and row-scope route", () => {
    expect(Object.keys(ENTRY_KIND_PROBES).sort()).toEqual(Object.keys(ENTRY_KINDS).sort());
    expect(Object.keys(GATE_STEP_PROBES).sort()).toEqual([...GATE_STEPS].sort());
    expect(Object.keys(MASK_POINT_PROBES).sort()).toEqual(
      [
        "eventFrame",
        "history",
        "projectionJoin",
        "projectionRows",
        "projectionSource",
        "response",
        "workflowInstance",
      ].sort(),
    );
    expect(Object.keys(ROW_SCOPE_VIA_PROBES).sort()).toEqual(
      ["body", "fileHolder", "projectionJoin", "projectionSource", "route"].sort(),
    );
  });

  it("give every unprobed decision its reason", () => {
    for (const table of [
      ENTRY_KIND_PROBES,
      GATE_STEP_PROBES,
      MASK_POINT_PROBES,
      ROW_SCOPE_VIA_PROBES,
    ]) {
      for (const [k, d] of Object.entries(table)) {
        if ("none" in d) expect(d.none.length, k).toBeGreaterThan(20);
      }
    }
  });
});

describe("probe census over the corpus", async () => {
  const fixtures = readdirSync(CORPUS)
    .filter((f) => f.endsWith(".ddd"))
    .map((f) => f.replace(/\.ddd$/, ""))
    .filter((f) => {
      const text = readFileSync(join(CORPUS, `${f}.ddd`), "utf8");
      const meta = JSON.parse(readFileSync(join(CORPUS, `${f}.corpus.json`), "utf8")) as {
        backends?: unknown;
      };
      const node =
        meta.backends === "ALL" || (Array.isArray(meta.backends) && meta.backends.includes("node"));
      return node && /\bauth\s*:\s*required|\btenancy using\b|mask unless/.test(text);
    });
  const reached = new Set<RuleKind>();
  const disagreements = new Set<string>();
  const usedWaivers = new Set<string>();
  const swept = new Set<string>();
  let notProbed = 0;
  let probes = 0;
  const errors: string[] = [];
  for (const f of fixtures) {
    let loaded: Awaited<ReturnType<typeof loadFixture>>;
    try {
      loaded = await loadFixture(f);
    } catch {
      continue; // a fixture the node model cannot build is not this census's subject
    }
    for (const b of loaded.backends) {
      try {
        const set = probesOf(loaded, b.d.name);
        probes += set.probes.length;
        notProbed += set.notProbed.length;
        for (const p of set.probes) reached.add(p.rule.kind);
      } catch (err) {
        errors.push(`${f}/${b.d.name}: ${err instanceof Error ? err.stack : String(err)}`);
      }
      const surface = entrySurface({ deployable: b.d, contexts: b.contexts, sys: loaded.sys });
      for (const e of httpEntries(surface)) {
        const own = new Set<ProbeFamily>(familiesOf(e.kind));
        if (own.size === 0) continue;
        const wanted: ProbeFamily[] = [];
        for (const r of e.ladder) {
          const d = GATE_STEP_PROBES[r.step];
          if ("families" in d) wanted.push(...d.families);
        }
        for (const m of e.maskPoints) {
          const d = MASK_POINT_PROBES[m.kind];
          if ("families" in d) wanted.push(...d.families);
        }
        for (const fam of wanted) {
          if (own.has(fam)) continue;
          if (fam === "mask" && SWEPT_FOR_MASKS.has(e.kind)) {
            swept.add(e.kind);
            continue;
          }
          const key = `${e.kind}/${fam}`;
          if (UNPROBED_ON_KIND[key]) usedWaivers.add(key);
          else disagreements.add(key);
        }
      }
    }
  }

  it("sweeps the corpus fixtures with authentication or tenancy", () => {
    expectReach("corpus fixtures swept", fixtures.length, 25);
    expectReach("probes generated", probes, 500);
  });

  it("runs the generator on every one without throwing", () => {
    expect(errors).toEqual([]);
  });

  it("reaches every rule kind somewhere in the corpus", () => {
    expect(RULE_KINDS.filter((k) => !reached.has(k))).toEqual(Object.keys(UNREACHED_IN_CORPUS));
  });

  it("probes every rung and mask point an entry kind promises, or says why not", () => {
    expect([...disagreements].sort()).toEqual([]);
    expect(Object.keys(UNPROBED_ON_KIND).filter((k) => !usedWaivers.has(k))).toEqual([]);
    expect([...swept].sort()).toEqual([...SWEPT_FOR_MASKS].sort());
  });

  it("keeps the rules it cannot derive under the ceiling", () => {
    expect(notProbed).toBeLessThanOrEqual(NOT_PROBED_CEILING);
  });
});
