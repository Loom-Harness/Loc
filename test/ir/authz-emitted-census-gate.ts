// M-T9.41 — the tenancy / authz / masking proof on EMITTED CODE.
//
// The engine and its rationale are in `authz-emitted-census.ts`; the pinned
// findings in `authz-emitted-census-pins.ts`.  This file is the gate, which
// `authz-emitted-census-<group>.test.ts` runs per group of variants:
//
//   1. THE SWEEPS, per censused source × per backend variant (node, the
//      MikroORM adapter, .NET EF, the Dapper adapter, java, python, elixir):
//        S  every read of a filtered aggregate carries every conjunct the IR
//           applies to it and drops every conjunct an `ignoring` bypasses;
//        G  every `requires` gate is emitted in a scope its surface names;
//        C  (node) every act runs behind its gate, every handler runs what it
//           owes, every scoped store narrows to its scope — read from calls;
//        M  every masked serializer carries the mask, every raw serializer use
//           is an audit snapshot, every audit-history entry is guarded.
//      Each cell's findings must EQUAL its pins (both directions), and S's
//      vacuity guard (`uncoveredReads`) must be empty — every find, retrieval,
//      projection and by-id load the IR declares was located in the output.
//   2. POPULATION VACUITY — every conjunct kind, every gate class and the mask
//      closure are exercised on every variant, so a green run cannot be a run
//      over nothing.
//   3. MUTATION PROOFS, on generated output, per variant — the two historical
//      leaks this mission names (F2-ADP-1, audit A1) re-seeded in each
//      backend's emitted spelling, the #2446 no-op gate, and a mask egress.
//      Each seed must change the text (a proof whose seed did not apply proves
//      nothing) and the census must name exactly the seeded site.
//   4. THE PIN REDIRECT — the IR census (`authz-gate-census-pins.ts`) waives
//      84 surfaces because no runtime caller can be REFUSED by them (a
//      principal-free deny, a tenancy predicate both harness identities share,
//      a field-level mask).  Waived at runtime is not waived everywhere: every
//      such corpus pin must name a gate this census proves APPLIED on every
//      backend it declares.
//
// Population: the tokenized half of the IR census's population
// (`authz-gate-census-population.ts` — the corpus fixtures and the shared
// behavioural systems, the sources that specialise to any backend) plus two
// census-local fixtures below that carry the historical leak shapes and every
// gate class, which no corpus fixture combines.

import { readdirSync } from "node:fs";
import * as vitest from "vitest";
import { expect, it } from "vitest";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import type { LoomModel } from "../../src/ir/types/loom-ir.js";
import { aggregateSegment } from "../../src/ir/util/api-surface.js";
import { isTpcBase, tpcConcretesOf } from "../../src/ir/util/inheritance.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import { backendPlatformNames } from "../../src/platform/metadata.js";
import { contextForEmission, systemForEmission } from "../../src/system/deployable-view.js";
import { snake } from "../../src/util/naming.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { nodeAppsOf } from "../_helpers/node-gate-sites.js";
import { owedRefusals } from "../_helpers/node-refusals.js";
import { parseString } from "../_helpers/parse.js";
import { installPlurals, withPlurals } from "../_helpers/plurals.js";
import { splitPyRepositories } from "../_helpers/python-layout.js";
import {
  BACKENDS,
  type Backend,
  corpusCopy,
  PLATFORM_CLAUSE,
  platformSource,
} from "../fixtures/corpus/backends.js";
import { CORPUS } from "../fixtures/corpus/manifest.js";
import {
  type AggFacts,
  aggregateFacts,
  type Finding,
  findingKey,
  type GateFact,
  gateFacts,
  gateSites,
  isNodeVariant,
  type MaskFact,
  type MaskSweep,
  maskFacts,
  maskSweep,
  nodeCallFindings,
  norm,
  openGates,
  type SweepResult,
  scopeFilterSweep,
  unappliedGates,
  uncoveredReads,
  VARIANTS,
  type Variant,
  type VariantId,
} from "./authz-emitted-census.js";
import {
  EMITTED_FINDING_PINS,
  OPEN_GATES,
  PIN_CLASS_CENSUS,
  R,
  UNCALLED_READ_PINS,
  UNLOCATED_READ_PINS,
} from "./authz-emitted-census-pins.js";
import {
  AUTHZ_GATE_PINS,
  R as IR_PIN_REASONS,
  NON_PARSING_SOURCES,
} from "./authz-gate-census-pins.js";
import { loadPopulation } from "./authz-gate-census-population.js";

// ─────────────────────────────────────────────────────────────────────────────
// Census-local fixtures.
// ─────────────────────────────────────────────────────────────────────────────

/** The two historical leaks' SHAPES, which no corpus fixture combines:
 *  `policy { deny }` + a read `ignoring *` on one aggregate (F2-ADP-1), and a
 *  query-time aggregation over a `tenantOwned` source — whole-table, grouped,
 *  and one that `ignoring`s the tenant floor (audit A1). */
const LEAK_SHAPES = `system LeakShapes {
  roles { admin }
  user { id: guid  tenantId: Organization id  role: string }
  auth { provider: keycloak  enforcement: opt }

  subdomain Vault {
    tenancy using Organization
    context Store has handlers {
      enum OrderStatus { Draft Confirmed }

      aggregate Secret is tenantOwned has crud {
        code: string
      }

      aggregate Order is tenantOwned has crud {
        code: string
        total: money
        status: OrderStatus
      }

      // Single-row widened reads: each \`find(C) ignoring …\` derives a
      // repository method of its own carrying the stance, beside the
      // unwidened read of the same criterion.
      criterion SecretsEverything(c: string) of Secret = this.code == c
      criterion SecretsByCode(c: string) of Secret = this.code == c
      criterion SecretsAnyTenant(c: string) of Secret = this.code == c

      criterion OrdersAllTenants(c: string) of Order = this.code == c

      query Everything { c: string }
      queryHandler Everything(q: Everything): Secret {
        if let x = Secret.find(SecretsEverything(q.c)) ignoring * { return x } else { notFound "not_found" }
      }
      query ByCode { c: string }
      queryHandler ByCode(q: ByCode): Secret {
        if let x = Secret.find(SecretsByCode(q.c)) { return x } else { notFound "not_found" }
      }
      query AnyTenant { c: string }
      queryHandler AnyTenant(q: AnyTenant): Secret {
        if let x = Secret.find(SecretsAnyTenant(q.c)) ignoring tenantOwned { return x } else { notFound "not_found" }
      }
      query AllTenants { c: string }
      queryHandler AllTenants(q: AllTenants): Order {
        if let x = Order.find(OrdersAllTenants(q.c)) ignoring tenantOwned { return x } else { notFound "not_found" }
      }

      projection OrderVolume {
        total: int
        from Order as o
        select total = count()
      }

      projection RevenueByStatus {
        status: OrderStatus
        orders: int
        revenue: money
        from Order as o
        group by o.status
        select status = o.status,
               orders = count(),
               revenue = sum(o.total)
      }

      projection AllTenantsVolume {
        total: int
        from Order as o
        ignoring tenantOwned
        select total = count()
      }

      policy {
        deny on Secret
      }
    }
    context Accounts has handlers {
      aggregate Organization has crud {
        name: string
      }
      policy { write Organization requires currentUser.role == admin }
    }
  }

  // Every handler is served, so each widened read is one a request reaches.
  api VaultApi has routes(of: Vault) {
    route GET "/vault/everything/{c}" send Store.Everything
    route GET "/vault/by-code/{c}" send Store.ByCode
    route GET "/vault/any-tenant/{c}" send Store.AnyTenant
    route GET "/vault/all-tenants/{c}" send Store.AllTenants
  }
  storage primary { type: postgres }
  resource storeState { for: Store, kind: state, use: primary }
  resource accountsState { for: Accounts, kind: state, use: primary }
  deployable d {
    platform: __PLATFORM__
    contexts: [Store, Accounts]
    resources: [storeState, accountsState]
    serves: VaultApi
    port: 4000
    auth: required
    tenant: user.tenantId
  }
}
`;

/** Every `requires` surface class in one system: two operations guarded by
 *  the SAME predicate (so a dropped gate cannot hide behind its twin's detail
 *  literal), the aggregate's read gate (`policy { read … }`, which the list
 *  and the audit-history read inherit), a gated query-time projection, a
 *  workflow's instance-read header gate and its command-entry gate, and a
 *  route-bound command handler. */
const GATE_SHAPES = `system GateShapes {
  roles { agent auditor lead stamper supervisor clerk }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Desk {
    context Support has handlers {
      aggregate Ticket is changeAudited, optimisticallyConcurrent, has crud {
        subject: string
        open: bool
        operation close() requires currentUser.role == agent {
          open := false
        }
        operation reopen() requires currentUser.role == agent {
          open := true
        }
      }
      criterion TicketsOpenOnes of Ticket = this.open == true
      policy { read Ticket requires currentUser.role == auditor }
      projection OpenCount requires currentUser.role == lead {
        total: int
        from Ticket as t
        where t.open == true
        select total = count()
      }
      command Stamp { text: string }
      commandHandler Stamp(cmd: Stamp): string requires currentUser.role == stamper {
        return cmd.text
      }
      workflow Escalation requires currentUser.role == supervisor {
        ticketId: Ticket id
        stage: string
        create start(ticket: Ticket id) requires currentUser.role == clerk {
          ticketId := ticket
          stage := "started"
        }
      }
    }
  }
  api DeskApi has routes(of: Desk) {
    route POST "/stamp/{text}" send Support.Stamp
  }
  storage pg { type: postgres }
  resource st { for: Support, kind: state, use: pg }
  deployable d { platform: __PLATFORM__ contexts: [Support] resources: [st] serves: DeskApi port: 8080 auth: required }
}
`;

// ─────────────────────────────────────────────────────────────────────────────
// Population + generation (memoised per cell).
// ─────────────────────────────────────────────────────────────────────────────

interface Case {
  readonly key: string;
  readonly tokenized: string;
  readonly backends: readonly Backend[];
  readonly model: LoomModel;
  readonly agg: AggFacts[];
  readonly gates: GateFact[];
  readonly masks: MaskFact[];
}

const clauseFor = (v: Variant): string =>
  v.persistence
    ? `${PLATFORM_CLAUSE[v.backend]} { persistence: ${v.persistence} }`
    : platformSource(PLATFORM_CLAUSE[v.backend]);

async function loadCases(): Promise<Case[]> {
  const sources: { key: string; tokenized: string; backends: readonly Backend[] }[] = [];
  for (const c of loadPopulation()) {
    if (c.tokenized === null || NON_PARSING_SOURCES.includes(c.key)) continue;
    const feature = CORPUS.find((f) => `corpus/${f.id}` === c.key);
    sources.push({ key: c.key, tokenized: c.tokenized, backends: feature?.backends ?? BACKENDS });
  }
  sources.push({ key: "census/leak-shapes", tokenized: LEAK_SHAPES, backends: BACKENDS });
  sources.push({ key: "census/gate-shapes", tokenized: GATE_SHAPES, backends: BACKENDS });
  const out: Case[] = [];
  for (const s of sources) {
    const model = await buildLoomModel(
      withPlurals(s.tokenized.replaceAll("__PLATFORM__", platformSource("node"))),
    );
    const c = {
      ...s,
      model,
      agg: aggregateFacts(model),
      gates: gateFacts(model),
      masks: maskFacts(model),
    };
    if (c.agg.length || c.gates.length || c.masks.length) out.push(c);
  }
  return out;
}

const CASES = await loadCases();

type Cell =
  | {
      files: Map<string, string>;
      gates: ReturnType<typeof gateFacts>;
      agg: Case["agg"];
      /** The model as the deployable emits it. */
      emitted: LoomModel;
    }
  | { refused: string[] };
const CELLS = new Map<string, Promise<Cell>>();

/** Generate one (source, variant) cell — or record why the variant REFUSES it
 *  (a persistence adapter's own capability gate, phase ⑦), which is an honest
 *  answer, not a hole. */
function cell(c: Case, v: Variant): Promise<Cell> {
  const key = `${c.key} ${v.id}`;
  // The sweeps derive names from this case's dictionary.
  const declare = (cell: Cell): Cell => {
    installPlurals(c.model);
    return cell;
  };
  const hit = CELLS.get(key);
  if (hit) return hit.then(declare);
  const made = (async (): Promise<Cell> => {
    const tokenized = v.persistence === "mikroorm" ? withoutChangeTrail(c.tokenized) : c.tokenized;
    const source = corpusCopy(tokenized, PLATFORM_CLAUSE[v.backend], platformSource(clauseFor(v)));
    const { model, errors } = await parseString(withPlurals(source));
    if (errors.length > 0) throw new Error(`${key}: parse errors\n${errors.join("\n")}`);
    const refused = validateLoomModel(enrichLoomModel(lowerModel(model)))
      .filter((d) => d.severity === "error")
      .map((d) => d.code ?? "?");
    if (refused.length > 0) return { refused };
    // Through the gated helper (phases ①/④/⑦ asserted), not the orchestrator.
    const files = await generateSystemFiles(withPlurals(source));
    // The gates are this variant's own: a live host serves the scaffolded
    // handler surface, a frozen one the derived routes.
    const emitted = emittedModel(await buildLoomModel(withPlurals(source)));
    const gates = gateFacts(emitted);
    // A frozen host emits no built-in aggregate, so it owes its reads nothing.
    const hosted = new Set(
      emitted.systems.flatMap((s) =>
        s.subdomains.flatMap((d) => d.contexts.flatMap((x) => x.aggregates.map((a) => a.name))),
      ),
    );
    const agg = c.agg.filter((a) => hosted.has(a.name));
    return {
      files: v.backend === "python" ? splitPyRepositories(files) : files,
      gates,
      agg,
      emitted,
    };
  })();
  CELLS.set(key, made);
  return made.then(declare);
}

/** The model as its backend deployable emits it (`src/system/deployable-view.ts`). */
function emittedModel<M extends LoomModel>(model: M): M {
  return {
    ...model,
    systems: model.systems.map((sys) => {
      const d = sys.deployables.find((x) => backendPlatformNames().includes(x.platform));
      if (!d) return sys;
      const viewed = systemForEmission(sys, d);
      return {
        ...viewed,
        subdomains: viewed.subdomains.map((sd) => ({
          ...sd,
          contexts: sd.contexts.map((c) => contextForEmission(c, d, viewed.apis)),
        })),
      };
    }),
  };
}

/** MikroORM renders no observer, so it has no change trail: a source runs there
 *  without `changeAudited`, and without the tests that read the trail. */
function withoutChangeTrail(source: string): string {
  if (!source.includes("changeAudited")) return source;
  let out = source
    .replaceAll("is changeAudited, has", "has")
    .replaceAll("is changeAudited, ", "is ")
    .replaceAll("is changeAudited {", "{");
  for (let at = out.indexOf("\n  test e2e "); at >= 0; at = out.indexOf("\n  test e2e ")) {
    let depth = 0;
    let end = out.indexOf("{", out.indexOf(" against ", at));
    do {
      if (out[end] === "{") depth++;
      else if (out[end] === "}") depth--;
      end++;
    } while (depth > 0 && end < out.length);
    out = out.slice(0, at) + out.slice(end);
  }
  return out;
}

const declared = (c: Case, v: Variant): boolean => c.backends.includes(v.backend);

const GATE_PIN = "gate:";
const cellPins = (c: Case, v: Variant): string[] =>
  Object.keys(EMITTED_FINDING_PINS[`${c.key} ${v.id}`] ?? {}).sort();
/** Sweep-S/M pins: every key not reserved for sweep G. */
const pinsFor = (c: Case, v: Variant): string[] =>
  cellPins(c, v).filter((k) => !k.startsWith(GATE_PIN));
/** Sweep-G pins, as the bare gate surfaces the sweep reports. */
const gatePinsFor = (c: Case, v: Variant): string[] =>
  cellPins(c, v)
    .filter((k) => k.startsWith(GATE_PIN))
    .map((k) => k.slice(GATE_PIN.length));

/** Per-cell sweep results, memoised so every block below (the sweeps, the
 *  vacuity tallies, the pin redirect) reads the SAME computation and none
 *  depends on another block having run first. */
const memo = <T>(m: Map<string, Promise<T>>, key: string, make: () => Promise<T>): Promise<T> => {
  const hit = m.get(key);
  if (hit) return hit;
  const made = make();
  m.set(key, made);
  return made;
};

/** Every aggregate name of a case's model. */
const modelAggregateNames = (m: LoomModel): string[] =>
  m.systems.flatMap((s) =>
    s.subdomains.flatMap((d) => d.contexts.flatMap((c) => c.aggregates.map((a) => a.name))),
  );

/** The sweeps of one cell, run together over a copy of its files.  The resolved
 *  TypeScript programs hang off the file map a sweep is given, about 10 MB for one
 *  node cell: with the copy they are free once the sweeps are done, where the
 *  cell's own map would keep all of them until the worker ends (4 GB). */
interface Swept {
  readonly scope: SweepResult;
  readonly gates: string[];
  readonly masks: MaskSweep;
  /** Node only: `nodeCallFindings`. */
  readonly calls: string[];
}
type Outcome<T> = () => T;
/** What `run` answers or throws, to be told to each block that asks. */
function outcomeOf<T>(run: () => T): Outcome<T> {
  try {
    const value = run();
    return () => value;
  } catch (error) {
    return () => {
      throw error;
    };
  }
}
const SWEPT = new Map<string, Promise<{ [K in keyof Swept]: Outcome<Swept[K]> } | null>>();
const swept = (c: Case, v: Variant) =>
  memo(SWEPT, `${c.key} ${v.id}`, async () => {
    const got = await cell(c, v);
    if ("refused" in got) return null;
    const files = new Map(got.files);
    return {
      scope: outcomeOf(() => scopeFilterSweep(v.id, files, got.agg)),
      gates: outcomeOf(() => unappliedGates(got.gates, gateSites(v.id, files), v.id)),
      masks: outcomeOf(() => maskSweep(v.id, files, c.masks, modelAggregateNames(c.model))),
      calls: outcomeOf(() =>
        isNodeVariant(v.id) ? nodeCallFindings(files, got.gates, got.emitted) : [],
      ),
    };
  });
const resultOf =
  <K extends keyof Swept>(sweep: K) =>
  async (c: Case, v: Variant): Promise<Swept[K] | null> => {
    const all = await swept(c, v);
    return all === null ? null : all[sweep]();
  };
const scopeResult = resultOf("scope");
const gateResult = resultOf("gates");
const maskResult = resultOf("masks");
const callResult = resultOf("calls");

/** The sites a sweep CHECKED (not write / helper / resolver). */
const checked = (r: SweepResult, agg: string) =>
  r.sites.filter((s) => s.aggregate === agg && !["write", "helper"].includes(s.kind));

const TIMEOUT = 120_000;

/** The census's test files, each over its own variants: `authz-emitted-census-<group>.test.ts`.
 *  A cell is one (source, variant) pair and generating it is the cost, so the
 *  groups share no cell and CI can run them on different shards. */
const CENSUS_GROUPS = {
  node: ["node", "mikroorm"],
  dotnet: ["dotnet", "dapper"],
  others: ["java", "python", "elixir"],
} as const satisfies Record<string, readonly VariantId[]>;

type Suite = (variants: readonly Variant[]) => void;
const SUITES: { name: string; body: Suite; nodeOnly: boolean }[] = [];
/** Registers a block for every group's file.  Named `describe` so that the
 *  blocks below read, and are formatted, as the suites they become. */
const describe = (name: string, body: Suite): void =>
  void SUITES.push({ name, body, nodeOnly: false });
/** The same for a block about node's emitted code: a group without node has no test for it. */
const describeNode = (name: string, body: Suite): void =>
  void SUITES.push({ name, body, nodeOnly: true });

/** Run every block below over one group's variants. */
// biome-ignore lint/suspicious/noExportsInTest: a gate its `.test.ts` files call, not a test file.
export function defineAuthzEmittedCensus(group: keyof typeof CENSUS_GROUPS): void {
  const ids: readonly VariantId[] = CENSUS_GROUPS[group];
  const variants = VARIANTS.filter((v) => ids.includes(v.id));
  vitest.describe("the census's files cover every variant once", () => {
    it("each variant is in one group, and each group has its file", () => {
      expect(Object.values(CENSUS_GROUPS).flat().sort()).toEqual(VARIANTS.map((v) => v.id).sort());
      const files = readdirSync(import.meta.dirname)
        .map((f) => /^authz-emitted-census-(\w+)\.test\.ts$/.exec(f)?.[1])
        .filter((g) => g !== undefined);
      expect(files.sort()).toEqual(Object.keys(CENSUS_GROUPS).sort());
    });
  });
  const hasNode = variants.some((v) => isNodeVariant(v.id));
  for (const s of SUITES) {
    if (!s.nodeOnly || hasNode) vitest.describe(s.name, () => s.body(variants));
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. The sweeps.
// ─────────────────────────────────────────────────────────────────────────────

describe("M-T9.41 sweep S — every read of a filtered aggregate carries its conjuncts, in emitted code", (variants) => {
  for (const c of CASES.filter((x) => x.agg.length > 0)) {
    for (const v of variants) {
      if (!declared(c, v)) continue;
      it(
        `${c.key} × ${v.id}`,
        async () => {
          const r = await scopeResult(c, v);
          if (r === null) return; // an adapter's own refusal — see the vacuity block
          const keys = [...new Set(r.findings.map(findingKey))].sort();
          expect(
            keys,
            `${c.key} × ${v.id}: the emitted reads disagree with the IR's conjuncts. A NEW key is a ` +
              "leak (missing), an unhonoured bypass (retained) or a read the census cannot place " +
              "(unclassified) — fix the emitter, or pin it in authz-emitted-census-pins.ts with a " +
              "reason. A key that VANISHED from the pins is a fixed defect: delete its pin.",
          ).toEqual(pinsFor(c, v));
          expect(
            uncoveredReads(r.sites, ((await cell(c, v)) as { agg: Case["agg"] }).agg, v.id),
            `${c.key} × ${v.id}: IR reads the census could not LOCATE in the output — a read ` +
              "shape the locator does not know, which would otherwise drop out of the sweep",
          ).toEqual([
            ...(UNLOCATED_READ_PINS[`${c.key} × ${v.id}`] ?? []),
            ...(isNodeVariant(v.id) ? (UNCALLED_READ_PINS[c.key] ?? []) : []),
          ]);
        },
        TIMEOUT,
      );
    }
  }
});

describe("M-T9.41 sweep G — every `requires` gate is emitted in a scope its surface names", (variants) => {
  for (const c of CASES.filter((x) => x.gates.length > 0)) {
    for (const v of variants) {
      if (!declared(c, v)) continue;
      it(
        `${c.key} × ${v.id}`,
        async () => {
          const unapplied = await gateResult(c, v);
          if (unapplied === null) return;
          expect(
            [...unapplied].sort(),
            `${c.key} × ${v.id}: IR \`requires\` gates with NO emitted guard in a scope their surface ` +
              "names — the #2446 shape (a gate that parses, lowers and emits nothing). Fix the " +
              "emitter, or pin it as `gate:<surface>` in authz-emitted-census-pins.ts; a pinned " +
              "surface that is now guarded is a fixed defect: delete its pin.",
          ).toEqual(gatePinsFor(c, v));
        },
        TIMEOUT,
      );
    }
  }
});

// Sweeps C read what the code CALLS, so only a TypeScript backend has them.  A gate
// spelled in a function nobody calls, an act run without its gate in one body of
// several, a store that ignores the scope it is opened with: text shows none.
describeNode(
  "M-T9.41 sweeps C — every act behind its gate, every handler complete, every store scoped (node)",
  (variants) => {
    for (const c of CASES) {
      for (const v of variants.filter((x) => isNodeVariant(x.id))) {
        if (!declared(c, v)) continue;
        it(
          `${c.key} × ${v.id}`,
          async () => {
            const findings = await callResult(c, v);
            if (findings === null) return;
            expect(
              findings,
              `${c.key} × ${v.id}: A an act that runs without its gate, B a handler that leaves out ` +
                "an act or a gate it owes, R another refusal the plan decides, O a store that does " +
                "not narrow to its scope, D a scope no query takes. Fix the emitter; there is no pin for these.",
            ).toEqual([]);
          },
          TIMEOUT,
        );
      }
    }
  },
);

describe("M-T9.41 sweep M — `mask unless` closure: masked serializers, raw-serializer uses, history entries", (variants) => {
  for (const c of CASES.filter((x) => x.masks.length > 0)) {
    for (const v of variants) {
      if (!declared(c, v)) continue;
      it(
        `${c.key} × ${v.id}`,
        async () => {
          const m = await maskResult(c, v);
          if (m === null) return;
          expect(
            m.findings,
            `${c.key} × ${v.id}: a masked field reaches the wire unmasked`,
          ).toEqual([]);
          expect(
            m.masked,
            `${c.key} × ${v.id}: no masked serializer located — M1 checked nothing`,
          ).toBeGreaterThan(0);
        },
        TIMEOUT,
      );
    }
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Population vacuity + pin hygiene.
// ─────────────────────────────────────────────────────────────────────────────

describe("M-T9.41 — the census reached what it claims to reach", (variants) => {
  it("the population carries every shape the sweeps are about", () => {
    const keys = CASES.map((c) => c.key);
    for (const expected of [
      "corpus/policy-deny",
      "corpus/policy-document",
      "corpus/find-bypass",
      "corpus/projection-agg-filters",
      "corpus/tenancy-hierarchy",
      "corpus/tenancy-owned",
      "corpus/principal-read-filter",
      "corpus/lifecycle-guard",
      "corpus/read-gates",
      "corpus/field-mask",
      "census/leak-shapes",
      "census/gate-shapes",
    ]) {
      expect(keys, `${expected} fell out of the emitted census population`).toContain(expected);
    }
  });

  it(
    "the two census-local fixtures are accepted by EVERY variant (no adapter refusal hides a leak shape)",
    async () => {
      for (const key of ["census/leak-shapes", "census/gate-shapes"]) {
        const c = CASES.find((x) => x.key === key)!;
        for (const v of variants) {
          const got = await cell(c, v);
          expect("refused" in got ? got.refused : [], `${key} × ${v.id} refused`).toEqual([]);
        }
      }
    },
    TIMEOUT,
  );

  it(
    "every variant censused every conjunct kind, every gate class and the mask closure",
    async () => {
      for (const v of variants) {
        const t = {
          conjuncts: new Set<string>(),
          gateClasses: new Set<string>(),
          masked: 0,
          raw: 0,
          history: 0,
          sites: 0,
        };
        for (const c of CASES) {
          if (!declared(c, v)) continue;
          const r = c.agg.length ? await scopeResult(c, v) : null;
          if (r) {
            t.sites += r.sites.length;
            for (const agg of c.agg) {
              const seen = checked(r, agg.name);
              if (seen.length === 0) continue;
              for (const f of agg.filters) t.conjuncts.add(f.kind);
              if (agg.writeScope && seen.some((s) => s.kind === "commandLoad"))
                t.conjuncts.add("writeScope");
              if (seen.some((s) => s.own)) t.conjuncts.add("own");
              if (seen.some((s) => s.bypass.bypassAll || s.bypass.bypassCaps.length > 0))
                t.conjuncts.add("bypass");
            }
          }
          if (c.gates.length && (await gateResult(c, v)) !== null) {
            for (const g of c.gates) t.gateClasses.add(g.key.split(" ")[0]!);
          }
          const m = c.masks.length ? await maskResult(c, v) : null;
          if (m) {
            t.masked += m.masked;
            t.raw += m.rawUses;
            t.history += m.historyKeys;
          }
        }
        expect(t.sites, `${v.id}: no read sites censused`).toBeGreaterThan(50);
        for (const kind of ["principal", "deny", "writeScope", "own", "bypass"]) {
          expect(
            [...t.conjuncts],
            `${v.id}: no checked read exercised the "${kind}" conjunct`,
          ).toContain(kind);
        }
        for (const cls of [
          "operation",
          "create",
          "destroy",
          "find",
          // No change trail on MikroORM, so no history read to gate.
          ...(v.persistence === "mikroorm" ? [] : ["history"]),
          "projection",
          "workflow",
          "workflowInstances",
          "handler",
        ]) {
          expect(
            [...t.gateClasses],
            `${v.id}: no \`requires\` gate of class "${cls}" censused`,
          ).toContain(cls);
        }
        expect(t.masked, `${v.id}: M1 saw no masked serializer`).toBeGreaterThan(0);
        // node writes no audit copy through a raw serializer: the change observer
        // copies the row itself, so any raw use there would be an egress.
        if (v.backend === "node") expect(t.raw, `${v.id}: a raw-serializer use`).toBe(0);
        else expect(t.raw, `${v.id}: M2 saw no raw-serializer use`).toBeGreaterThan(0);
        // Node shows a trail as recorded under its own gate, so it masks no entry.
        if (v.backend === "node") expect(t.history, `${v.id}: a masked history entry`).toBe(0);
        else expect(t.history, `${v.id}: M3 saw no audit-history masked entry`).toBeGreaterThan(0);
      }
    },
    TIMEOUT,
  );

  it("every pin names a censused cell, and the per-class tallies match the pins", () => {
    const cells = new Set(
      CASES.flatMap((c) => VARIANTS.filter((v) => declared(c, v)).map((v) => `${c.key} ${v.id}`)),
    );
    for (const k of Object.keys(EMITTED_FINDING_PINS)) {
      expect(cells, `stale pin cell "${k}" — no such (source, variant) is censused`).toContain(k);
    }
    const tallies: Record<string, number> = {};
    const byText = new Map(Object.entries(R).map(([name, text]) => [text, name]));
    for (const pins of Object.values(EMITTED_FINDING_PINS)) {
      for (const reason of Object.values(pins)) {
        const cls = byText.get(reason as (typeof R)[keyof typeof R]);
        expect(cls, `a pin carries a reason that is not an R.* class: ${reason}`).toBeDefined();
        tallies[cls!] = (tallies[cls!] ?? 0) + 1;
      }
    }
    expect(tallies).toEqual(PIN_CLASS_CENSUS);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Mutation proofs on generated output.
// ─────────────────────────────────────────────────────────────────────────────

interface Edit {
  /** The emitted file (path suffix / pattern). */
  readonly file: RegExp;
  /** Start the search here (a method / route / def) so the edit lands on the
   *  intended site and not a same-text sibling. */
  readonly after?: string;
  readonly from: string;
  readonly to: string;
  /** Delete the whole line holding `from` rather than substituting it. */
  readonly deleteLine?: boolean;
}

/** Apply `edits` to a COPY of the file map; throws if any edit did not apply,
 *  so a proof can never pass on an unseeded tree. */
function seed(files: ReadonlyMap<string, string>, edits: readonly Edit[]): Map<string, string> {
  const out = new Map(files);
  for (const e of edits) {
    const matches = [...out.keys()].filter((p) => e.file.test(p));
    if (matches.length !== 1) throw new Error(`seed: ${e.file} matched ${matches.length} files`);
    const p = matches[0]!;
    const text = out.get(p)!;
    const start = e.after ? text.indexOf(e.after) : 0;
    if (start < 0) throw new Error(`seed: anchor "${e.after}" not in ${p}`);
    const at = text.indexOf(e.from, start);
    if (at < 0)
      throw new Error(`seed: "${e.from}" not found after "${e.after ?? "<start>"}" in ${p}`);
    let next: string;
    if (e.deleteLine) {
      const ls = text.lastIndexOf("\n", at) + 1;
      const le = text.indexOf("\n", at);
      next = text.slice(0, ls) + text.slice(le < 0 ? text.length : le + 1);
    } else {
      next = text.slice(0, at) + e.to + text.slice(at + e.from.length);
    }
    if (next === text) throw new Error(`seed: edit on ${p} changed nothing`);
    out.set(p, next);
  }
  return out;
}

/** F2-ADP-1 (#2668 wave 1): a read `ignoring *` on a `policy { deny }` aggregate
 *  lifts the deny carve-out with the bypass.  Seeded in each backend's own
 *  spelling of the `everything` read (`find(SecretsEverything(c)) ignoring *`) — for .NET, literally the two shipped
 *  defects (EF's parameterless `IgnoreQueryFilters()`, Dapper's dropped
 *  `AND 1 = 0`); for java, whose deny is an entity-level `@SQLRestriction`
 *  nothing can lift, the only way the bypass could reach it: the carve-out
 *  demoted to a named Hibernate `@Filter` that the bypassing read disables. */
const LEAK_DENY: Record<VariantId, Edit[]> = {
  node: [
    {
      file: /secret\.repository\.ts$/,
      after: "async findFirstSecretsEverythingIgnoringAll(",
      from: 'and(secretsEverythingCriterion(c), secretScope({ ignoring: "*", by: this.#work.caller }))',
      to: "secretsEverythingCriterion(c)",
    },
  ],
  // The deny carve-out is a named default filter (`loom.deny`) no `ignoring`
  // may switch off; the defect is the bypassing read switching it off too.
  mikroorm: [
    {
      file: /secret\.repository\.ts$/,
      after: "async findFirstSecretsEverythingIgnoringAll(",
      from: '{ orderBy: { id: "asc" }, filters: { "tenantOwned": false } }',
      to: '{ orderBy: { id: "asc" }, filters: { "tenantOwned": false, "loom.deny": false } }',
    },
  ],
  dotnet: [
    {
      file: /Repositories\/SecretRepository\.cs$/,
      after: " FindFirstSecretsEverythingIgnoringAllAsync(",
      from: 'IgnoreQueryFilters(["TenantIdFilter"])',
      to: "IgnoreQueryFilters()",
    },
  ],
  dapper: [
    {
      file: /Repositories\/SecretRepository\.cs$/,
      after: " FindFirstSecretsEverythingIgnoringAllAsync(",
      from: 'WHERE (code = @c) AND " + SecretScope.WhereIgnoringAll',
      to: 'WHERE (code = @c)"',
    },
  ],
  java: [
    {
      file: /\/Secret\.java$/,
      from: '@SQLRestriction("1 = 0")',
      to: '@FilterDef(name = "deny")\n@Filter(name = "deny", condition = "1 = 0")',
    },
    {
      file: /SecretRepositoryImpl\.java$/,
      after: "findFirstSecretsEverythingIgnoringAll(String c)",
      from: "var result = jpa.findFirstSecretsEverythingIgnoringAll(c,",
      to: 'em.unwrap(org.hibernate.Session.class).disableFilter("deny");\n            var result = jpa.findFirstSecretsEverythingIgnoringAll(c,',
    },
  ],
  // The deny is a hook criterion no `ignoring` gates; seeded as the one way the
  // bypass could reach it — the hook gating it like a capability.
  python: [
    {
      file: /app\/host\/read_scope\.py$/,
      after: "def _secret_scope(",
      from: "    # policy deny\n    criteria.append(",
      to: '    # policy deny\n    if not _bypassed("policy", ignoring):\n        criteria.append(',
    },
  ],
  // The deny is `base_query/0`'s, which no `skip_filters:` reaches; seeded as
  // the one way the bypass could reach it — the schema hosting it as a
  // skippable `prepare_query` clause.
  elixir: [
    {
      file: /\/secret\.ex$/,
      from: 'def base_query, do: Ecto.Query.from(record in __MODULE__, where: fragment("false"))',
      to: 'def base_query, do: Ecto.Query.from(record in __MODULE__)\n\n  def __filter__(query, :policy, _current_user),\n    do: Ecto.Query.where(query, [record], fragment("false"))',
    },
  ],
};

/** Audit A1 (9b9bed126, `projection-agg-filters`' minting defect): a query-time
 *  aggregation reads the source table directly and ANDs in only its own
 *  `where` — a cross-tenant COUNT.  Seeded on `OrderVolume`'s read in each
 *  backend's projection handler.  EF was never affected (its filter is
 *  model-level), so its seed is the one way EF could be: the read lifting the
 *  model filter. */
const LEAK_AGG: Record<VariantId, Edit[]> = {
  node: [
    {
      file: /host\/query-projections\.store\.ts$/,
      after: "export async function readQueryOrderVolume(",
      from: ".where(orderScope({ by: work.caller }))",
      to: "",
    },
  ],
  // A QueryBuilder read is filtered only through `qb.applyFilters(…)`.
  mikroorm: [
    {
      file: /host\/query-projections\.store\.ts$/,
      after: "export async function readQueryOrderVolume(",
      from: "await qb.applyFilters({});",
      to: "",
    },
  ],
  dotnet: [
    {
      file: /OrderVolumeQpHandler\.cs$/,
      from: "_db.Orders.AsNoTracking()",
      to: "_db.Orders.AsNoTracking().IgnoreQueryFilters()",
    },
  ],
  dapper: [
    {
      file: /OrderVolumeQpHandler\.cs$/,
      from: " WHERE (tenant_id = @currentUserOperatingTenant)",
      to: "",
    },
  ],
  java: [
    {
      file: /StoreQueryProjections\.java$/,
      after: "orderVolume()",
      from: "        Object r = entityManager.createQuery(",
      to: '        entityManager.unwrap(org.hibernate.Session.class).disableFilter("Order_tenantOwned");\n        Object r = entityManager.createQuery(',
    },
  ],
  // The tenant floor is a hook criterion; seeded as the read lifting it.
  python: [
    {
      file: /query_projection_routes\.py$/,
      after: "def order_volume_projection",
      from: "select(func.count()).select_from(OrderRow)",
      to: 'select(func.count()).select_from(OrderRow).execution_options(ignoring=frozenset({"*"}))',
    },
  ],
  // The tenant floor is the schema's `prepare_query` clause; the aggregation
  // read lifts it with the option a bypassing read would pass.
  elixir: [
    {
      file: /order_volume\.ex$/,
      from: "|> RepoRecords.one(current_user: current_user)",
      to: "|> RepoRecords.one(current_user: current_user, skip_filters: [:tenant_owned])",
    },
  ],
};

/** #2446: a `requires` that parses, lowers and emits NOTHING.  Seeded on
 *  `Ticket.close`, whose predicate is byte-identical to `Ticket.reopen`'s — so
 *  a census that only asked "does this detail appear somewhere" would stay
 *  green, and the proof requires `close` named and `reopen` NOT. */
const CLOSE_GUARD = 'Forbidden: currentUser.role == \\"agent\\"';
const NOOP_GATE: Record<VariantId, Edit[]> = {
  node: [
    {
      file: /support\/ticket\.gates\.ts$/,
      after: "export function closeTicket",
      from: CLOSE_GUARD,
      to: "",
      deleteLine: true,
    },
  ],
  mikroorm: [
    {
      file: /support\/ticket\.gates\.ts$/,
      after: "export function closeTicket",
      from: CLOSE_GUARD,
      to: "",
      deleteLine: true,
    },
  ],
  dotnet: [{ file: /Commands\/CloseHandler\.cs$/, from: CLOSE_GUARD, to: "", deleteLine: true }],
  dapper: [{ file: /Commands\/CloseHandler\.cs$/, from: CLOSE_GUARD, to: "", deleteLine: true }],
  java: [
    { file: /TicketService\.java$/, after: " close(", from: CLOSE_GUARD, to: "", deleteLine: true },
  ],
  python: [
    {
      file: /\/tickets\.py$/,
      after: "def close_ticket",
      from: CLOSE_GUARD,
      to: "",
      deleteLine: true,
    },
  ],
  // The gate is rendered twice: ahead of the load (`close_ticket_gate/2`, the
  // gate ladder's row-free rung) and inside the operation function (every
  // other caller of the context).  The no-op seed empties both.
  elixir: [
    {
      file: /lib\/d\/support\.ex$/,
      after: "def close_ticket_gate(",
      from: CLOSE_GUARD,
      to: "",
      deleteLine: true,
    },
    {
      file: /lib\/d\/support\.ex$/,
      after: "def close_ticket(",
      from: CLOSE_GUARD,
      to: "",
      deleteLine: true,
    },
  ],
};

/** A masked field reaching the wire.  Where a backend has a raw/masked
 *  serializer pair, the seed routes one READ through the raw one (M2); .NET
 *  builds each read's response inline, so its seed swaps one field's predicate
 *  out of the construction (M1); and elixir's history entry list gains a
 *  masked key outside its guard (M3). */
const MASK_LEAK: Record<VariantId, Edit[]> = {
  node: [
    {
      file: /staff\/dispatch\.ts$/,
      from: "employeeWire(item, viewer)",
      to: "employeeSnapshot(item)",
    },
  ],
  mikroorm: [
    {
      file: /staff\/dispatch\.ts$/,
      from: "employeeWire(item, viewer)",
      to: "employeeSnapshot(item)",
    },
  ],
  dotnet: [{ file: /GetEmployeeByIdHandler\.cs$/, from: '"people.unmask"', to: '"people.view"' }],
  dapper: [{ file: /GetEmployeeByIdHandler\.cs$/, from: '"people.unmask"', to: '"people.view"' }],
  java: [
    {
      file: /EmployeeService\.java$/,
      from: "EmployeeResponse::fromMasked",
      to: "EmployeeResponse::from",
    },
  ],
  python: [
    {
      file: /\/employees\.py$/,
      from: "return repo.to_wire_masked(await repo.get_by_id(EmployeeId(id)))",
      to: "return repo.to_wire(await repo.get_by_id(EmployeeId(id)))",
    },
  ],
  elixir: [
    {
      file: /employee_repository\.ex$/,
      from: 'Enum.flat_map(["name", "grade"]',
      to: 'Enum.flat_map(["name", "grade", "salary"]',
    },
  ],
};

/** The same leak on a contained PART's masked field: the part's redaction
 *  reads a predicate the caller always satisfies (or, on java, the root maps
 *  the part through its unmasked `from`). */
const MASK_PART_LEAK: Record<VariantId, Edit[]> = {
  node: [
    {
      file: /employee\.wire\.ts$/,
      from: '"people.unmask")) ? e.note',
      to: '"people.view")) ? e.note',
    },
  ],
  mikroorm: [
    {
      file: /employee\.wire\.ts$/,
      from: '"people.unmask")) ? e.note',
      to: '"people.view")) ? e.note',
    },
  ],
  dotnet: [
    {
      file: /GetEmployeeByIdHandler\.cs$/,
      from: '"people.unmask"))) ? (string?)(item.Note)',
      to: '"people.view"))) ? (string?)(item.Note)',
    },
  ],
  dapper: [
    {
      file: /GetEmployeeByIdHandler\.cs$/,
      from: '"people.unmask"))) ? (string?)(item.Note)',
      to: '"people.view"))) ? (string?)(item.Note)',
    },
  ],
  java: [
    {
      file: /\/EmployeeResponse\.java$/,
      from: "ReviewResponse::fromMasked",
      to: "ReviewResponse::from",
    },
  ],
  python: [
    {
      file: /employee_repository\.py$/,
      from: '"people.unmask" in viewer.permissions)):\n                        reviews_item["note"]',
      to: '"people.view" in viewer.permissions)):\n                        reviews_item["note"]',
    },
  ],
  elixir: [
    {
      file: /employee_controller\.ex$/,
      from: '"people.unmask")), do: masked_0, else: Map.put(masked_0, "note"',
      to: '"people.view")), do: masked_0, else: Map.put(masked_0, "note"',
    },
  ],
};

const caseOf = (key: string): Case => {
  const c = CASES.find((x) => x.key === key);
  if (!c) throw new Error(`${key} not in the census population`);
  return c;
};
async function filesOf(key: string, v: Variant): Promise<Map<string, string>> {
  const got = await cell(caseOf(key), v);
  if ("refused" in got) throw new Error(`${key} × ${v.id} refused: ${got.refused.join(", ")}`);
  return got.files;
}
const newFindings = (seeded: Finding[], clean: Finding[]): Finding[] => {
  const before = new Set(clean.map(findingKey));
  return seeded.filter((f) => !before.has(findingKey(f)));
};

describe("M-T9.41 mutation proofs — the historical leaks re-seeded on EMITTED code, per variant", (variants) => {
  for (const v of variants) {
    it(
      `${v.id}: F2-ADP-1 — \`ignoring *\` lifting the deny carve-out is named at the \`everything\` read`,
      async () => {
        const c = caseOf("census/leak-shapes");
        const files = await filesOf(c.key, v);
        const clean = scopeFilterSweep(v.id, files, c.agg).findings;
        expect(clean.map(findingKey), "the unseeded tree must be clean").toEqual([]);
        const fresh = newFindings(
          scopeFilterSweep(v.id, seed(files, LEAK_DENY[v.id]), c.agg).findings,
          clean,
        );
        expect(fresh.length, `${v.id}: the seeded deny drop was NOT caught`).toBeGreaterThan(0);
        for (const f of fresh) {
          expect([f.problem, f.conjunct, f.aggregate]).toEqual(["missing", "deny", "Secret"]);
          expect(norm(f.scope)).toContain("everything");
        }
      },
      TIMEOUT,
    );

    it(
      `${v.id}: audit A1 — an aggregation read without the tenant conjunct is named at \`OrderVolume\``,
      async () => {
        const c = caseOf("census/leak-shapes");
        const files = await filesOf(c.key, v);
        const clean = scopeFilterSweep(v.id, files, c.agg).findings;
        const seededFile = LEAK_AGG[v.id][0]!.file;
        const fresh = newFindings(
          scopeFilterSweep(v.id, seed(files, LEAK_AGG[v.id]), c.agg).findings,
          clean,
        );
        expect(fresh.length, `${v.id}: the seeded aggregation leak was NOT caught`).toBeGreaterThan(
          0,
        );
        for (const f of fresh) {
          expect([f.problem, f.conjunct, f.aggregate]).toEqual(["missing", "principal", "Order"]);
          expect(seededFile.test(f.file), `finding outside the seeded file: ${findingKey(f)}`).toBe(
            true,
          );
        }
      },
      TIMEOUT,
    );

    it(
      `${v.id}: #2446 — a no-op \`requires\` on \`close\` is named, and its identical twin \`reopen\` is not`,
      async () => {
        const c = caseOf("census/gate-shapes");
        const files = await filesOf(c.key, v);
        const got = await cell(c, v);
        const gates = "refused" in got ? [] : got.gates;
        const unapplied = (f: Map<string, string>): string[] =>
          unappliedGates(gates, gateSites(v.id, f), v.id);
        expect(unapplied(files)).toEqual([]);
        expect(unapplied(seed(files, NOOP_GATE[v.id]))).toEqual(["operation Ticket.close"]);
      },
      TIMEOUT,
    );

    it(
      `${v.id}: \`mask unless\` — a masked field reaching the wire unmasked is named`,
      async () => {
        const c = caseOf("corpus/field-mask");
        const files = await filesOf(c.key, v);
        expect(maskSweep(v.id, files, c.masks).findings).toEqual([]);
        const seeded = maskSweep(v.id, seed(files, MASK_LEAK[v.id]), c.masks).findings;
        expect(seeded.length, `${v.id}: the seeded mask leak was NOT caught`).toBeGreaterThan(0);
      },
      TIMEOUT,
    );

    it(
      `${v.id}: \`mask unless\` — a contained part's masked field reaching the wire unmasked is named`,
      async () => {
        const c = caseOf("corpus/field-mask");
        const files = await filesOf(c.key, v);
        const seeded = maskSweep(v.id, seed(files, MASK_PART_LEAK[v.id]), c.masks).findings;
        expect(seeded.length, `${v.id}: the seeded part mask leak was NOT caught`).toBeGreaterThan(
          0,
        );
      },
      TIMEOUT,
    );
  }
});

// A gate that is constant in the IR is written differently: one that refuses everyone as
// its bare `throw`, one that refuses nobody not at all.  The second leaves nothing in the
// output to find, so every one is listed (`OPEN_GATES`): a gate that turns constant by
// mistake shows up as a line of that list.
describeNode("constant gates — the entries a model leaves open are the listed ones (node)", () => {
  it("lists every gate that is constant true in the IR, and no other", () => {
    const open = Object.fromEntries(
      CASES.map((c) => [c.key, openGates(c.model)] as const).filter(([, g]) => g.length > 0),
    );
    expect(
      open,
      "a gate that admits everyone is not in the list, or a listed one no longer does. Check " +
        "that the model means it, then edit OPEN_GATES in authz-emitted-census-pins.ts",
    ).toEqual(OPEN_GATES);
  });

  it("a closed gate turned open in the model is named", async () => {
    const closed = withPlurals(caseOf("corpus/by-id-deny-handlers").tokenized);
    const turned = closed.replace("read Secret requires false", "read Secret requires true");
    expect(turned).not.toBe(closed);
    const of = async (text: string) =>
      openGates(await buildLoomModel(text.replaceAll("__PLATFORM__", platformSource("node"))));
    const before = await of(closed);
    expect((await of(turned)).filter((g) => !before.includes(g))).toEqual(
      expect.arrayContaining(["find Secret.all: Forbidden: find all"]),
    );
  });
});

const LIST = { file: /vault\/dispatch\.ts$/, after: "function pageListVaultDeadLetters(" };
const BY_ID = { file: /vault\/dispatch\.ts$/, after: "function dispatchGetVaultDeadLetterById(" };
const ACT = { file: /halls\/deadLetter\.gates\.ts$/, after: "function retryDeadLetter" };
const REFUSAL = 'throw new ForbiddenError("Forbidden: ';
/** What may go wrong with a constant gate, each with the finding that names it. */
const CONSTANT_GATE_LEAKS: readonly (readonly [
  what: string,
  key: string,
  edit: Edit,
  finding: string,
])[] = [
  [
    "a closed gate taken out",
    "corpus/builtin-records-ungated",
    { ...LIST, from: `${REFUSAL}find all`, to: "", deleteLine: true },
    "B Vault.ListVaultDeadLetters: Forbidden: find all",
  ],
  [
    "a closed gate turned open",
    "corpus/builtin-records-ungated",
    { ...LIST, from: REFUSAL, to: `if (!(true)) ${REFUSAL}` },
    "B Vault.ListVaultDeadLetters: Forbidden: find all",
  ],
  [
    "a closed gate under a condition that admits somebody",
    "corpus/builtin-records-ungated",
    { ...LIST, from: REFUSAL, to: `for (const _ of []) ${REFUSAL}` },
    "B Vault.ListVaultDeadLetters: Forbidden: find all",
  ],
  [
    "a read moved ahead of a closed gate",
    "corpus/builtin-records-ungated",
    {
      ...BY_ID,
      from: REFUSAL,
      to: `const row = await deadLetterRepository.findById(query.id);\n  ${REFUSAL}`,
    },
    "B Vault.GetVaultDeadLetterById: Forbidden: find byId",
  ],
  [
    "a closed gate of an act taken out",
    "corpus/dead-letter-error",
    { ...ACT, from: `${REFUSAL}write`, to: "", deleteLine: true },
    "B Halls.RetryHallsDeadLetter: Forbidden: write DeadLetter",
  ],
  [
    "a write moved ahead of a closed gate of an act",
    "corpus/dead-letter-error",
    {
      file: /halls\/dispatch\.ts$/,
      after: "function dispatchRetryHallsDeadLetter(",
      from: "const changedDeadLetter",
      to: "await deadLetterRepository.save(deadLetter);\n    const changedDeadLetter",
    },
    "B Halls.RetryHallsDeadLetter: Forbidden: write DeadLetter",
  ],
  [
    "a role gate that became a bare refusal",
    "corpus/dead-letter-error",
    {
      file: /halls\/dispatch\.ts$/,
      after: "function dispatchRetryHallsDeadLetter(",
      from: 'if (currentUser.isSystem || currentUser.role !== "operator") throw',
      to: "throw",
    },
    "B Halls.RetryHallsDeadLetter: Forbidden: find byId",
  ],
  [
    "a role gate taken out ahead of a closed one",
    "corpus/dead-letter-error",
    {
      file: /halls\/dispatch\.ts$/,
      after: "function dispatchRetryHallsDeadLetter(",
      from: `${REFUSAL}find byId`,
      to: "",
      deleteLine: true,
    },
    "B Halls.RetryHallsDeadLetter: Forbidden: find byId",
  ],
];

describeNode(
  "mutation proofs — a constant gate that no longer holds is named (node)",
  (variants) => {
    for (const [what, key, edit, finding] of CONSTANT_GATE_LEAKS) {
      for (const v of variants.filter((x) => isNodeVariant(x.id))) {
        it(
          `${v.id}: ${what}`,
          async () => {
            const c = caseOf(key);
            const got = await cell(c, v);
            if ("refused" in got) throw new Error(`refused: ${got.refused.join(", ")}`);
            const found = (files: Map<string, string>) => [
              ...nodeCallFindings(files, got.gates, got.emitted),
              ...unappliedGates(got.gates, gateSites(v.id, files), v.id),
            ];
            expect(found(got.files)).toEqual([]);
            expect(found(seed(got.files, [edit]))).toContain(finding);
          },
          TIMEOUT,
        );
      }
    }
  },
);

/** Refusals no handler's own gate list holds: each is a decision of its plan
 *  function (`test/_helpers/node-refusals.ts`), so the census must miss it when
 *  the one line that renders it goes. */
const PLANNED_REFUSALS: readonly (readonly [
  what: string,
  key: string,
  file: RegExp,
  line: RegExp,
])[] = [
  [
    "a concrete's gate on its base's list",
    "inheritance-read-gates",
    /vehicle\.query\.ts$/,
    /find all/,
  ],
  ["the `requires` of a start an event triggers", "system-gate", /\.workflow\.ts$/, /Forbidden: /],
  ["whose row a tenant block writes", "cross-tenant-write", /desk\/dispatch\.ts$/, /tenant\) !== /],
  [
    "whether an event's tenant is a partner",
    "tenant-links",
    /directory\/dispatch\.ts$/,
    /"Pinged"/,
  ],
  [
    "the same, in an operation's save",
    "tenant-links",
    /bulletin\.repository\.ts$/,
    /of pendingEvents\) if/,
  ],
  [
    "whether the tenant entered is closed",
    "tenant-closed",
    /auth\/callers\.ts$/,
    /the tenant cannot be entered/,
  ],
];

/** What the generator refuses to emit, so that nothing is there to take out. */
const NOT_EMITTED: Readonly<Record<string, readonly string[]>> = {
  "tenant-links × mikroorm": ["loom.with-operation", "loom.observe-persistence-unsupported"],
};

describeNode("mutation proofs — a leak in the reads of an event stream (node)", () => {
  const repository = /orders\/order\.repository\.ts$/;
  it.each([
    [
      "a by-id read without its scope",
      {
        file: repository,
        after: "async findById(",
        from: ", orderStreamScope({ by: this.#work.caller })",
        to: "",
      },
      "node missing:principal Order@findById (orders/order.repository.ts)",
    ],
    [
      "a list read that switches the scope off",
      { file: repository, after: "async all(", from: "this._loadAll()", to: "this._loadAll(null)" },
      "node missing:principal Order@all (orders/order.repository.ts)",
    ],
    [
      "a history read that asks nobody",
      {
        file: repository,
        after: "async readEventStream(",
        from: "if (!(await this.findById(id))) return null;",
        to: "",
        deleteLine: true,
      },
      "node unclassified Order@readEventStream (orders/order.repository.ts)",
    ],
  ] as const)(
    "names %s",
    async (_what, edit, finding) => {
      const c = caseOf("corpus/es-tenant-bypass");
      const files = await filesOf(c.key, VARIANTS.find((v) => v.id === "node")!);
      const findings = (f: ReadonlyMap<string, string>) =>
        scopeFilterSweep("node", f, c.agg).findings.map(findingKey);
      expect(findings(files)).toEqual([]);
      expect(findings(seed(files, [edit]))).toContain(finding);
    },
    TIMEOUT,
  );
});

describeNode(
  "mutation proofs — a refusal the plan decides, taken out of the emitted code (node)",
  (variants) => {
    for (const [what, key, path, line] of PLANNED_REFUSALS) {
      for (const v of variants.filter((x) => isNodeVariant(x.id))) {
        const c = caseOf(`corpus/${key}`);
        if (!declared(c, v)) continue;
        it(
          `${v.id}: ${what}`,
          async () => {
            const got = await cell(c, v);
            if ("refused" in got) {
              expect(got.refused, "refused for another reason").toEqual(
                NOT_EMITTED[`${key} × ${v.id}`],
              );
              return;
            }
            const [file] = [...got.files.keys()].filter((p) => path.test(p));
            const lines = got.files.get(file!)!.split("\n");
            const at = lines.findIndex((l) => line.test(l) && l.includes("ForbiddenError"));
            expect(at, "nothing to take out").toBeGreaterThan(-1);
            const without = new Map(got.files).set(
              file!,
              lines.filter((_, i) => i !== at).join("\n"),
            );
            const found = nodeCallFindings(without, got.gates, got.emitted);
            expect(found.length, found.join("\n")).toBeGreaterThan(0);
            expect(found.every((f) => f.startsWith("R "))).toBe(true);
          },
          TIMEOUT,
        );
      }
    }
  },
);

// The census finds a body's code by the name it is emitted under.  A name that
// stops matching must read as a refusal lost, never as nothing owed.
describeNode(
  "reach — every body the plan gives a refusal is found, and a renamed one is missed (node)",
  (variants) => {
    for (const key of new Set(PLANNED_REFUSALS.map(([, k]) => k))) {
      for (const v of variants.filter((x) => isNodeVariant(x.id))) {
        const c = caseOf(`corpus/${key}`);
        if (!declared(c, v)) continue;
        it(
          `${v.id}: ${key}`,
          async () => {
            const got = await cell(c, v);
            if ("refused" in got) {
              expect(got.refused, "refused for another reason").toEqual(
                NOT_EMITTED[`${key} × ${v.id}`],
              );
              return;
            }
            const { planned, matched } = owedRefusals(nodeAppsOf(got.files), got.emitted);
            expect(planned.length, "the plan asks nothing of this fixture").toBeGreaterThan(0);
            expect([...matched.keys()].sort()).toEqual([...planned].sort());
            for (const [body, labels] of matched) {
              const renamed = new Map(got.files);
              for (const [path, text] of got.files) {
                let out = text;
                for (const l of labels) {
                  // A private method keeps its `#`.
                  const [name, moved] = l.startsWith("#")
                    ? [l, "#movedAway"]
                    : [`\\b${l}`, "movedAway"];
                  out = out.replace(new RegExp(`${name}\\b`, "g"), moved);
                }
                renamed.set(path, out);
              }
              const found = nodeCallFindings(renamed, got.gates, got.emitted);
              expect(
                found.filter((f) => f.startsWith(`R ${body}: `)),
                `${body}, emitted as ${[...labels].join(", ")}`,
              ).not.toEqual([]);
            }
          },
          TIMEOUT,
        );
      }
    }
  },
);

// `#stored` reads past the caller's scope, so its row may reach an observer only.
describe("the unscoped read of a stored row", () => {
  it.each(["tenant-named-gate", "principal-copy"])(
    "is private, and called for an observer's `persisted` alone: %s",
    async (key) => {
      const files = await filesOf(`corpus/${key}`, VARIANTS.find((v) => v.id === "node")!);
      const text = [...files].filter(([p]) => p.endsWith(".repository.ts")).map(([, t]) => t);
      const uses = text.join("\n").match(/^.*\bstored\(id.*$|^.*#stored\(.*$/gm) ?? [];
      const calls = uses.filter((l) => !/^ {2}async #stored\(id: /.test(l));
      expect(calls.length).toBeGreaterThan(0);
      // Read aside: on the body's own work it would answer the changed copy.
      for (const l of calls)
        expect(l).toMatch(
          /^ {4}const persisted = .*new \w+Repository\(readingAside\(this\.#work\)\)\.#stored\(/,
        );
    },
    TIMEOUT,
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. The pin redirect.
// ─────────────────────────────────────────────────────────────────────────────

/** The IR-census pin classes whose gate is a data-scope or field-level gate —
 *  un-refusable at the STATUS level by a second harness principal, and exactly
 *  what this census proves applied. */
const REDIRECTED: Record<string, "scope" | "mask"> = {
  [IR_PIN_REASONS.principalFreeGate]: "scope",
  [IR_PIN_REASONS.sharedTenancyIdentity]: "scope",
  [IR_PIN_REASONS.maskIsNotAStatus]: "mask",
};

describe("M-T9.41 — the IR census's un-refusable pins are proven APPLIED on emitted code", (variants) => {
  const redirected = Object.entries(AUTHZ_GATE_PINS)
    .filter(([k]) => k.startsWith("corpus/"))
    .flatMap(([k, pins]) =>
      Object.entries(pins)
        .filter(([, reason]) => reason in REDIRECTED)
        .map(([surface, reason]) => ({ caseKey: k, surface, kind: REDIRECTED[reason]! })),
    );

  it("there are redirected pins to prove (the redirect is not vacuous)", () => {
    expect(redirected.length).toBeGreaterThan(50);
  });

  for (const pin of redirected) {
    it(
      `${pin.caseKey}: ${pin.surface}`,
      async () => {
        const c = caseOf(pin.caseKey);
        // The surface's aggregate, off its `/api/<segment>` path; a query-time
        // projection's route is its source aggregate's read.
        const routePath = pin.surface.split(" ")[2]!;
        const segment = routePath.split("/")[2]!;
        installPlurals(c.model);
        const contexts = c.model.systems.flatMap((s) => s.subdomains.flatMap((d) => d.contexts));
        const aggs = contexts.flatMap((x) => x.aggregates);
        const projected = pin.surface.startsWith("projectionQuery ")
          ? contexts
              .flatMap((x) => x.projections)
              .find((p) => snake(p.name) === routePath.split("/")[3])?.query?.source
          : undefined;
        const agg = aggs.find((a) =>
          projected ? a.name === projected : aggregateSegment(a.name) === segment,
        );
        expect(agg, `no aggregate serves /api/${segment}`).toBeDefined();
        for (const v of variants) {
          if (!declared(c, v)) continue;
          let proven: boolean;
          if (pin.kind === "scope") {
            const r = await scopeResult(c, v);
            if (r === null) continue;
            // A TPC base owns no table: its polymorphic read merges each
            // concrete's own scoped read, so the gate is applied where every
            // concrete's is.
            const owners = isTpcBase(agg!, aggs) ? tpcConcretesOf(agg!, aggs) : [agg!];
            // A variant that emits no such aggregate serves no route to prove.
            const got = await cell(c, v);
            if ("refused" in got) continue;
            if (!owners.some((o) => got.agg.some((a) => a.name === o.name))) {
              if (c.agg.some((a) => a.name === agg!.name)) continue;
            }
            proven = owners.every(
              (o) =>
                c.agg.some((a) => a.name === o.name) &&
                checked(r, o.name).length > 0 &&
                !r.findings.some((f) => f.aggregate === o.name && f.problem !== "retained"),
            );
          } else {
            const m = await maskResult(c, v);
            if (m === null) continue;
            proven =
              c.masks.some((x) => x.aggregate === agg!.name) &&
              m.masked > 0 &&
              m.findings.length === 0;
          }
          expect(
            proven,
            `${pin.caseKey} × ${v.id}: pinned as un-refusable at runtime, but the emitted census does ` +
              `not prove ${agg!.name}'s ${pin.kind} gate applied on this backend`,
          ).toBe(true);
        }
      },
      TIMEOUT,
    );
  }
});
