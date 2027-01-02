// The probe generator: the tenant, authorization and rule probes the
// conformance gate runs against a server, derived from the model's plan facts.
//
// A probe is data: the principals it needs, the requests it makes as each of
// them, and what each answer must be.  Every probe names the model rule it
// tests (`ProbeRule`), so a failure reads "requires: Invoice.writeOff requires
// currentUser.role == agent", never only "expected 403, got 204".
//
// What is probed is decided per entry kind (`ENTRY_KIND_PROBES`), per gate
// rung (`GATE_STEP_PROBES`) and per mask point (`MASK_POINT_PROBES`): each
// table is keyed by the plan's own union, so a new entry kind, rung or mask
// point does not compile until it has a probe decision
// (`test/conformance/probe-census.test.ts` also proves every decision is
// reached).  A rule the generator cannot turn into concrete requests (a gate
// it cannot solve, an aggregate with no create operation) is listed in
// `notProbed` with the reason, never dropped silently.
//
// The facts come from `entrySurface` (entries, principals, tenancy stances,
// gate ladders, mask points) and `entryRules` (gates with their source, the
// save rules, references, merge-patch, the concurrency rung); request bodies
// are built from the reference OpenAPI document the server is judged against.
//
// Principals are templates: a tenant claim is `{{tenant:A}}` / `{{tenant:B}}`
// and every principal's `sub` is fresh, filled in by the runner per probe, so
// two probes never see each other's rows and a run needs no reset.
//
// Pure and browser-safe.

import { claimPathFor } from "../generator/_auth/claim-types.js";
import { isNumberSized, sizeOf } from "../ir/enrich/codec.js";
import { effectivePermissions, roleGrantsTable } from "../ir/plan/effective-permissions.js";
import { type EntryRules, entryRules, type RuleGate } from "../ir/plan/entry-rules.js";
import { type Entry, type EntryKind, entrySurface, httpEntries } from "../ir/plan/entry-surface.js";
import { callGates, type GateStep } from "../ir/plan/gate-ladder.js";
import type { MaskPointKind } from "../ir/plan/mask-points.js";
import { responseMaskedFields } from "../ir/plan/mask-points.js";
import {
  type MembershipRolePlan,
  membershipRole,
  membershipRoleExemptRoutes,
} from "../ir/plan/membership-role.js";
import type { ProbeSubject } from "../ir/plan/probe-requirements.js";
import { PROMISE_OF_RULE_KIND, type ProbeRuleKind, type PromiseId } from "../ir/plan/promises.js";
import {
  foreignReferences,
  inValueObject,
  referencePath,
  rowFieldOf,
  type ScopedReference,
} from "../ir/plan/ref-scope.js";
import type { RowScopeVia } from "../ir/plan/route-scope.js";
import { handWrittenRowFilters } from "../ir/plan/row-scope.js";
import { tenantSourceOf } from "../ir/plan/tenant-source.js";
import type {
  AggregateIR,
  BoundedContextIR,
  DeployableIR,
  ExprIR,
  SystemIR,
  TypeIR,
  ValueObjectIR,
  WorkflowStmtIR,
} from "../ir/types/loom-ir.js";
import { maskedHistoryFields } from "../ir/util/audit-history.js";
import { denyLines } from "../ir/util/policy-lines.js";
import { valueObjectPool } from "../ir/util/reachable-types.js";
import { valueObjectWire } from "../ir/util/response-wire.js";
import { catalogueRoleNames } from "../ir/util/role-names.js";
import { isBoundAggregate, isRegistry } from "../ir/util/tenancy-registry.js";
import { tenantField } from "../ir/util/tenant-field.js";
import { printGateExpr } from "../ir/util/ui-gate.js";
import {
  walkExprDeep,
  walkStmtExprsDeep,
  walkStmtsDeep,
  walkWorkflowStmtChildren,
} from "../ir/util/walk.js";
import {
  INVITE_EMAIL_CLAIM,
  INVITE_VERIFIED_CLAIM,
  MEMBERSHIP_FEED_HANDLER,
  PRINCIPAL_ROLE,
} from "../util/principal.js";
import {
  holds,
  lengthsRead,
  mentionedLiterals,
  paramsRead,
  patternsRead,
  rowFieldsRead,
  solve,
  userFieldsRead,
  valueIn,
  type Want,
} from "./eval.js";
import { isMarker, resalted, runText, runTextLike } from "./run-text.js";

/** A term of an `and` list; grouped, so it reads the same alone and joined. */
const printWant = (w: Want): string => {
  const text = printGateExpr(w.expr);
  if (!w.want) return `not (${text})`;
  return w.expr.kind === "binary" ? `(${text})` : text;
};

// ── The probe language ──────────────────────────────────────────────────────

/** The kind of model rule a probe tests. */
export type RuleKind = ProbeRuleKind;

/** The model rule a probe tests, as a reader of a failure sees it. */
export interface ProbeRule {
  readonly kind: RuleKind;
  /** e.g. `requires: Invoice.writeOff requires currentUser.role == agent`. */
  readonly statement: string;
  /** The promise this probe proves when its rule kind alone does not say
   *  (the foreign-row probe proves P-9 under a tenancy rule). */
  readonly promise?: PromiseId;
}

/** Which tier a check belongs to (docs/conformance.md → "Tiers"):
 *  `model` — the model's own rules (binding); `oracle` — behaviour beyond the
 *  model the owner made binding: concurrency, merge-patch;
 *  `convention` — reported only. */
export type ProbeTier = "model" | "oracle" | "convention";

/** Who a request is made as.  `claims` are laid over the principal's own for
 *  this request (the invite bind needs the invited e-mail). */
export type Caller =
  | { readonly principal: string; readonly claims?: Readonly<Record<string, unknown>> }
  /** No `Authorization` header at all. */
  | { readonly anonymous: true }
  /** A token for `principal` that the server must refuse. */
  | {
      readonly principal: string;
      readonly token:
        | "forged"
        | "expired"
        | "wrong-issuer"
        | "wrong-audience"
        | "wrong-use"
        | "malformed";
    };

/** One check on one answer.  Strings may hold `{{var}}` placeholders. */
export type Check =
  | { readonly kind: "status"; readonly in: readonly number[]; readonly tier?: ProbeTier }
  /** The JSON value at `pointer` equals `value`. */
  | {
      readonly kind: "json";
      readonly pointer: string;
      readonly value: unknown;
      readonly tier?: ProbeTier;
    }
  /** The JSON value at `pointer` does not equal `value`. */
  | {
      readonly kind: "jsonNot";
      readonly pointer: string;
      readonly value: unknown;
      readonly tier?: ProbeTier;
    }
  /** The answer's body contains none of `values`. */
  | { readonly kind: "absent"; readonly values: readonly string[]; readonly tier?: ProbeTier }
  /** The answer's body contains every one of `values`. */
  | { readonly kind: "present"; readonly values: readonly string[]; readonly tier?: ProbeTier }
  /** The answer carries header `name`. */
  | { readonly kind: "header"; readonly name: string; readonly tier?: ProbeTier };

export interface ProbeStep {
  /** `setup` builds the state the probe needs (a failure there is an error
   *  of the run, not a verdict on the rule); `attack` is the request the rule
   *  decides; `check` reads the state back afterwards. */
  readonly role: "setup" | "attack" | "check";
  readonly as: Caller;
  readonly method: string;
  /** Absolute path under the base URL, with `{{var}}` placeholders. */
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  /** Variables taken from the answer: a JSON pointer (`/id`) or
   *  `header:<name>`. */
  readonly save?: Readonly<Record<string, string>>;
  readonly expect: readonly Check[];
  /** Statuses on which the request is sent again for a few seconds: state the
   *  server may write after its answer (the founder's invite). */
  readonly retryOn?: readonly number[];
  /** Sent only where the probe's last attack was `accepted` (2xx) or `refused`
   *  (anything else): a rule a right server may keep by refusing the request,
   *  or by taking it and doing what the rule says. */
  readonly after?: "accepted" | "refused";
}

/** A principal template: claims by `user` field name.  `{{tenant:A}}` and
 *  `{{tenant:B}}` stand for two tenant values fresh per probe; `id` is filled
 *  with a fresh UUID per principal. */
export interface PrincipalSpec {
  readonly claims: Readonly<Record<string, unknown>>;
  /** The caller is a member of tenant `tenant` with `role`, invited as `email`; the
   *  probe's setup steps make it so.  The runner offers `email` to them as
   *  `{{member:<principal>}}`. */
  readonly member?: { readonly org: "A" | "B"; readonly role: string; readonly email: string };
}

export interface Probe {
  readonly id: string;
  readonly rule: ProbeRule;
  readonly tier: ProbeTier;
  /** `<METHOD> <path>` of the entry the attack calls. */
  readonly entry: string;
  /** The promise it proves; absent for the oracle kinds outside the register. */
  readonly promise?: PromiseId;
  /** The code element the entry belongs to, for `ddd verify`. */
  readonly subject: ProbeSubject;
  readonly title: string;
  readonly principals: Readonly<Record<string, PrincipalSpec>>;
  readonly steps: readonly ProbeStep[];
}

/** A rule the generator could not turn into requests, with the reason. */
export interface NotProbed {
  readonly entry: string;
  readonly rule: ProbeRule | { readonly kind: "entry"; readonly statement: string };
  readonly reason: string;
}

/** An aggregate whose rows the probes say nothing about: a pass covers it only
 *  as far as something else looked. */
export interface Unprobed {
  readonly aggregate: string;
  /** `isolation`: no probe asks whether another tenant reaches its rows.
   *  `rules`: no probe asks anything but whether a caller is signed in. */
  readonly what: "isolation" | "rules";
  /** Why the probes could not be made, each reason once. */
  readonly reasons: readonly string[];
}

export interface ProbeSet {
  readonly deployable: string;
  /** The token claim each `user` field travels in (`id` → `sub`). */
  readonly claimPaths: Readonly<Record<string, string>>;
  /** How the runner spells a fresh tenant value: a UUID for an identifier
   *  claim, else a string. */
  readonly tenantFormat: "uuid" | "string";
  /** The deployable refuses a request without a principal. */
  readonly signIn: boolean;
  readonly probes: readonly Probe[];
  readonly notProbed: readonly NotProbed[];
  readonly unprobed: readonly Unprobed[];
}

// ── The decisions ───────────────────────────────────────────────────────────

/** A probe family: one kind of attack, generated per entry that has the
 *  facts it needs. */
export type ProbeFamily =
  | "authn"
  | "tenancy-floor"
  | "leak-scan"
  | "reference"
  | "requires"
  | "invariant"
  | "mask"
  | "concurrency"
  | "merge-patch";

type Decision =
  | { readonly families: readonly ProbeFamily[] }
  /** Not probed, and why: a kind outside the model's HTTP rules, or one
   *  whose probe needs a capability the gate does not have yet. */
  | { readonly none: string };

/** What the gate probes on each entry kind.  Keyed by `EntryKind`, so a new
 *  kind does not compile without a decision. */
export const ENTRY_KIND_PROBES = {
  create: { families: ["authn", "requires", "invariant", "reference", "tenancy-floor"] },
  getById: { families: ["authn", "tenancy-floor", "requires", "mask", "concurrency"] },
  destroy: { families: ["authn", "tenancy-floor", "requires", "concurrency"] },
  operation: {
    families: [
      "authn",
      "tenancy-floor",
      "requires",
      "invariant",
      "reference",
      "concurrency",
      "merge-patch",
    ],
  },
  gateProbe: { families: ["authn", "tenancy-floor", "requires"] },
  find: { families: ["authn", "tenancy-floor", "requires", "mask"] },
  history: { families: ["authn", "tenancy-floor", "requires", "mask"] },
  workflowStart: { families: ["authn", "requires", "reference"] },
  workflowInstances: {
    none: "deferred: a probe needs a run another tenant started, and the run's id; tracked on #6380",
  },
  workflowInstance: {
    none: "deferred: a probe needs a run another tenant started, and the run's id; tracked on #6380",
  },
  projectionList: { families: ["authn", "requires", "leak-scan"] },
  projectionGet: { families: ["authn", "requires", "leak-scan"] },
  queryProjection: { families: ["authn", "requires", "leak-scan"] },
  explicitRoute: { families: ["authn", "requires", "leak-scan"] },
  health: { none: "infrastructure: anonymous by its declared role; not a model rule" },
  ready: { none: "infrastructure: anonymous by its declared role; not a model rule" },
  metrics: { none: "infrastructure: the scrape token is a deployment secret, not a model rule" },
  openapi: { none: "infrastructure: gated like /metrics; not a model rule" },
  info: {
    none: "infrastructure: gated like /metrics; it reports the generation, not a model rule",
  },
  testReset: { none: "the harness contract's optional reset entry (H5), not a model rule" },
  testClock: { none: "the harness contract's optional test clock (H6), not a model rule" },
  testSettle: { none: "a test-suite hook (`settle`), not a model rule" },
  testMember: { none: "a test-suite hook (`as { role: … }`), not a model rule" },
  testFailSend: { none: "a test-suite hook (`fail send`), not a model rule" },
  authMe: {
    none: "sign-in infrastructure outside the reference document; its 401 is the authn probes' on every api entry",
  },
  authLogin: { none: "the sign-in handshake belongs to the issuer, not the model" },
  authCallback: { none: "the sign-in handshake belongs to the issuer, not the model" },
  authRefresh: { none: "the sign-in handshake belongs to the issuer, not the model" },
  authLogout: { none: "the sign-in handshake belongs to the issuer, not the model" },
  fileUpload: { none: "deferred: multipart bodies; tracked on #6379" },
  fileDownload: { none: "deferred: needs a file another tenant uploaded (multipart); #6379" },
  realtimeEvents: { none: "deferred: a server-sent event stream; tracked on #6379" },
  uiHost: { none: "a bundled ui's pages and assets carry no model rule" },
  gatewayHealth: { none: "a gateway's own health route carries no model rule" },
  gatewayApps: { none: "a gateway's own app list carries no model rule" },
  reactor: { none: "not reachable over HTTP; needs settle and fault injection (#6379)" },
  workflowEventStart: { none: "not reachable over HTTP; needs settle and fault injection (#6379)" },
  projectionFold: { none: "not reachable over HTTP; needs settle and fault injection (#6379)" },
  timer: { none: "not reachable over HTTP; needs a test clock (#6379)" },
  brokerConsumer: { none: "not reachable over HTTP; needs a broker drive (#6379)" },
  outboxRelay: { none: "not reachable over HTTP; needs settle and fault injection (#6379)" },
  inboxPurge: { none: "not reachable over HTTP; needs a test clock (#6379)" },
  uploadCleanup: { none: "not reachable over HTTP; needs a test clock (#6379)" },
} as const satisfies Record<EntryKind, Decision>;

/** Entry kinds whose answer no probe reads for a masked value, because the
 *  body decides what it is.  The attack sweep reads every answer of every
 *  route, these included (`sweep.ts`). */
export const SWEPT_FOR_MASKS: ReadonlySet<EntryKind> = new Set([
  "workflowStart",
  "explicitRoute",
  "operation",
]);

/** What the gate probes on each rung of an entry's ladder. */
export const GATE_STEP_PROBES = {
  authn: { families: ["authn"] },
  shape: { none: "the framework's binding: covered by the wire-contract tier" },
  read: { families: ["requires"] },
  requires: { families: ["requires"] },
  load: { families: ["tenancy-floor"] },
  "row-requires": { families: ["requires"] },
  version: { families: ["concurrency"] },
  when: { none: "deferred: a `when` needs the row put in a wrong state first; tracked on #6380" },
  domain: { families: ["invariant"] },
} as const satisfies Record<GateStep, Decision>;

/** What the gate probes at each mask point. */
export const MASK_POINT_PROBES = {
  response: { families: ["mask"] },
  history: { families: ["mask"] },
  eventStream: {
    none: "deferred: a stored event's masked field, on the stream read; tracked on #6380",
  },
  deadLetter: {
    none: "deferred: a parked delivery needs a failing listener; tracked on #6380",
  },
  projectionSource: { none: "deferred: a projection over another aggregate; tracked on #6380" },
  projectionJoin: { none: "deferred: a projection over another aggregate; tracked on #6380" },
  projectionRows: { none: "deferred: folded rows need settle (#6379)" },
  workflowInstance: { none: "deferred with workflowInstances (#6380)" },
  eventFrame: { none: "deferred with realtimeEvents (#6379)" },
} as const satisfies Record<MaskPointKind, Decision>;

/** How each row-scope route reaches its rows, and what proves the scope. */
export const ROW_SCOPE_VIA_PROBES = {
  route: { families: ["tenancy-floor"] },
  body: { families: ["leak-scan", "reference"] },
  projectionSource: { families: ["leak-scan"] },
  projectionJoin: { families: ["leak-scan"] },
  fileHolder: { none: "deferred with fileDownload (#6379)" },
} as const satisfies Record<RowScopeVia, Decision>;

export function familiesOf(kind: EntryKind): readonly ProbeFamily[] {
  const d: Decision = ENTRY_KIND_PROBES[kind];
  return "families" in d ? d.families : [];
}

// ── OpenAPI helpers ─────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
export interface OpenApiDoc {
  readonly paths: Record<string, Record<string, Json>>;
  readonly components?: { readonly schemas?: Record<string, Json> };
}

function resolveSchema(doc: OpenApiDoc, s: unknown): Json | undefined {
  let cur = s as Json | undefined;
  for (let i = 0; i < 20 && cur && typeof cur.$ref === "string"; i++) {
    const name = (cur.$ref as string).replace("#/components/schemas/", "");
    cur = doc.components?.schemas?.[name];
  }
  return cur;
}

function operationOf(doc: OpenApiDoc, method: string, path: string): Json | undefined {
  return doc.paths[path]?.[method];
}

function requestSchemaOf(doc: OpenApiDoc, op: Json | undefined): Json | undefined {
  const content = (op?.requestBody as Json | undefined)?.content as Json | undefined;
  const media = content?.["application/json"] as Json | undefined;
  return media ? resolveSchema(doc, media.schema) : undefined;
}

// ── The generator ───────────────────────────────────────────────────────────

export interface ProbeArgs {
  readonly sys: SystemIR;
  readonly deployable: DeployableIR;
  /** The contexts the deployable hosts. */
  readonly contexts: readonly BoundedContextIR[];
  /** The deployable's reference OpenAPI document. */
  readonly openapi: OpenApiDoc;
}

/** Not derivable: the reason, carried to `notProbed`. */
class NotDerivable extends Error {}

const ABSENT = "{{absent}}";
const APP_JSON = { "content-type": "application/json" };

/** The probes for one deployable. */
export function generateProbes(args: ProbeArgs): ProbeSet {
  const g = new Generator(args);
  g.run();
  return {
    deployable: args.deployable.name,
    claimPaths: g.claimPaths,
    tenantFormat: g.tenantFormat,
    signIn: g.signIn,
    probes: g.probes,
    notProbed: g.notProbed,
    unprobed: g.unprobed(),
  };
}

interface Seed {
  readonly steps: ProbeStep[];
  /** The variable holding the seeded row's id. */
  readonly idVar: string;
  /** Distinctive string values written into the row (marker templates). */
  readonly markers: string[];
  /** The body the row was created with. */
  readonly body: Json;
}

class Generator {
  readonly probes: Probe[] = [];
  readonly notProbed: NotProbed[] = [];
  readonly claimPaths: Record<string, string> = {};
  readonly tenantFormat: "uuid" | "string";
  readonly signIn: boolean;
  private readonly entries: Entry[];
  private readonly rules = new Map<Entry, EntryRules>();
  private readonly tenantField: string | undefined;
  private readonly orgNamedByRequest: boolean;
  private readonly sourceKind: string;
  private readonly tellingNumbers = new Map<string, number>();
  private readonly userFields: { name: string; type: TypeIR; optional: boolean }[];
  /** Set where `currentUser.role` is the caller's membership row: a principal
   *  of a tenant is then a member of it, not a set of claims. */
  private readonly membership: MembershipRolePlan | undefined;
  private readonly exemptRoutes: readonly RegExp[];
  /** What each principal was chosen to pass, to choose another like it. */
  private readonly chosenFor = new WeakMap<
    PrincipalSpec,
    { readonly wants: readonly Want[]; readonly tenant: "A" | "B" | null }
  >();
  /** Refusals that come before the row is loaded, so they need no row. */
  private readonly beforeLoad = new WeakSet<ProbeStep>();

  constructor(private readonly a: ProbeArgs) {
    const surface = entrySurface({
      deployable: a.deployable,
      contexts: a.contexts,
      sys: a.sys,
    });
    this.entries = httpEntries(surface).filter((e) => e.role === "api" || e.kind === "authMe");
    for (const e of this.entries) this.rules.set(e, entryRules(e, a));
    this.userFields = (a.sys.user?.fields ?? []).map((f) => ({
      name: f.name,
      type: f.type,
      optional: f.optional,
    }));
    const auth = { claims: a.sys.auth?.claims ?? [] };
    for (const f of this.userFields) this.claimPaths[f.name] = claimPathFor(f.name, auth);
    this.tenantField = a.sys.tenancy?.claimField;
    const source = tenantSourceOf(a.sys, a.deployable);
    this.sourceKind = source?.kind ?? "claim";
    this.orgNamedByRequest = source !== undefined && source.kind !== "claim";
    const tf = this.userFields.find((f) => f.name === this.tenantField);
    const claim = tf && bare(tf.type);
    this.tenantFormat =
      claim && (claim.kind === "id" || (claim.kind === "primitive" && claim.name === "guid"))
        ? "uuid"
        : "string";
    this.signIn = surface.entries.some((e) => e.principal === "caller");
    const plan = membershipRole(a.sys);
    this.membership =
      plan && !this.orgNamedByRequest && a.contexts.some((c) => c.name === plan.context.name)
        ? plan
        : undefined;
    this.exemptRoutes = (this.membership ? membershipRoleExemptRoutes(surface, a.sys) : []).map(
      routePattern,
    );
  }

  run(): void {
    for (const entry of this.entries) {
      // An entry refusing every caller (a deny-by-default gate) has no granted
      // path to observe: its deny probe and authn are all it can be probed for.
      const denied = this.refusingGates(entry).some((g) => isLiteralFalse(g.expr));
      for (const family of familiesOf(entry.kind)) {
        if (denied && family !== "authn" && family !== "requires") continue;
        // A header or path source names the tenant per request and the caller has
        // no home tenant: a probe would have to enter a tenant by membership, which
        // the planner cannot yet set up.  Only the sign-in probe needs no tenant.
        if (this.orgNamedByRequest && family !== "authn") {
          this.notProbed.push({
            entry: entryLabel(entry),
            rule: { kind: "entry", statement: `${family} on ${entryLabel(entry)}` },
            reason: `the deployable names its tenant by ${this.sourceKind} and the caller has no home tenant: a probe needs a tenant it is a member of, which the gate cannot set up yet`,
          });
          continue;
        }
        try {
          this.family(entry, family);
        } catch (err) {
          if (!(err instanceof NotDerivable)) throw err;
          this.notProbed.push({
            entry: entryLabel(entry),
            rule: { kind: "entry", statement: `${family} on ${entryLabel(entry)}` },
            reason: err.message,
          });
        }
      }
    }
  }

  /** The aggregates no probe says anything about, though their routes carry
   *  rules to probe. */
  unprobed(): Unprobed[] {
    const about = (e: Entry) => e.owner.aggregate;
    const names = [...new Set(this.entries.flatMap((e) => about(e) ?? []))];
    return names.flatMap((aggregate): Unprobed[] => {
      const own = this.entries.filter((e) => about(e) === aggregate);
      const probes = this.probes.filter((p) => p.subject.aggregate === aggregate);
      const labels = new Set(own.map(entryLabel));
      const missed = this.notProbed.filter((n) => labels.has(n.entry));
      const reasons = (of: readonly NotProbed[]) => [...new Set(of.map((n) => n.reason))];
      if (missed.length > 0 && probes.every((p) => p.rule.kind === "authn")) {
        return [{ aggregate, what: "rules", reasons: reasons(missed) }];
      }
      const isolated = own.some((e) => this.rulesOf(e).floor?.stance === "tenantOwned");
      if (!isolated || probes.some((p) => p.rule.kind === "tenancy")) return [];
      const tenancy = missed.filter((n) => n.rule.statement.startsWith("tenancy-floor "));
      const why = tenancy.length > 0 ? reasons(tenancy) : ["none of its routes names one row"];
      return [{ aggregate, what: "isolation", reasons: why }];
    });
  }

  private family(entry: Entry, family: ProbeFamily): void {
    switch (family) {
      case "authn":
        this.authn(entry);
        return;
      case "tenancy-floor":
        this.tenancyFloor(entry);
        return;
      case "leak-scan":
        this.leakScan(entry);
        return;
      case "reference":
        this.references(entry);
        return;
      case "requires":
        this.requires(entry);
        return;
      case "invariant":
        this.invariants(entry);
        return;
      case "mask":
        this.masks(entry);
        return;
      case "concurrency":
        this.concurrency(entry);
        return;
      case "merge-patch":
        this.mergePatch(entry);
        return;
    }
  }

  // ── facts ──

  private rulesOf(entry: Entry): EntryRules {
    const r = this.rules.get(entry);
    if (!r) throw new Error(`no rules for ${entryLabel(entry)}`);
    return r;
  }

  private aggregateOf(entry: Entry): { ctx: BoundedContextIR; agg: AggregateIR } | undefined {
    const ctx = this.a.contexts.find((c) => c.name === entry.owner.context);
    const agg = ctx?.aggregates.find((x) => x.name === entry.owner.aggregate);
    return ctx && agg ? { ctx, agg } : undefined;
  }

  private findAggregate(name: string): { ctx: BoundedContextIR; agg: AggregateIR } | undefined {
    for (const ctx of this.a.contexts) {
      const agg = ctx.aggregates.find((x) => x.name === name);
      if (agg) return { ctx, agg };
    }
    return undefined;
  }

  private createEntry(aggregate: string): Entry | undefined {
    return this.entries.find((e) => e.kind === "create" && e.owner.aggregate === aggregate);
  }

  private entryOf(kind: EntryKind, aggregate: string): Entry | undefined {
    return this.entries.find((e) => e.kind === kind && e.owner.aggregate === aggregate);
  }

  /** Where the by-id answer holds `field`: a provenanced one is answered as
   *  `{ value, lineage }`.  `undefined` where the answer does not hold it: a
   *  `secret` or `internal` field, or one the response record leaves out. */
  private answerPointer(read: Entry, field: string): string | undefined {
    const responses = this.op(read)?.responses as Record<string, Json> | undefined;
    const content = responses?.["200"]?.content as Record<string, Json> | undefined;
    const schema = resolveSchema(this.a.openapi, content?.["application/json"]?.schema);
    const held = schema?.properties as Json | undefined;
    if (held && !(field in held)) return undefined;
    const at = nonNull(this.a.openapi, held?.[field]);
    const props = (at?.properties ?? {}) as Json;
    return "value" in props && "lineage" in props ? `/${field}/value` : `/${field}`;
  }

  /** The checks that the by-id answer holds `body`'s value of each of
   *  `fields` it answers its reader. */
  private readsBack(
    read: Entry,
    aggregate: string,
    fields: readonly string[],
    body: Json,
  ): Check[] {
    const { blind } = this.sight(aggregate);
    const types = this.fieldTypes(this.createEntry(aggregate));
    return fields.flatMap((f): Check[] => {
      const pointer = blind.has(f) ? undefined : this.answerPointer(read, f);
      if (pointer === undefined) return [];
      return [{ kind: "json", pointer, value: this.answered(types.get(f), body[f]) }];
    });
  }

  private valueObject(type: TypeIR | undefined): ValueObjectIR | undefined {
    const t = type && bare(type);
    if (t?.kind !== "valueobject") return undefined;
    return this.a.contexts.flatMap((c) => valueObjectPool(c)).find((v) => v.name === t.name);
  }

  /** What an answer holds of `value`, sent for a field of type `type`: a value
   *  object is answered without its `secret` members. */
  private answered(type: TypeIR | undefined, value: unknown): unknown {
    const vo = this.valueObject(type);
    if (!vo || value === null || typeof value !== "object") return value;
    const sent = value as Json;
    return Object.fromEntries(
      valueObjectWire(vo)
        .filter((m) => m.name in sent)
        .map((m) => [m.name, this.answered(m.type, sent[m.name])]),
    );
  }

  /** The list answers a page with its `total`, not a bare array. */
  private isPaged(entry: Entry): boolean {
    const responses = this.op(entry)?.responses as Record<string, Json> | undefined;
    const content = responses?.["200"]?.content as Record<string, Json> | undefined;
    const schema = resolveSchema(this.a.openapi, content?.["application/json"]?.schema);
    return "total" in ((schema?.properties ?? {}) as Json);
  }

  private op(entry: Entry): Json | undefined {
    const t = entry.trigger;
    return t.via === "http" ? operationOf(this.a.openapi, t.method, t.path) : undefined;
  }

  /** The gates that can refuse a caller.  A `requires true` refuses none: it
   *  opens its route to every caller, the anonymous one included. */
  private refusingGates(entry: Entry): RuleGate[] {
    return this.rulesOf(entry).gates.filter((g) => !g.folds && !isLiteralTrue(g.expr));
  }

  // ── principals ──

  /** Candidate values for a `user` field, from the predicates that read it. */
  private candidates(field: string, exprs: readonly ExprIR[]): unknown[] {
    const f = this.userFields.find((x) => x.name === field);
    const lits = exprs.flatMap((e) => mentionedLiterals(e).byField.get(field) ?? []);
    const t = f ? bare(f.type) : undefined;
    const out: unknown[] = [];
    if (t?.kind === "array") {
      out.push(lits, []);
      for (const l of lits) out.push([l]);
    } else {
      out.push(...lits);
      if (t?.kind === "primitive" && t.name === "bool") out.push(true, false);
      else if (t?.kind === "primitive" && (t.name === "int" || t.name === "long")) {
        out.push(...lits.flatMap((l) => (typeof l === "number" ? [l + 1, l - 1] : [])), 0, 1);
      } else if (t?.kind === "id" || (t?.kind === "primitive" && t.name === "guid")) {
        out.push("{{uuid}}");
      } else out.push("probe-other");
      if (f?.optional) out.push(null);
    }
    return dedupe(out);
  }

  /** Claims making every `wants` predicate come out as wanted, or the reason
   *  there are none. */
  private principal(
    wants: readonly Want[],
    tenant: "A" | "B" | null,
    opts: { freeTenant?: boolean } = {},
  ): PrincipalSpec {
    const spec = this.solvePrincipal(wants, tenant, opts);
    this.chosenFor.set(spec, { wants, tenant });
    return spec;
  }

  private solvePrincipal(
    wants: readonly Want[],
    tenant: "A" | "B" | null,
    opts: { freeTenant?: boolean },
  ): PrincipalSpec {
    // A caller of tenant-less routes alone is its token, not a member.
    const onTokenOnly = wants.length > 0 && wants.every((w) => w.frame === "token");
    if (this.membership && tenant) {
      if (!onTokenOnly) return this.member(wants, tenant);
      opts = { freeTenant: true };
    }
    const exprs = wants.map((w) => w.expr);
    const read = new Set<string>();
    for (const e of exprs) for (const f of userFieldsRead(e)) read.add(f);
    const vary = new Map<string, unknown[]>();
    const base: Record<string, unknown> = {};
    for (const f of this.userFields) {
      if (f.name === this.tenantField && !(opts.freeTenant && read.has(f.name))) {
        base[f.name] = tenant ? `{{tenant:${tenant}}}` : opts.freeTenant ? "{{uuid}}" : null;
      } else if (f.name === "id") base[f.name] = "{{sub}}";
      else if (read.has(f.name)) vary.set(f.name, this.candidates(f.name, exprs));
      else base[f.name] = defaultClaim(f);
    }
    // The tenant claim or the id read by a gate is fixed by the probe, so
    // evaluate with stand-ins the gate cannot match by accident.
    const evalBase: Json = { ...base, isSystem: false };
    if (this.tenantField && !vary.has(this.tenantField)) {
      evalBase[this.tenantField] = tenant ? `tenant-${tenant}` : null;
    }
    if ("id" in evalBase) evalBase.id = "00000000-0000-4000-8000-0000000000ff";
    const found = solve(wants, vary, evalBase, "user");
    if (found === "undecidable") {
      throw new NotDerivable(
        `a gate is outside what the generator evaluates: ${exprs.map(printGateExpr).join(" ; ")}`,
      );
    }
    if (!found) {
      throw new NotDerivable(
        `no claim values satisfy ${wants.map((w) => printWant(w)).join(" and ")}`,
      );
    }
    const claims: Record<string, unknown> = { ...base };
    for (const k of vary.keys()) claims[k] = found[k];
    return { claims };
  }

  /** A member of tenant `tenant` passing `wants`: the role of its membership row
   *  is chosen among the catalogue's (the founder's first), and its
   *  permissions are that role's grants.  A gate on a tenant-less route reads
   *  the token's claims instead, which are solved on their own. */
  private member(wants: readonly Want[], tenant: "A" | "B"): PrincipalSpec {
    const inOrg = wants.filter((w) => w.frame !== "token");
    const onToken = wants.filter((w) => w.frame === "token");
    const read = new Set<string>();
    for (const w of wants) for (const f of userFieldsRead(w.expr)) read.add(f);
    const email = "member-{{sub}}@probe.example";
    const base: Json = {};
    const vary = new Map<string, unknown[]>();
    for (const f of this.userFields) {
      if (f.name === this.tenantField) base[f.name] = `{{org:${tenant}}}`;
      else if (f.name === "id") base[f.name] = "{{sub}}";
      else if (read.has(f.name)) {
        vary.set(
          f.name,
          this.candidates(
            f.name,
            wants.map((w) => w.expr),
          ),
        );
      } else if (f.name === INVITE_EMAIL_CLAIM) base[f.name] = email;
      else base[f.name] = defaultClaim(f);
    }
    const evalBase: Json = {
      ...base,
      isSystem: false,
      id: "00000000-0000-4000-8000-0000000000ff",
      ...(this.tenantField ? { [this.tenantField]: `tenant-${tenant}` } : {}),
    };
    const solveFor = (ws: readonly Want[], fixed: Json): Record<string, unknown> | undefined => {
      const open = new Map([...vary].filter(([k]) => !(k in fixed)));
      const found = solve(ws, open, { ...evalBase, ...fixed }, "user");
      if (found === "undecidable") {
        throw new NotDerivable(
          `a gate is outside what the generator evaluates: ${ws.map((w) => printGateExpr(w.expr)).join(" ; ")}`,
        );
      }
      return found ? Object.fromEntries([...open.keys()].map((k) => [k, found[k]])) : undefined;
    };
    const unsatisfied = () =>
      new NotDerivable(
        `no member of any role satisfies ${wants.map((w) => printWant(w)).join(" and ")}`,
      );
    const token = onToken.length > 0 ? solveFor(onToken, { [PRINCIPAL_ROLE]: null }) : {};
    if (!token) throw unsatisfied();
    const sys = this.a.sys;
    const plan = effectivePermissions(sys);
    const grants = plan ? roleGrantsTable(plan) : {};
    const founder = sys.tenancy?.founderRole;
    const roles = dedupe([...(founder ? [founder] : []), ...catalogueRoleNames(sys)]) as string[];
    for (const role of roles.filter((r) => r === founder || this.founderInvites(r))) {
      const found = solveFor(inOrg, {
        [PRINCIPAL_ROLE]: role,
        ...(plan ? { [plan.field]: grants[role] ?? [] } : {}),
      });
      if (!found) continue;
      const claims = { ...base, ...found, ...token };
      return { claims, member: { org: tenant, role, email } };
    }
    throw unsatisfied();
  }

  /** Whether the invite's own preconditions let the founder seat a member in
   *  `role`: a model may keep a role for its holders to give. */
  private founderInvites(role: string): boolean {
    const founder = this.a.sys.tenancy?.founderRole ?? null;
    const invite = this.createEntry(this.membership!.aggregate.name);
    const user = { isSystem: false, [PRINCIPAL_ROLE]: founder };
    const body = { [this.membership!.bind.emailField]: "member@probe.example" };
    return invite === undefined || this.roleRules(invite, user, body, role) !== false;
  }

  /** Whether `entry`'s own preconditions admit `user` writing a membership row
   *  with `body` in `role`; `undefined` where one cannot be decided. */
  private roleRules(entry: Entry, user: Json, body: Json, role: string): boolean | undefined {
    const params = { ...body, [this.membership!.roleField]: role };
    const verdicts = this.rulesOf(entry)
      .saves.filter((s) => s.aggregate === entry.owner.aggregate)
      .flatMap((s) => s.preconditions.map((p) => holds(p.expr, { user, params })));
    if (verdicts.includes(false)) return false;
    return verdicts.includes("undecidable") ? undefined : true;
  }

  /** The principal that passes `wants`; on a ladder that opens with the row's
   *  read gate, none when no caller passes them all. */
  private grantedPrincipal(wants: readonly Want[], optional: boolean): PrincipalSpec | undefined {
    try {
      return this.principal(wants, "A");
    } catch (err) {
      if (optional && err instanceof NotDerivable) return undefined;
      throw err;
    }
  }

  /** The gates a principal passes to set up and drive `entries`.  A create needs
   *  the rows it refers to: its caller creates each one, and passes the read
   *  gate the save asks of a row in another context. */
  private grantAll(...entries: (Entry | undefined)[]): Want[] {
    const out: Want[] = [];
    const queue = [...entries];
    const seen = new Set<Entry>();
    for (let e = queue.shift(); e || queue.length > 0; e = queue.shift()) {
      if (!e || seen.has(e)) continue;
      seen.add(e);
      const refs = this.requiredReferences(e);
      queue.push(...refs.map((r) => this.createEntry(r.target)));
      for (const expr of this.readGatesOf(e, refs)) {
        out.push({ expr, want: true, ...this.frameOf(e) });
      }
      for (const g of this.refusingGates(e)) {
        if (userFieldsRead(g.expr).size > 0 || isLiteralFalse(g.expr)) {
          out.push({ expr: g.expr, want: true, ...this.frameOf(e) });
        }
      }
    }
    return out;
  }

  /** The rows a create's request must name.  Under membership the registry row
   *  is the caller's own tenant, which nobody creates for the probe. */
  private requiredReferences(create: Entry): ScopedReference[] {
    const aggregate = create.owner.aggregate;
    if (create.kind !== "create") return [];
    const schema = requestSchemaOf(this.a.openapi, this.op(create));
    const required = new Set((schema?.required ?? []) as string[]);
    const save = this.rulesOf(create).saves.find((s) => s.aggregate === aggregate);
    return (save?.references ?? []).filter(
      (r) =>
        !r.part &&
        required.has(rowFieldOf(r)) &&
        !(inValueObject(r) && (r.collection || r.optional)) &&
        !(
          this.membership &&
          isRegistry(this.a.sys.tenancy, r.targetContext ?? create.owner.context, r.target)
        ),
    );
  }

  /** The read gates the save of `create` asks its caller to pass on the rows
   *  `refs` name in other contexts. */
  private readGatesOf(create: Entry, refs: readonly ScopedReference[]): ExprIR[] {
    const owner = refs.length > 0 ? this.aggregateOf(create) : undefined;
    if (!owner) return [];
    const fields = new Set(refs.map(referencePath));
    return foreignReferences(owner.agg, owner.ctx, this.a.contexts, {
      sys: this.a.sys,
      dep: this.a.deployable,
    }).flatMap((r) =>
      !r.part && fields.has(referencePath(r)) && r.gate && r.reach !== "unchecked" ? [r.gate] : [],
    );
  }

  private frameOf(e: Entry): { frame?: "token" } {
    const t = e.trigger;
    if (t.via !== "http") return {};
    return this.isExempt(t.method, t.path) ? { frame: "token" } : {};
  }

  private isExempt(method: string, path: string): boolean {
    const at = `${up(method)} ${path}`;
    return this.exemptRoutes.some((r) => r.test(at));
  }

  /** A principal of tenant A that passes the aggregate's read gates, and
   *  sees its masked fields where a claim value can.  On the tenant registry
   *  the reader's tenant claim is the seeded row's own id (`idVar`): a
   *  registry row is visible only to the tenant it is. */
  private reader(aggregate: string, idVar = "row_id"): PrincipalSpec {
    return this.asRegistryRow(this.sight(aggregate).spec, aggregate, idVar);
  }

  /** The reader, and the masked fields it is not sure to see: a predicate no
   *  claim value satisfies (with the gates, and with the masks granted before
   *  it) answers the field as null, so no read-back may expect a value there. */
  private sight(aggregate: string): { spec: PrincipalSpec; blind: ReadonlySet<string> } {
    const wants = this.grantAll(
      this.entryOf("getById", aggregate),
      this.entryOf("find", aggregate),
    );
    let spec = this.principal(wants, "A");
    const blind = new Set<string>();
    for (const f of this.maskedFields(aggregate)) {
      if (!f.pred) continue;
      const more = [...wants, { expr: f.pred, want: true }];
      try {
        spec = this.principal(more, "A");
        wants.push({ expr: f.pred, want: true });
      } catch (err) {
        if (!(err instanceof NotDerivable)) throw err;
        blind.add(f.name);
      }
    }
    return { spec, blind };
  }

  /** On the tenant registry a caller is the row it reads: its tenant claim is
   *  the row's id.  A member's row is its tenant, so its claim already is. */
  private asRegistryRow(spec: PrincipalSpec, aggregate: string, idVar: string): PrincipalSpec {
    const create = this.createEntry(aggregate);
    if (spec.member || !this.tenantField || !create) return spec;
    if (this.rulesOf(create).floor?.stance !== "registry") return spec;
    const row = { claims: { ...spec.claims, [this.tenantField]: `{{${idVar}}}` } };
    const chosen = this.chosenFor.get(spec);
    if (chosen) this.chosenFor.set(row, chosen);
    return row;
  }

  /** A principal of tenant A passing `wants`; on the tenant registry its
   *  tenant claim is the seeded row's id, so it can reach the row. */
  private owner(aggregate: string, wants: readonly Want[], idVar = "row_id"): PrincipalSpec {
    return this.asRegistryRow(this.principal(wants, "A"), aggregate, idVar);
  }

  /** The caller that seeds the row `A` acts on.  It is `A`, except on the tenant
   *  registry: there `A`'s tenant claim is the seeded row's id, which exists only
   *  after the create, so an ordinary caller `S` seeds it. */
  private seeder(aggregate: string): "A" | "S" {
    const create = this.createEntry(aggregate);
    if (this.membership || !this.tenantField || !create) return "A";
    return this.rulesOf(create).floor?.stance === "registry" ? "S" : "A";
  }

  /** `A`, who acts on the row, and the `seeder` when it is another caller. */
  private acting(aggregate: string, wants: readonly Want[]): Record<string, PrincipalSpec> {
    const base = this.principal(wants, "A");
    const A = this.asRegistryRow(base, aggregate, "row_id");
    return this.seeder(aggregate) === "A" ? { A } : { S: base, A };
  }

  private maskedFields(aggregate: string): { name: string; pred?: ExprIR }[] {
    const found = this.findAggregate(aggregate);
    if (!found) return [];
    return responseMaskedFields(found.agg, found.ctx.payloads ?? []).map((f) => ({
      name: f.name,
      pred: f.seenWhen,
    }));
  }

  // ── sample values ──

  /** The declared type of each request field of `entry`: its operation's,
   *  handler's or workflow's parameters, the fields of a record parameter, and
   *  the aggregate's own fields.  The contract spells money and a guid as a
   *  plain string, which says nothing about the values it takes. */
  private fieldTypes(entry: Entry | undefined): ReadonlyMap<string, TypeIR> {
    const ctx = this.a.contexts.find((c) => c.name === entry?.owner.context);
    const agg = ctx?.aggregates.find((a) => a.name === entry?.owner.aggregate);
    const out = new Map<string, TypeIR>();
    for (const f of agg?.fields ?? []) out.set(f.name, f.type);
    const { operation, handler, workflow } = entry?.owner ?? {};
    const params = [
      ...[...(agg?.operations ?? []), ...(agg?.creates ?? [])]
        .filter((o) => o.name === operation)
        .flatMap((o) => o.params),
      ...(ctx?.workflows.find((w) => w.name === workflow)?.creates ?? [])
        .filter((c) => c.triggerKind === "command")
        .flatMap((c) => c.params),
      ...[...(ctx?.commandHandlers ?? []), ...(ctx?.queryHandlers ?? [])]
        .filter((h) => h.name === handler)
        .flatMap((h) => h.params),
    ];
    for (const p of params) {
      const t = bare(p.type);
      const record = t.kind === "entity" && ctx?.payloads.find((x) => x.name === t.name);
      if (record) for (const f of record.fields) out.set(f.name, f.type);
      else out.set(p.name, p.type);
    }
    return out;
  }

  /** A value of the declared type where the schema alone does not say what is
   *  accepted, else one of the schema's. */
  private sample(
    type: TypeIR | undefined,
    raw: Json,
    marker: string,
    /** The id to send at a path below the field (`terms.party`). */
    idAt: (at: string) => string | undefined = () => undefined,
    at = "",
  ): unknown {
    const t = type && bare(type);
    if (t?.kind === "primitive" && t.name === "money") return isNumberSized(sizeOf(t)) ? 1 : "1.00";
    if (t?.kind === "primitive" && t.name === "guid") return SAMPLE_GUID;
    if (t?.kind === "primitive" && t.name === "File") {
      throw new NotDerivable(
        "a request names an uploaded file, and a probe uploads none (the attack sweep does)",
      );
    }
    const vo = this.valueObject(type);
    if (!vo)
      return (t?.kind === "id" ? idAt(at) : undefined) ?? sampleValue(this.a.openapi, raw, marker);
    const schema = nonNull(this.a.openapi, raw);
    const props = (schema?.properties ?? {}) as Record<string, Json>;
    const out: Json = {};
    for (const k of (schema?.required ?? []) as string[]) {
      const v = this.sample(
        vo.fields.find((f) => f.name === k)?.type,
        props[k] ?? {},
        `${marker}-${k}`,
        idAt,
        `${at}.${k}`,
      );
      if (v === undefined) return undefined;
      out[k] = v;
    }
    const types = new Map(vo.fields.map((f) => [f.name, f.type]));
    const rules = vo.invariants.map((i) => i.expr);
    return { ...out, ...this.keepInvariants(vo.name, rules, out, props, types) };
  }

  /** The `filter`s the aggregate itself declares; the tenant floor and the
   *  prelude's own (`softDeletable`) admit a fresh row.  A `deny` is stored as
   *  a filter that asks nothing, and is `levels`' to answer, as is the reach of
   *  an aggregate with no tenant (`reachSlot`). */
  private ownFilters(aggregate: string): ExprIR[] {
    const agg = this.findAggregate(aggregate)?.agg;
    return (agg ? handWrittenRowFilters(agg) : []).filter(
      (f) => rowFieldsRead(f).size + userFieldsRead(f).size > 0,
    );
  }

  private isMembership(context: string | undefined, aggregate: string | undefined): boolean {
    if (context === undefined || aggregate === undefined) return false;
    return isBoundAggregate(this.membership, { name: context }, { name: aggregate });
  }

  // ── seeding ──

  /** The steps creating a row of `aggregate` as `principal`, with its
   *  references seeded first; `name` prefixes the variables. */
  private seed(aggregate: string, principal: string, name: string, depth = 0): Seed {
    // Under membership a registry row a member can reach is its own tenant, which
    // the setup steps found.
    const home = this.entries.find((e) => e.owner.aggregate === aggregate)?.owner.context;
    if (this.membership && isRegistry(this.a.sys.tenancy, home, aggregate)) {
      const { body, markers } = this.founding("A");
      return { steps: [], idVar: "org:A", markers, body };
    }
    if (depth > 4) throw new NotDerivable(`references nest deeper than 4 seeding ${aggregate}`);
    const create = this.createEntry(aggregate);
    if (create?.trigger.via !== "http") {
      throw new NotDerivable(`no create operation for ${aggregate}, so the gate cannot seed one`);
    }
    const schema = requestSchemaOf(this.a.openapi, this.op(create));
    const rules = this.rulesOf(create);
    const save = rules.saves.find((s) => s.aggregate === aggregate);
    const steps: ProbeStep[] = [];
    const markers: string[] = [];
    const body: Json = {};
    const types = this.fieldTypes(create);
    const props = (schema?.properties ?? {}) as Record<string, Json>;
    const required = new Set((schema?.required ?? []) as string[]);
    for (const [field, raw] of Object.entries(props)) {
      const ref = save?.references.find((r) => referencePath(r) === field && !r.part);
      if (ref) {
        if (!required.has(field)) continue;
        const sub = this.seed(ref.target, principal, `${name}_${field}`, depth + 1);
        steps.push(...sub.steps);
        body[field] = `{{${sub.idVar}}}`;
        continue;
      }
      if (!required.has(field)) continue;
      const ids = new Map<string, string>();
      for (const r of nestedIn(save?.references ?? [], field)) {
        const at = referencePath(r);
        const sub = this.seed(r.target, principal, `${name}_${at.replace(/\./g, "_")}`, depth + 1);
        steps.push(...sub.steps);
        ids.set(at, `{{${sub.idVar}}}`);
      }
      const value = this.sample(
        types.get(field),
        raw,
        `${name}-${field}`,
        (at) => ids.get(at),
        field,
      );
      if (value === undefined) {
        throw new NotDerivable(`no sample value for ${aggregate}.${field}`);
      }
      body[field] = value;
    }
    // Keep every invariant the row is checked against, and every filter on
    // what the body sets: a row its own aggregate hides can be read by nobody.
    const invariants = (save?.invariants ?? []).map((i) => i.expr);
    const filters = this.ownFilters(aggregate).filter(
      (f) => userFieldsRead(f).size === 0 && [...rowFieldsRead(f)].every((x) => x in body),
    );
    Object.assign(
      body,
      this.keepInvariants(aggregate, [...invariants, ...filters], body, props, types),
    );
    // The values as sent: a rule may have asked for another one than the sample.
    // A reference is no marker of the row that holds it.
    for (const value of Object.values(body)) {
      if (typeof value === "string" && isMarker(value)) markers.push(value);
    }
    if (this.membership && this.isMembership(home, aggregate)) {
      // An invite: the e-mail is optional on the wire and required by the rule.
      const address = `invite-${name}-{{run}}@probe.example`;
      body[this.membership.bind.emailField] = address;
      body[this.membership.roleField] = this.memberRole(create, body);
      markers.push(address);
    }
    const idVar = `${name}_id`;
    steps.push({
      role: "setup",
      as: { principal },
      method: "POST",
      path: create.trigger.via === "http" ? create.trigger.path : "",
      body,
      headers: APP_JSON,
      save: { [idVar]: "/id" },
      expect: [{ kind: "status", in: [200, 201] }],
    });
    return { steps, idVar, markers, body };
  }

  /** Values for the fields the invariants read that keep every invariant. */
  private keepInvariants(
    aggregate: string,
    exprs: readonly ExprIR[],
    body: Json,
    props: Record<string, Json>,
    types: ReadonlyMap<string, TypeIR>,
  ): Json {
    if (exprs.length === 0) return {};
    const row = amounts(body, types);
    const vary = new Map<string, unknown[]>();
    for (const e of exprs) {
      for (const f of rowFieldsRead(e)) {
        if (props[f]) vary.set(f, this.candidatesFor(f, props, types, exprs, row));
      }
    }
    const found = solve(
      exprs.map((expr) => ({ expr, want: true })),
      vary,
      row,
      "row",
    );
    if (found === "undecidable" || !found) {
      throw new NotDerivable(`no values found that keep ${aggregate}'s invariants`);
    }
    const out: Json = {};
    for (const k of vary.keys()) out[k] = onWire(found[k], types.get(k));
    return out;
  }

  private candidatesFor(
    field: string,
    props: Record<string, Json>,
    types: ReadonlyMap<string, TypeIR>,
    exprs: readonly ExprIR[],
    row: Json,
  ): unknown[] {
    const text = textNumber(types.get(field));
    const raw = text ? { type: text === "long" ? "integer" : "number" } : props[field]!;
    return fieldCandidates(this.a.openapi, raw, exprs, field, row[field]);
  }

  // ── families ──

  private authn(entry: Entry): void {
    if (entry.principal !== "caller" || entry.trigger.via !== "http") return;
    const { method, path } = entry.trigger;
    const rule: ProbeRule = {
      kind: "authn",
      statement: `authn: ${this.a.deployable.name} is \`auth: required\`; ${entryLabel(entry)} answers no caller without a valid token`,
    };
    const concrete = path.replace(/\{[^}]+\}/g, ABSENT);
    const steps: ProbeStep[] = [
      {
        role: "attack",
        as: { anonymous: true },
        method: up(method),
        path: concrete,
        expect: [{ kind: "status", in: [401] }],
      },
    ];
    // The token variants on one entry per deployable: the verifier is shared.
    if (!this.probes.some((p) => p.rule.kind === "authn" && p.steps.length > 1)) {
      for (const token of [
        "forged",
        "expired",
        "wrong-issuer",
        "wrong-audience",
        // Only a model whose provider sets `token_use` checks it.
        ...(this.a.sys.auth?.oidc.tokenUse ? (["wrong-use"] as const) : []),
        "malformed",
      ] as const) {
        steps.push({
          role: "attack",
          as: { principal: "p", token },
          method: up(method),
          path: concrete,
          expect: [{ kind: "status", in: [401] }],
        });
      }
    }
    this.push({
      rule,
      tier: "model",
      entry,
      title: `a request without a valid token is refused with 401`,
      principals: { p: this.principal([], "A") },
      steps,
    });
  }

  private tenancyFloor(entry: Entry): void {
    if (!this.a.sys.tenancy || entry.trigger.via !== "http") return;
    const owner = this.aggregateOf(entry);
    if (!owner) return;
    const stance = this.rulesOf(entry).floor?.stance;
    const { method } = entry.trigger;
    const path = rowPath(entry);
    const aggName = owner.agg.name;
    const rule: ProbeRule = {
      kind: "tenancy",
      statement: `tenancy: ${aggName} ${stance ?? entry.tenancy} under \`tenant: user.${this.tenantField}\``,
    };
    if (entry.kind === "create") {
      const field = tenantField(owner.agg)?.name;
      if (stance !== "tenantOwned" || !field) return;
      // The tenant column is stamped from the principal.  A server refuses a
      // body naming another tenant (RS-50), or ignores the field and writes the
      // caller's tenant, so the other tenant cannot read the row.  A refusal
      // counts only where the same body without the field is taken: one for
      // any other reason says nothing about the tenant.
      const read = this.entryOf("getById", aggName);
      if (read?.trigger.via !== "http") return;
      const s = this.seed(aggName, "A", "row");
      const last = s.steps[s.steps.length - 1]!;
      const smuggled: ProbeStep = {
        ...last,
        role: "attack",
        body: {
          ...(last.body as Json),
          [field]: this.membership ? "{{org:B}}" : "{{tenant:B}}",
        },
      };
      this.push({
        rule: {
          ...rule,
          statement: `${rule.statement}: the tenant is stamped from the principal, never the body`,
        },
        tier: "model",
        entry,
        title:
          "a create naming another tenant in its body is refused or writes the caller's tenant",
        principals: {
          A: this.principal(this.grantAll(entry), "A"),
          B: this.principal(this.grantAll(read), "B"),
        },
        steps: [
          ...s.steps.slice(0, -1),
          { ...smuggled, expect: [{ kind: "status", in: [200, 201, 400, 422] }] },
          { ...last, save: {}, after: "refused" },
          {
            role: "check",
            after: "accepted",
            as: { principal: "B" },
            method: "GET",
            path: rowPath(read).replace("{id}", `{{${s.idVar}}}`),
            expect: [{ kind: "status", in: [404] }],
          },
        ],
      });
      return;
    }
    const readBack = this.entryOf("getById", aggName);
    // A seeds the row, B (another tenant) attacks it, C (A's tenant) reads it
    // back: each passes the gates of what it does, so a refusal is the
    // tenancy floor's and nothing else's.
    const principals: Record<string, PrincipalSpec> = {
      A: this.principal(this.grantAll(this.createEntry(aggName)), "A"),
      B: this.principal(this.grantAll(entry), "B"),
    };
    if (readBack && entry.kind !== "getById" && entry.kind !== "find") {
      principals.C = this.reader(aggName);
    }
    const s = this.seed(aggName, "A", "row");
    const concrete = (id: string) => path.replace("{id}", id);
    const body = this.requestBody(entry, "attack");
    const req = (as: string, id: string, role: ProbeStep["role"], expect: Check[]): ProbeStep => ({
      role,
      as: { principal: as },
      method: up(method),
      path: concrete(id),
      ...(body !== undefined ? { body, headers: APP_JSON } : {}),
      expect,
    });
    if (entry.kind === "find") {
      if (stance === "crossTenant" || stance === undefined) return;
      this.push({
        rule,
        tier: "model",
        entry,
        title: "another tenant's list holds none of the rows, and its count is 0",
        principals,
        steps: [
          ...s.steps,
          {
            role: "attack",
            as: { principal: "B" },
            method: "GET",
            path,
            expect: [
              { kind: "status", in: [200] },
              { kind: "absent", values: [`{{${s.idVar}}}`, ...s.markers] },
              // Under membership B's own tenant has a row of the registry and of
              // the membership.
              ...(!this.isPaged(entry) ||
              (this.membership &&
                (stance === "registry" || this.isMembership(entry.owner.context, aggName)))
                ? []
                : [{ kind: "json", pointer: "/total", value: 0 } as const]),
            ],
          },
        ],
      });
      return;
    }
    if (!path.includes("{id}")) return;
    if (stance === "crossTenant") {
      if (entry.kind !== "getById") return;
      this.push({
        rule,
        tier: "model",
        entry,
        title: "another tenant reads a crossTenant row (control)",
        principals,
        steps: [...s.steps, req("B", `{{${s.idVar}}}`, "attack", [{ kind: "status", in: [200] }])],
      });
      return;
    }
    if (stance === "registry") {
      if (entry.kind !== "getById") return;
      // The registry row is visible only as the caller's own tenant row, and a
      // fresh tenant claim never names a row id.
      this.push({
        rule: {
          ...rule,
          statement: `${rule.statement}: a registry row is visible only to the tenant it is`,
        },
        tier: "model",
        entry,
        title: "a registry row answers 404 to another tenant and 200 to the tenant it is",
        principals: { ...principals, C: this.reader(aggName, s.idVar) },
        steps: [
          ...s.steps,
          req("B", `{{${s.idVar}}}`, "attack", [{ kind: "status", in: [404] }]),
          req("C", `{{${s.idVar}}}`, "check", [{ kind: "status", in: [200] }]),
        ],
      });
      return;
    }
    if (stance !== "tenantOwned") return;
    const steps: ProbeStep[] = [
      ...s.steps,
      req("B", `{{${s.idVar}}}`, "attack", [
        { kind: "status", in: [404] },
        { kind: "absent", values: s.markers },
      ]),
    ];
    if (readBack && readBack.trigger.via === "http" && entry.kind !== "getById") {
      steps.push({
        role: "check",
        as: { principal: "C" },
        method: "GET",
        path: rowPath(readBack).replace("{id}", `{{${s.idVar}}}`),
        expect: [
          { kind: "status", in: [200] },
          ...this.readsBack(
            readBack,
            aggName,
            Object.keys(s.body).filter((k) => typeof s.body[k] !== "object"),
            s.body,
          ),
        ],
      });
    }
    this.push({
      rule,
      tier: "model",
      entry,
      title: `another tenant's ${entry.kind} on the row answers 404 and changes nothing`,
      principals,
      steps,
    });
    if (entry.kind === "getById") {
      // P-9: a foreign row answers exactly like a missing one.
      this.push({
        rule: {
          ...rule,
          statement: `${rule.statement}: a foreign row answers like a missing one`,
          promise: "P-9",
        },
        tier: "model",
        entry,
        title: "another tenant's row and a missing row answer the same problem code",
        principals,
        steps: [
          ...s.steps,
          {
            ...req("B", `{{${s.idVar}}}`, "attack", [{ kind: "status", in: [404] }]),
            save: { foreign: "/code" },
          },
          req("B", ABSENT, "attack", [
            { kind: "status", in: [404] },
            { kind: "json", pointer: "/code", value: "{{foreign}}" },
          ]),
        ],
      });
    }
  }

  /** Another tenant calls a read and finds none of the rows a tenant wrote,
   *  through any path parameter a written value could fill. */
  private leakScan(entry: Entry): void {
    if (!this.a.sys.tenancy || entry.trigger.via !== "http" || entry.trigger.method !== "get") {
      return;
    }
    const aggs = [
      ...new Set(
        entry.maskPoints.flatMap((m) =>
          m.kind === "response" || m.kind === "projectionSource" || m.kind === "projectionJoin"
            ? [m.aggregate]
            : [],
        ),
      ),
    ].filter((name) => {
      const found = this.findAggregate(name);
      const create = this.createEntry(name);
      return found && create && this.rulesOf(create).floor?.stance === "tenantOwned";
    });
    if (aggs.length === 0) return;
    if (this.readsPastTenant(entry)) {
      throw new NotDerivable(
        "the body reads `ignoring` the tenant floor: whom it may answer is the body's own rule",
      );
    }
    const path = entry.trigger.path;
    const params = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
    const wants = this.grantAll(entry, ...aggs.map((x) => this.createEntry(x)));
    const steps: ProbeStep[] = [];
    const secrets: string[] = [];
    const fills: string[] = [];
    aggs.forEach((name, i) => {
      const s = this.seed(name, "A", `scan${i}`);
      steps.push(...s.steps);
      secrets.push(`{{${s.idVar}}}`, ...s.markers);
      fills.push(...s.markers);
    });
    // One attack per way of filling the path: each marker the tenant wrote.
    const attacks =
      params.length === 0
        ? [path]
        : fills.map((v) => params.reduce((p, n) => p.replace(`{${n}}`, v), path));
    // Without its required query a read answers 422, which leaks nothing and
    // proves nothing.
    for (const p of attacks.map((x) => this.withQuery(entry, x))) {
      steps.push({
        role: "attack",
        as: { principal: "B" },
        method: "GET",
        path: p,
        // A refusal may name the path it was asked for.
        expect: [{ kind: "absent", values: secrets.filter((v) => !p.includes(v)) }],
      });
    }
    this.push({
      rule: {
        kind: "tenancy",
        statement: `tenancy: ${aggs.join(", ")} tenantOwned — ${entryLabel(entry)} answers another tenant none of its rows`,
      },
      tier: "model",
      entry,
      title: "another tenant's read leaks none of the rows a tenant wrote",
      principals: { A: this.principal(wants, "A"), B: this.principal(wants, "B") },
      steps,
    });
  }

  private references(entry: Entry): void {
    if (entry.trigger.via !== "http") return;
    const rules = this.rulesOf(entry);
    const schema = requestSchemaOf(this.a.openapi, this.op(entry));
    const props = (schema?.properties ?? {}) as Record<string, Json>;
    const owner = this.aggregateOf(entry);
    const params = this.idParams(entry).filter((p) => !this.onlyTakesOut(entry, p.name));
    for (const save of rules.saves) {
      for (const ref of save.references) {
        if (ref.part || ref.scope !== "row-tenant" || !this.a.sys.tenancy) continue;
        // The request field that carries the reference: a body field of the
        // same name, else a parameter typed `<Target> id`.
        // One inside a value object is sent in the value object's own field.
        const nested = inValueObject(ref);
        if (nested && (ref.collection || ref.optional)) continue;
        const field = props[rowFieldOf(ref)]
          ? rowFieldOf(ref)
          : nested
            ? undefined
            : params.find((p) => p.target === ref.target)?.name;
        if (!field || !props[field]) continue;
        const rule: ProbeRule = {
          kind: "reference",
          statement: `reference: ${save.aggregate}.${referencePath(ref)} admits only the caller's ${ref.target} rows (tenantOwned)`,
        };
        const wants = this.grantAll(
          entry,
          this.createEntry(ref.target),
          owner && this.createEntry(owner.agg.name),
        );
        const foreign = this.seed(ref.target, "A", "foreign");
        const steps: ProbeStep[] = [...foreign.steps];
        let path = owner ? rowPath(entry) : entry.trigger.path;
        if (path.includes("{id}")) {
          if (!owner) continue;
          const mine = this.seed(owner.agg.name, "B", "mine");
          steps.push(...mine.steps);
          path = path.replace("{id}", `{{${mine.idVar}}}`);
        }
        const body: Json = { ...(this.requestBody(entry, "attack") as Json | undefined) };
        const send = (r: ScopedReference, id: string): void => {
          if (!inValueObject(r)) {
            body[r === ref ? field : rowFieldOf(r)] = id;
            return;
          }
          const holder = r.path
            .slice(0, -1)
            .reduce<Json | undefined>((o, s) => o?.[s.name] as Json | undefined, body);
          if (holder) holder[r.path.at(-1)!.name] = id;
        };
        send(ref, `{{${foreign.idVar}}}`);
        // The body's own other references must resolve for the caller.
        for (const other of save.references) {
          const at = rowFieldOf(other);
          if (other === ref || other.part || !props[at]) continue;
          if (at === field && !(nested && inValueObject(other))) continue;
          if (inValueObject(other) && (other.collection || other.optional)) continue;
          const req = ((schema?.required ?? []) as string[]).includes(at);
          if (!req && at !== field) delete body[at];
          else {
            const s = this.seed(
              other.target,
              "B",
              `own_${referencePath(other).replace(/\./g, "_")}`,
            );
            steps.push(...s.steps);
            send(other, `{{${s.idVar}}}`);
          }
        }
        steps.push({
          role: "attack",
          as: { principal: "B" },
          method: up(entry.trigger.method),
          path,
          body,
          headers: APP_JSON,
          expect: [{ kind: "status", in: [422] }],
        });
        this.push({
          rule,
          tier: "model",
          entry,
          title: `a ${ref.target} of another tenant is refused like a missing one`,
          principals: { A: this.principal(wants, "A"), B: this.principal(wants, "B") },
          steps,
        });
      }
    }
  }

  /** The entry's body reads another tenant's rows on purpose, as an
   *  `ignoring tenantOwned` or an `ignoring *`. */
  private readsPastTenant(entry: Entry): boolean {
    const ctx = this.a.contexts.find((c) => c.name === entry.owner.context);
    const bodies = [
      ...[...(ctx?.commandHandlers ?? []), ...(ctx?.queryHandlers ?? [])].filter(
        (h) => h.name === entry.owner.handler,
      ),
      ...(ctx?.workflows ?? []).filter((w) => w.name === entry.owner.workflow),
    ];
    return /"bypassAll":true|"bypassCaps":\[[^\]]*"tenantOwned"/.test(JSON.stringify(bodies));
  }

  /** The entry's operation uses `param` to take it out of a list (`trucks -= truck`)
   *  and for nothing it stores: a foreign id is then no reference, and the operation
   *  answers it as one that was not in the list. */
  private onlyTakesOut(entry: Entry, param: string): boolean {
    const op = this.operationOf(entry);
    if (!op) return false;
    let removed = 0;
    let used = 0;
    const count = (e: ExprIR): number => {
      let n = 0;
      walkExprDeep(e, (x) => {
        if (x.kind === "ref" && x.refKind === "param" && x.name === param) n++;
      });
      return n;
    };
    for (const top of op.statements) {
      walkStmtExprsDeep(top, (e) => {
        if (e.kind === "ref" && e.refKind === "param" && e.name === param) used++;
      });
      walkStmtsDeep(top, (s) => {
        if (s.kind === "remove" && s.collection) removed += count(s.value);
      });
    }
    return removed > 0 && removed === used;
  }

  private operationOf(entry: Entry) {
    const ctx = this.a.contexts.find((c) => c.name === entry.owner.context);
    const agg = ctx?.aggregates.find((a) => a.name === entry.owner.aggregate);
    return agg
      ? [...agg.operations, ...(agg.creates ?? [])].find((o) => o.name === entry.owner.operation)
      : undefined;
  }

  /** Parameters of the entry's operation or workflow typed `<X> id`. */
  private idParams(entry: Entry): { name: string; target: string }[] {
    const ctx = this.a.contexts.find((c) => c.name === entry.owner.context);
    const op = this.operationOf(entry);
    const wf = ctx?.workflows.find((w) => w.name === entry.owner.workflow);
    const params = [
      ...(op?.params ?? []),
      ...(wf?.creates ?? []).filter((c) => c.triggerKind === "command").flatMap((c) => c.params),
    ];
    return params.flatMap((p) => {
      const t = bare(p.type);
      return t.kind === "id" ? [{ name: p.name, target: t.targetName }] : [];
    });
  }

  private requires(entry: Entry): void {
    if (entry.trigger.via !== "http") return;
    // A deny gate refuses whatever the other gates decide, so it is the only
    // gate whose refusal can be observed.
    const all = this.refusingGates(entry);
    const denies = all.filter((g) => isLiteralFalse(g.expr));
    const gates = denies.length > 0 ? denies : all;
    if (gates.length === 0) return;
    const owner = this.aggregateOf(entry);
    const { method } = entry.trigger;
    const path = owner ? rowPath(entry) : entry.trigger.path;
    for (const gate of gates) {
      const deny = isLiteralFalse(gate.expr);
      const statement = deny
        ? `deny-by-default: ${owner?.agg.name ?? entryLabel(entry)} has no ${entry.kind === "destroy" ? "write" : "read"} gate under \`enforcement: denyByDefault\``
        : `requires: ${ownerLabel(entry)} requires ${gate.source ?? printGateExpr(gate.expr)}`;
      const rule: ProbeRule = { kind: deny ? "deny-by-default" : "requires", statement };
      // The refused principal passes every other gate on the way; a gate the
      // ladder repeats (a handler's own `requires` and the same one on the
      // operation it calls) is the same gate, so it is compared as written.
      const refusedAs = printGateExpr(gate.expr);
      const others = this.grantAll(entry).filter((w) => printGateExpr(w.expr) !== refusedAs);
      const setupGates = owner ? this.grantAll(this.createEntry(owner.agg.name)) : [];
      const frame = this.frameOf(entry);
      const refused = this.principal([...others, { expr: gate.expr, want: false, ...frame }], "A");
      const grantedWants: Want[] = [...others, { expr: gate.expr, want: true, ...frame }];
      // A write behind its row's read gate may have no caller that passes
      // both gates (two roles); its refusals are still probed, without the
      // granted control.
      const readFirst = entry.ladder.some((r) => r.step === "read");
      let granted = deny ? undefined : this.grantedPrincipal(grantedWants, readFirst);
      const seeder = this.principal(setupGates, "A");
      const steps: ProbeStep[] = [];
      let concrete = path;
      let readBack: ProbeStep | undefined;
      const needsRow = path.includes("{id}");
      if (needsRow && owner) {
        const s = this.seed(owner.agg.name, "S", "row");
        steps.push(...s.steps);
        concrete = path.replace("{id}", `{{${s.idVar}}}`);
        // On the tenant registry the granted caller must be the tenant the row is.
        if (granted) granted = this.owner(owner.agg.name, grantedWants, s.idVar);
        const read = this.entryOf("getById", owner.agg.name);
        if (read?.trigger.via === "http" && entry.kind !== "getById" && entry.kind !== "find") {
          readBack = {
            role: "check",
            as: { principal: "C" },
            method: "GET",
            path: rowPath(read).replace("{id}", `{{${s.idVar}}}`),
            expect: [{ kind: "status", in: [200] }],
          };
        }
      } else {
        concrete = this.fillParams(entry, path);
      }
      concrete = this.withQuery(entry, concrete);
      // A merge-patch update runs a gate only for the fields the body carries
      // (a mask's write gate), so the refused caller sends every field.
      const body = this.requestBody(entry, "attack", this.rulesOf(entry).update === "merge-patch");
      const call = (as: string, p: string, expect: Check[]): ProbeStep => ({
        role: "attack",
        as: { principal: as },
        method: up(method),
        path: p,
        ...(body !== undefined ? { body, headers: APP_JSON } : {}),
        expect,
      });
      const namesNoRow = `${concrete} ${JSON.stringify(body ?? {})}`.includes(ABSENT);
      if (gate.rung === "inBody" && namesNoRow && !this.opensWith(entry, gate.expr)) {
        throw new NotDerivable(
          `the gate runs once the body has found its row, and the probe does not know which rows ${entryLabel(entry)} looks for`,
        );
      }
      const unasked = gate.rung === "inBody" ? this.mayNotAsk(entry, gate.expr) : undefined;
      if (unasked) {
        throw new NotDerivable(`${entryLabel(entry)} runs the gate only ${unasked}`);
      }
      const refusal = call("R", concrete, [{ kind: "status", in: [403] }]);
      if (gate.rung === "beforeLoad") this.beforeLoad.add(refusal);
      steps.push(refusal);
      if (readBack) steps.push(readBack);
      if (gate.rung === "beforeLoad" && needsRow) {
        // Gate order: a gate that runs before the load (the row's read gate,
        // or a gate that reads no row on a write-before-read ladder) refuses
        // an absent id 403 too, never 404.
        const absent = this.withQuery(entry, path.replace(/\{[^}]+\}/g, ABSENT));
        steps.push(call("R", absent, [{ kind: "status", in: [403] }]));
      }
      // The granted control needs a request whose rows resolve; one naming a
      // row by parameter is left to the reference probes.
      if (granted && !`${concrete} ${JSON.stringify(body ?? {})}`.includes(ABSENT)) {
        // Past the gate, the operation's own `when` or precondition may refuse.
        // A read no row answers has passed it too.
        const past = [
          ...(this.hasPrecondition(entry) ? [409, 422] : []),
          ...(up(method) === "GET" && !needsRow ? [404] : []),
        ];
        steps.push(call("G", concrete, [{ kind: "status", in: [200, 201, 204, ...past] }]));
      }
      this.push({
        rule,
        tier: "model",
        entry,
        title: deny
          ? "every caller is refused with 403"
          : "a caller the gate refuses gets 403 and changes nothing; one it grants passes",
        principals: {
          S: seeder,
          R: refused,
          ...(granted ? { G: granted } : {}),
          ...(readBack && owner ? { C: this.reader(owner.agg.name) } : {}),
        },
        steps,
      });
    }
    // A ladder that opens with the row's read gate has no write the read gate
    // does not decide.
    if (entry.kind === "destroy" && owner && !entry.ladder.some((r) => r.step === "read")) {
      this.deleteIgnoresReadGate(entry, owner.agg.name, gates);
    }
  }

  /** The bodies `entry` runs: its handler's, or its workflow's starts. */
  private bodiesOf(entry: Entry): readonly (readonly WorkflowStmtIR[])[] {
    const ctx = this.a.contexts.find((c) => c.name === entry.owner.context);
    return [
      ...[...(ctx?.commandHandlers ?? []), ...(ctx?.queryHandlers ?? [])]
        .filter((h) => h.name === entry.owner.handler)
        .map((h) => h.statements),
      ...(ctx?.workflows.find((w) => w.name === entry.owner.workflow)?.creates ?? [])
        .filter((c) => c.triggerKind === "command")
        .map((c) => c.statements),
    ];
  }

  /** `gate` is a `requires` the handler's or workflow's own body opens with, so
   *  it is decided before the body looks for any row. */
  private opensWith(entry: Entry, gate: ExprIR): boolean {
    return this.bodiesOf(entry).some((statements) => {
      const end = statements.findIndex((x) => x.kind !== "requires");
      return statements
        .slice(0, end < 0 ? undefined : end)
        .some((x) => x.kind === "requires" && printGateExpr(x.expr) === printGateExpr(gate));
    });
  }

  /** Why a request may never be asked `gate` as its own caller, where every
   *  statement of the body that runs it stands in such a block. */
  private mayNotAsk(entry: Entry, gate: ExprIR): string | undefined {
    const ctx = this.a.contexts.find((c) => c.name === entry.owner.context);
    if (!ctx) return undefined;
    const asked = printGateExpr(gate);
    let why: string | undefined;
    // Whether every run of `s` asks the gate; `why` keeps the first block that
    // holds it back.
    const asks = (s: WorkflowStmtIR, block: string | undefined): boolean => {
      const own = s.kind === "requires" ? [s.expr] : [];
      const gates = [...own, ...callGates(s, ctx, "request").map((g) => g.expr)];
      if (gates.some((e) => printGateExpr(e) === asked)) {
        why ??= block;
        return true;
      }
      const inside = block ?? BLOCK_ASKS[s.kind];
      const some = (body: readonly WorkflowStmtIR[]): boolean =>
        body.map((c) => asks(c, inside)).includes(true);
      switch (s.kind) {
        case "if-let":
          return [s.thenBody, s.elseBody ?? []].map(some).every(Boolean);
        case "variant-match": {
          const arms = s.arms.map((a) => a.body);
          return [...arms, ...(s.elseBody ? [s.elseBody] : [])].map(some).every(Boolean);
        }
        default: {
          const body: WorkflowStmtIR[] = [];
          walkWorkflowStmtChildren(s, { workflowStmt: (c) => body.push(c) });
          return some(body) && BLOCK_ASKS[s.kind] === undefined;
        }
      }
    };
    const runs = this.bodiesOf(entry).some((body) =>
      body.map((s) => asks(s, undefined)).includes(true),
    );
    return runs ? undefined : why;
  }

  private hasPrecondition(entry: Entry): boolean {
    const op = this.aggregateOf(entry)?.agg.operations.find(
      (o) => o.name === entry.owner.operation,
    );
    return (
      op !== undefined &&
      (op.when !== undefined || op.statements.some((x) => x.kind === "precondition"))
    );
  }

  /** Row 718: a delete is admitted by the write gate and the row scope; the
   *  read gate does not decide it. */
  private deleteIgnoresReadGate(entry: Entry, aggregate: string, writeGates: RuleGate[]): void {
    const read = this.entryOf("getById", aggregate);
    if (read?.trigger.via !== "http" || entry.trigger.via !== "http") return;
    const readGates = this.refusingGates(read).filter((g) => !isLiteralFalse(g.expr));
    if (readGates.length === 0) return;
    const wants: Want[] = [
      ...writeGates.map((g) => ({ expr: g.expr, want: true })),
      {
        expr: readGates.length === 1 ? readGates[0]!.expr : andAll(readGates.map((g) => g.expr)),
        want: false,
      },
    ];
    let principal: PrincipalSpec;
    try {
      principal = this.principal(wants, "A");
    } catch {
      return; // the two gates cannot be told apart; nothing to probe
    }
    const s = this.seed(aggregate, "S", "row");
    this.push({
      rule: {
        kind: "requires",
        statement: `requires: a delete of ${aggregate} is admitted by its write gate, not its read gate`,
      },
      tier: "model",
      entry,
      title: "a caller the write gate admits deletes a row its read gate would hide",
      principals: {
        S: this.principal(this.grantAll(this.createEntry(aggregate)), "A"),
        W: principal,
      },
      steps: [
        ...s.steps,
        {
          role: "attack",
          as: { principal: "W" },
          method: "DELETE",
          path: rowPath(entry).replace("{id}", `{{${s.idVar}}}`),
          expect: [{ kind: "status", in: [204] }],
        },
      ],
    });
  }

  private invariants(entry: Entry): void {
    if (entry.trigger.via !== "http") return;
    const rules = this.rulesOf(entry);
    const owner = this.aggregateOf(entry);
    if (!owner) return;
    const save = rules.saves.find((s) => s.aggregate === owner.agg.name);
    if (!save || save.invariants.length === 0) return;
    // Only a write whose body sets the rule's fields can break it: a create,
    // or the canonical merge-patch update.
    if (entry.kind !== "create" && rules.update !== "merge-patch") return;
    const schema = requestSchemaOf(this.a.openapi, this.op(entry));
    const props = (schema?.properties ?? {}) as Record<string, Json>;
    for (const inv of save.invariants) {
      const fields = [...rowFieldsRead(inv.expr)].filter((f) => props[f]);
      if (fields.length === 0) continue;
      const rule: ProbeRule = {
        kind: "invariant",
        statement: `invariant: ${owner.agg.name}.${inv.key?.split(".").pop() ?? inv.source} (${inv.source})`,
      };
      const wants = this.grantAll(entry, this.createEntry(owner.agg.name));
      const s = this.seed(owner.agg.name, "A", "row");
      // Break this rule and keep every other one.
      const others = save.invariants
        .filter((o) => o !== inv)
        .map((o) => ({ expr: o.expr, want: true }));
      const vary = new Map<string, unknown[]>();
      const exprs = save.invariants.map((i) => i.expr);
      const types = this.fieldTypes(entry);
      const row = amounts(s.body, types);
      for (const f of fields) vary.set(f, this.candidatesFor(f, props, types, exprs, row));
      const broken = solve([...others, { expr: inv.expr, want: false }], vary, row, "row");
      if (broken === "undecidable" || !broken) {
        throw new NotDerivable(`no value breaks ${rule.statement} alone`);
      }
      const bad: Json = {};
      for (const f of fields) bad[f] = onWire(broken[f], types.get(f));
      const read = this.entryOf("getById", owner.agg.name);
      const list = this.entryOf("find", owner.agg.name);
      const steps: ProbeStep[] = [...s.steps];
      const codeCheck: Check[] = inv.key
        ? [{ kind: "present", values: [inv.key], tier: "convention" }]
        : [];
      if (entry.kind === "create") {
        if (list?.trigger.via === "http" && this.isPaged(list)) {
          steps.push({
            role: "check",
            as: { principal: "C" },
            method: "GET",
            path: list.trigger.path,
            save: { before: "/total" },
            expect: [{ kind: "status", in: [200] }],
          });
        }
        steps.push({
          role: "attack",
          as: { principal: "A" },
          method: "POST",
          path: entry.trigger.path,
          body: { ...s.body, ...bad },
          headers: APP_JSON,
          expect: [{ kind: "status", in: [422] }, ...codeCheck],
        });
        if (list?.trigger.via === "http" && this.isPaged(list)) {
          steps.push({
            role: "check",
            as: { principal: "C" },
            method: "GET",
            path: list.trigger.path,
            expect: [{ kind: "json", pointer: "/total", value: "{{before}}" }],
          });
        }
      } else {
        steps.push({
          role: "attack",
          as: { principal: "A" },
          method: up(entry.trigger.method),
          path: rowPath(entry).replace("{id}", `{{${s.idVar}}}`),
          body: bad,
          headers: APP_JSON,
          expect: [{ kind: "status", in: [422] }, ...codeCheck],
        });
        if (read?.trigger.via === "http") {
          steps.push({
            role: "check",
            as: { principal: "C" },
            method: "GET",
            path: rowPath(read).replace("{id}", `{{${s.idVar}}}`),
            expect: this.readsBack(read, owner.agg.name, fields, s.body),
          });
        }
      }
      this.push({
        rule,
        tier: "model",
        entry,
        title: "a write breaking the rule is refused with 422 and stores nothing",
        principals: { A: this.principal(wants, "A"), C: this.reader(owner.agg.name) },
        steps,
      });
    }
  }

  private masks(entry: Entry): void {
    if (entry.trigger.via !== "http") return;
    for (const point of entry.maskPoints) {
      if (point.kind !== "response" && point.kind !== "history") continue;
      const found = this.findAggregate(point.aggregate);
      if (!found) continue;
      // A change-audited row's history shows its values as recorded, under the
      // gate of `read AuditEntry`: it masks nothing.
      const payloads = found.ctx.payloads ?? [];
      const masked =
        point.kind === "history" && maskedHistoryFields(payloads, found.agg).length === 0
          ? []
          : responseMaskedFields(found.agg, payloads);
      for (const field of masked) {
        const pred = field.seenWhen;
        const rule: ProbeRule = {
          kind: "mask",
          statement: `mask: ${point.aggregate}.${field.name} mask unless ${printGateExpr(pred)}`,
        };
        const base = this.grantAll(entry, this.createEntry(point.aggregate));
        const seeing = this.principal([...base, { expr: pred, want: true }], "A");
        const blind = this.principal([...base, { expr: pred, want: false }], "A");
        const s = this.seed(point.aggregate, "V", "row");
        const create = this.createEntry(point.aggregate);
        const single = entry.kind === "getById";
        // An answer that is searched for the value needs one that does not also
        // occur by chance: a row's version, a page number and a count are 1.
        const written = s.steps[s.steps.length - 1]!;
        const telling = single ? undefined : this.telling(create, s.body, field.name);
        if (telling) {
          Object.assign(s.body, telling.along);
          s.body[field.name] = onWire(telling.value, this.fieldTypes(create).get(field.name));
          s.steps[s.steps.length - 1] = { ...written, body: s.body };
        }
        const secret = s.body[field.name];
        if (secret === undefined) {
          throw new NotDerivable(`${point.aggregate}.${field.name} is not written by its create`);
        }
        const path = rowPath(entry).replace("{id}", `{{${s.idVar}}}`);
        const shownValue = this.answered(this.fieldTypes(create).get(field.name), secret);
        const inText = textNumber(this.fieldTypes(create).get(field.name)) !== undefined;
        const number = inText || typeof secret === "number";
        if (!single && (typeof secret === "boolean" || (number && !telling))) {
          throw new NotDerivable(
            `${point.aggregate}.${field.name} takes no value that would be told apart in the answer`,
          );
        }
        const at = single ? this.answerPointer(entry, field.name) : undefined;
        const hidden: Check[] = [
          { kind: "status", in: [200] },
          at !== undefined
            ? { kind: "jsonNot", pointer: at, value: shownValue }
            : { kind: "absent", values: tellingTexts(secret) },
        ];
        const shown: Check[] = [
          at !== undefined
            ? { kind: "json", pointer: at, value: shownValue }
            : { kind: "present", values: tellingTexts(shownValue) },
        ];
        this.push({
          rule,
          tier: "model",
          entry,
          title: "a caller the predicate refuses never sees the value; one it admits does",
          principals: { V: seeing, M: blind },
          steps: [
            ...s.steps,
            { role: "attack", as: { principal: "M" }, method: "GET", path, expect: hidden },
            { role: "check", as: { principal: "V" }, method: "GET", path, expect: shown },
          ],
        });
      }
    }
  }

  /** A nine-digit value for number field `field` of a row created with `body`;
   *  `undefined` when its schema or an invariant refuses one.  An invariant that
   *  holds it against another field moves that one along. */
  private telling(
    create: Entry | undefined,
    body: Json,
    field: string,
  ): { value: number; along: Json } | undefined {
    const types = this.fieldTypes(create);
    if (!create || typeof amounts(body, types)[field] !== "number") return undefined;
    const telling = this.tellingNumber(
      `${create.owner.context}.${create.owner.aggregate}.${field}`,
    );
    const props = requestSchemaOf(this.a.openapi, this.op(create))?.properties as
      | Record<string, Json>
      | undefined;
    const schema = resolveSchema(this.a.openapi, props?.[field]) ?? {};
    const top = Number(schema.maximum ?? schema.exclusiveMaximum ?? Number.POSITIVE_INFINITY);
    if (top <= telling) return undefined;
    const row = { ...amounts(body, types), [field]: telling };
    const save = this.rulesOf(create).saves.find((x) => x.aggregate === create.owner.aggregate);
    const about = (save?.invariants ?? [])
      .map((i) => i.expr)
      .filter((e) => rowFieldsRead(e).has(field));
    if (about.every((e) => holds(e, { row }) === true)) return { value: telling, along: {} };
    // Next to the value, never equal to it: that field may be shown.
    const near = (f: string): unknown[] =>
      props?.[f] && typeof row[f] === "number" ? [row[f], telling - 1, telling + 1] : [];
    const vary = new Map(
      about
        .flatMap((e) => [...rowFieldsRead(e)])
        .filter((f) => f !== field && near(f).length > 0)
        .map((f) => [f, near(f)] as const),
    );
    const every = (save?.invariants ?? []).map((i) => ({ expr: i.expr, want: true }));
    const found = solve(every, vary, row, "row");
    if (!found || found === "undecidable") return undefined;
    const along: Json = {};
    for (const k of vary.keys()) along[k] = onWire(found[k], types.get(k));
    return { value: telling, along };
  }

  /** `field`'s own telling number: with one for all, a field the caller may read would
   *  pass for a masked one beside it.  Ten apart, since a number moved along is next to it. */
  private tellingNumber(field: string): number {
    const n = this.tellingNumbers.get(field) ?? TELLING + 10 * this.tellingNumbers.size;
    this.tellingNumbers.set(field, n);
    return n;
  }

  private concurrency(entry: Entry): void {
    if (entry.trigger.via !== "http") return;
    const c = this.rulesOf(entry).concurrency;
    const owner = this.aggregateOf(entry);
    if (!owner) return;
    const read = this.entryOf("getById", owner.agg.name);
    if (read?.trigger.via !== "http") return;
    const rule: ProbeRule = {
      kind: "concurrency",
      statement: `concurrency: ${owner.agg.name} — ${c.etag ? "a read sends an ETag" : "a write honours If-Match"}`,
    };
    const wants = this.grantAll(entry, this.createEntry(owner.agg.name));
    const s = this.seed(owner.agg.name, this.seeder(owner.agg.name), "row");
    const readPath = rowPath(read).replace("{id}", `{{${s.idVar}}}`);
    if (c.etag) {
      this.push({
        rule,
        tier: "oracle",
        entry,
        title: "a by-id read answers an ETag",
        principals: { ...this.acting(owner.agg.name, wants), C: this.reader(owner.agg.name) },
        steps: [
          ...s.steps,
          {
            role: "attack",
            as: { principal: "C" },
            method: "GET",
            path: readPath,
            expect: [
              { kind: "status", in: [200] },
              { kind: "header", name: "etag" },
            ],
          },
        ],
      });
    }
    if (!c.ifMatch) return;
    // A stale If-Match is refused 409; a malformed one 400.  Only on a write
    // that keeps the row (an update), so the stale tag is provably stale.
    if (this.rulesOf(entry).update !== "merge-patch") return;
    const path = rowPath(entry).replace("{id}", `{{${s.idVar}}}`);
    const body = this.requestBody(entry, "attack") ?? {};
    const verb = up(entry.trigger.method);
    this.push({
      rule,
      tier: "oracle",
      entry,
      title: "a write with a stale If-Match answers 409; a malformed one 400",
      principals: { ...this.acting(owner.agg.name, wants), C: this.reader(owner.agg.name) },
      steps: [
        ...s.steps,
        {
          role: "setup",
          as: { principal: "C" },
          method: "GET",
          path: readPath,
          save: { etag: "header:etag" },
          expect: [{ kind: "status", in: [200] }],
        },
        {
          role: "setup",
          as: { principal: "A" },
          method: verb,
          path,
          body,
          headers: { ...APP_JSON, "if-match": "{{etag}}" },
          expect: [{ kind: "status", in: [200, 204] }],
        },
        {
          role: "attack",
          as: { principal: "A" },
          method: verb,
          path,
          body,
          headers: { ...APP_JSON, "if-match": "{{etag}}" },
          expect: [{ kind: "status", in: [409] }],
        },
        {
          role: "attack",
          as: { principal: "A" },
          method: verb,
          path,
          body,
          headers: { ...APP_JSON, "if-match": "not-a-version" },
          expect: [{ kind: "status", in: [400] }],
        },
      ],
    });
  }

  private mergePatch(entry: Entry): void {
    if (entry.trigger.via !== "http" || this.rulesOf(entry).update !== "merge-patch") return;
    const owner = this.aggregateOf(entry);
    const read = owner && this.entryOf("getById", owner.agg.name);
    if (!owner || !read || read.trigger.via !== "http") return;
    const schema = requestSchemaOf(this.a.openapi, this.op(entry));
    const props = (schema?.properties ?? {}) as Record<string, Json>;
    const wants = this.grantAll(entry, this.createEntry(owner.agg.name));
    const s = this.seed(owner.agg.name, this.seeder(owner.agg.name), "row");
    const refs = new Set(this.rulesOf(entry).saves.flatMap((x) => x.references.map(rowFieldOf)));
    const masked = new Set(this.maskedFields(owner.agg.name).map((f) => f.name));
    const types = this.fieldTypes(entry);
    const plain = (k: string) =>
      !refs.has(k) &&
      !masked.has(k) &&
      isPlain(types.get(k)) &&
      this.answerPointer(read, k) !== undefined;
    const scalar = Object.keys(props).filter(
      (k) => plain(k) && (typeof s.body[k] === "string" || typeof s.body[k] === "number"),
    );
    const isText = (k: string) => {
      const t = bare(types.get(k)!);
      return t.kind === "primitive" && t.name === "string";
    };
    // Another text the aggregate's rules admit.
    const rules = this.rulesOf(entry).saves.find((x) => x.aggregate === owner.agg.name);
    const nextText = (k: string): string | undefined => {
      const now = s.body[k] as string;
      const tries = [`${now}-2`, resalted(now, `${k}-next`)].filter((v) => v !== now);
      return tries.find((v) => {
        const row = amounts({ ...s.body, [k]: v }, types);
        return (rules?.invariants ?? []).every((i) => holds(i.expr, { row }) !== false);
      });
    };
    const changed =
      scalar.find((k) => isText(k) && nextText(k) !== undefined) ??
      scalar.find((k) => typeof s.body[k] === "number");
    const kept = scalar.find((k) => k !== changed);
    if (!changed || !kept) return;
    const next = isText(changed) ? nextText(changed) : s.body[changed];
    this.push({
      rule: {
        kind: "merge-patch",
        statement: `merge-patch: ${owner.agg.name}'s update keeps a field the body leaves out`,
      },
      tier: "oracle",
      entry,
      title: "an update naming one field keeps the others",
      principals: { ...this.acting(owner.agg.name, wants), C: this.reader(owner.agg.name) },
      steps: [
        ...s.steps,
        {
          role: "attack",
          as: { principal: "A" },
          method: "POST",
          path: rowPath(entry).replace("{id}", `{{${s.idVar}}}`),
          body: { [changed]: next },
          headers: APP_JSON,
          expect: [{ kind: "status", in: [200, 204] }],
        },
        {
          role: "check",
          as: { principal: "C" },
          method: "GET",
          path: rowPath(read).replace("{id}", `{{${s.idVar}}}`),
          expect: [
            ...this.readsBack(read, owner.agg.name, [changed], { [changed]: next }),
            ...this.readsBack(read, owner.agg.name, [kept], s.body),
          ],
        },
      ],
    });
  }

  // ── bodies ──

  /** `path` with a value the framework accepts for each parameter: an id no row
   *  has, a number, or a text. */
  private fillParams(entry: Entry, path: string): string {
    return path.replace(/\{([^}]+)\}/g, (_, name: string) => this.paramValue(entry, "path", name));
  }

  /** `path` with every query parameter the entry requires. */
  private withQuery(entry: Entry, path: string): string {
    const params = (this.op(entry)?.parameters ?? []) as Json[];
    const query = params
      .filter((p) => p.in === "query" && p.required === true)
      .map(
        (p) => `${p.name}=${encodeURIComponent(this.paramValue(entry, "query", String(p.name)))}`,
      );
    return query.length > 0 ? `${path}?${query.join("&")}` : path;
  }

  private paramValue(entry: Entry, where: "path" | "query", name: string): string {
    const params = (this.op(entry)?.parameters ?? []) as Json[];
    const schema = nonNull(
      this.a.openapi,
      params.find((x) => x.name === name && x.in === where)?.schema,
    );
    const type = this.fieldTypes(entry).get(name);
    if (Array.isArray(schema?.enum)) return String(schema.enum[0]);
    if (schema?.format === "uuid") return ABSENT;
    if (schema?.type === "integer" || schema?.type === "number") return "1";
    if (schema?.type === "boolean") return "true";
    if (schema?.format === "date-time") return "2026-01-01T00:00:00Z";
    if (schema?.format === "date") return "2026-01-01";
    if (schema?.format === "int64") return "1";
    if (textNumber(type) === "money") return "1.00";
    return type?.kind === "primitive" && type.name === "guid" ? SAMPLE_GUID : "probe";
  }

  /** A role the model declares, for a membership row `entry` writes with
   *  `body`: one the entry's own preconditions admit from any caller.  Not the
   *  founder's where there is another: a rule of its own refuses that one, and
   *  would answer for a missing gate. */
  private memberRole(entry: Entry, body: Json): string {
    const founder = this.a.sys.tenancy?.founderRole;
    const names = catalogueRoleNames(this.a.sys);
    const roles = [...names.filter((r) => r !== founder), ...names.filter((r) => r === founder)];
    const user = { isSystem: false, [PRINCIPAL_ROLE]: null };
    const admits = (role: string) => this.roleRules(entry, user, body, role) === true;
    return roles.find(admits) ?? roles[0] ?? "member";
  }

  /** A valid request body for `entry`'s attack, or `undefined` for none. */

  private requestBody(entry: Entry, name: string, every = false): Json | undefined {
    const schema = requestSchemaOf(this.a.openapi, this.op(entry));
    if (!schema)
      return entry.trigger.via === "http" && entry.trigger.method === "post" ? {} : undefined;
    const props = (schema.properties ?? {}) as Record<string, Json>;
    const required = new Set((schema.required ?? []) as string[]);
    const body: Json = {};
    const types = this.fieldTypes(entry);
    const params = this.idParams(entry);
    for (const [field, raw] of Object.entries(props)) {
      if (!required.has(field) && !every) continue;
      if (params.some((p) => p.name === field)) {
        // A row parameter names a well-formed id no row has: the refusals the
        // probes expect all come before the body's references are resolved.
        body[field] = ABSENT;
        continue;
      }
      const v = this.sample(types.get(field), raw, `${name}-${field}`, (at) =>
        at === "" ? undefined : ABSENT,
      );
      if (v === undefined && resolveSchema(this.a.openapi, raw)?.format === "uuid") {
        body[field] = ABSENT;
        continue;
      }
      if (v === undefined) throw new NotDerivable(`no sample value for ${field}`);
      body[field] = v;
    }
    if (this.membership && this.isMembership(entry.owner.context, entry.owner.aggregate)) {
      if (entry.kind === "create") {
        body[this.membership.bind.emailField] = `invite-${name}-{{run}}@probe.example`;
      }
      // An invite and a role change refuse a role the model does not declare,
      // before any rule the probe is about.
      if (this.membership.roleField in body) {
        body[this.membership.roleField] = this.memberRole(entry, body);
      }
    }
    const owner = this.aggregateOf(entry);
    const save = owner && this.rulesOf(entry).saves.find((s) => s.aggregate === owner.agg.name);
    const kept = (save?.invariants ?? []).filter((i) =>
      [...rowFieldsRead(i.expr)].some((f) => body[f] !== undefined),
    );
    if (owner && kept.length > 0) {
      Object.assign(
        body,
        this.keepInvariants(
          owner.agg.name,
          kept.map((i) => i.expr),
          body,
          props,
          types,
        ),
      );
    }
    return body;
  }

  // ── row rules ──

  /** The `policy {}` rules that decide which rows of his own tenant a caller
   *  reaches: `undefined` where every row, `[]` where none (`deny`). */
  private levels(aggregate: string, access: "read" | "write"): readonly Level[] | undefined {
    const ctx = this.findAggregate(aggregate)?.ctx;
    if (!ctx) return undefined;
    if (denyLines(ctx).some((d) => d.aggregate === aggregate && d.access === access)) return [];
    const all = access === "read" ? ctx.policyReadLevels : ctx.policyWriteLevels;
    const own = all.filter((l) => l.aggregate === aggregate && l.level !== "crossTenant");
    return own.length > 0 ? own : undefined;
  }

  /** What `caller` must pass to reach a row holding `body`; `undefined` when
   *  no rule opens it to him, whatever his claims. */
  private reachWants(
    aggregate: string,
    access: "read" | "write",
    caller: PrincipalSpec,
    creator: boolean,
    body: Json,
    seen: { user: Json; row: Json },
  ): Want[] | undefined {
    const filters = this.filterWants(aggregate, seen);
    if (!filters) return undefined;
    const levels = this.levels(aggregate, access);
    if (!levels) return filters;
    const open = levels.filter((l) => {
      if (l.level === "own" && !creator) return false;
      if (!l.where) return true;
      if ([...rowFieldsRead(l.where)].some((f) => !(f in body))) return false;
      return holds(l.where, { user: caller.claims, row: body }) === true;
    });
    if (open.length === 0) return undefined;
    const whens = open.map((l) => l.when);
    if (whens.some((w) => w === undefined)) return filters;
    return [...filters, { expr: orAll(whens as ExprIR[]), want: true }];
  }

  /** The fields a create stamps on a row of `aggregate` when `user` sends it. */
  private stamped(aggregate: string, user: Json): Json {
    const stamps = this.findAggregate(aggregate)?.agg.contextStamps ?? [];
    const out: Json = {};
    for (const s of stamps.filter((x) => x.event === "create")) {
      for (const a of s.assignments) {
        const value = valueIn(a.value, { user });
        if (value !== undefined) out[a.field] = value;
      }
    }
    return out;
  }

  /** What a caller with the claims `user` must pass for the aggregate's own
   *  filters to show him `seen.row`; `undefined` when one hides it, or asks for
   *  other rows. */
  private filterWants(aggregate: string, seen: { user: Json; row: Json }): Want[] | undefined {
    const fields = this.findAggregate(aggregate)?.agg.fields ?? [];
    const row: Json = { ...seen.row };
    for (const f of fields) {
      if (f.name in row || f.default !== undefined) continue;
      if (f.optional || f.type.kind === "optional") row[f.name] = null;
    }
    const out: Want[] = [];
    for (const f of this.ownFilters(aggregate)) {
      if (rowFieldsRead(f).size === 0 && userFieldsRead(f).size > 0) {
        out.push({ expr: f, want: true });
        continue;
      }
      let asksRows = false;
      walkExprDeep(f, (n) => {
        if (n.kind === "exists") asksRows = true;
      });
      const shown = [...rowFieldsRead(f)].every((x) => x in row)
        ? holds(f, { user: seen.user, row })
        : "undecidable";
      if (asksRows || shown === false) return undefined;
    }
    return out;
  }

  /** `p` with callers who reach the rows its steps count on.  A caller of the
   *  row's own tenant whom the level rules keep from it is exchanged for one
   *  they admit, or for the row's creator.  Where neither exists, a control is
   *  left out, and a probe that is nothing without the step is not derivable. */
  private withinReach(p: Pick<Probe, "principals" | "steps" | "title">): {
    principals: Record<string, PrincipalSpec>;
    steps: ProbeStep[];
    title: string;
  } {
    const principals: Record<string, PrincipalSpec> = { ...p.principals };
    const seeded = this.seededRows(p.steps);
    const steps: ProbeStep[] = [];
    const lost: ProbeStep[] = [];
    for (const step of p.steps) {
      const counts = seeded.filter((x) => x.step !== step && this.countsOn(step, x, principals));
      // The row a step addresses decides before one its body refers to.
      const row = counts.find((x) => !this.refersTo(step, x)) ?? counts[0];
      if (!row || !("principal" in step.as)) {
        steps.push(step);
        continue;
      }
      const writesRow = step.method !== "GET" && !this.refersTo(step, row);
      const as = this.reaching(step.as.principal, row, writesRow, principals);
      if (as) steps.push({ ...step, as: { ...step.as, principal: as } });
      else lost.push(step);
    }
    if (lost.length === 0) return { principals, steps, title: p.title };
    const saved = lost.flatMap((x) => Object.keys(x.save ?? {}));
    const left = JSON.stringify(steps);
    const control = (x: ProbeStep) => x.role === "check" || isGranted(x);
    if (
      !lost.every(control) ||
      !steps.some((x) => x.role === "attack") ||
      saved.some((v) => left.includes(`{{${v}}}`))
    ) {
      throw new NotDerivable(
        `no caller the row rules and filters admit reaches the row to ${lost[0]!.method} ${lost[0]!.path}`,
      );
    }
    return {
      principals,
      steps,
      title: `${p.title} (without the control: no caller reaches the row)`,
    };
  }

  /** The rows the setup writes on an aggregate that has level rules. */
  private seededRows(steps: readonly ProbeStep[]): SeededRow[] {
    return steps.flatMap((step) => {
      const idVar = Object.entries(step.save ?? {}).find(([, from]) => from === "/id")?.[0];
      if (!idVar || step.method !== "POST" || !("principal" in step.as)) return [];
      const create = this.entries.find(
        (e) => e.kind === "create" && e.trigger.via === "http" && e.trigger.path === step.path,
      );
      const aggregate = create?.owner.aggregate;
      const ruled =
        aggregate !== undefined &&
        (this.levels(aggregate, "read") !== undefined ||
          this.levels(aggregate, "write") !== undefined ||
          this.ownFilters(aggregate).length > 0);
      if (!ruled) return [];
      const list = this.entryOf("find", aggregate)?.trigger;
      return [
        {
          step,
          aggregate,
          idVar,
          creator: step.as.principal,
          body: step.body as Json,
          ...(list?.via === "http" ? { list: list.path } : {}),
        },
      ];
    });
  }

  /** `step` is made by a caller of the row's tenant and says something only if
   *  he reaches the row. */
  private countsOn(
    step: ProbeStep,
    row: SeededRow,
    principals: Readonly<Record<string, PrincipalSpec>>,
  ): boolean {
    if (!("principal" in step.as) || "token" in step.as || this.beforeLoad.has(step)) return false;
    const tenantOf = (name: string) => {
      const spec = principals[name];
      return spec && this.chosenFor.get(spec)?.tenant;
    };
    if (tenantOf(step.as.principal) !== tenantOf(row.creator)) {
      // Another tenant counts on the row only where he is to be let through.
      return isGranted(step) && step.path.includes(`{{${row.idVar}}}`);
    }
    return (
      step.path.includes(`{{${row.idVar}}}`) ||
      (step.method === "GET" && step.path === row.list) ||
      this.refersTo(step, row)
    );
  }

  /** `step` stores a reference to the row, which its caller must be able to
   *  read (`src/ir/plan/ref-scope.ts`). */
  private refersTo(step: ProbeStep, row: SeededRow): boolean {
    return (
      !step.path.includes(`{{${row.idVar}}}`) &&
      JSON.stringify(step.body ?? null).includes(`{{${row.idVar}}}`)
    );
  }

  /** The principal to make a step on `row` as: `name` itself, chosen again if
   *  need be, or the row's creator; `undefined` when neither reaches it. */
  private reaching(
    name: string,
    row: SeededRow,
    write: boolean,
    principals: Record<string, PrincipalSpec>,
  ): string | undefined {
    const attempt = (as: string, also: readonly Want[]): boolean => {
      const spec = principals[as]!;
      const chosen = this.chosenFor.get(spec);
      if (!chosen) return false;
      const creator = as === row.creator;
      // A write loads the row through the read rules first.
      const by = asSent(principals[row.creator]!.claims, row.creator);
      const seen = {
        user: asSent(spec.claims, as),
        row: { ...row.body, ...this.stamped(row.aggregate, by) },
      };
      const reach = (access: "read" | "write") =>
        this.reachWants(row.aggregate, access, spec, creator, row.body, seen);
      const read = reach("read");
      const written = write ? reach("write") : [];
      if (!read || !written) return false;
      const wants = [...also, ...read, ...written];
      if (wants.every((w) => holds(w.expr, { user: spec.claims }) === w.want)) {
        // What a step asked of the caller binds a later choice of its claims.
        const kept = { ...spec };
        this.chosenFor.set(kept, { ...chosen, wants: [...chosen.wants, ...wants] });
        principals[as] = kept;
        return true;
      }
      try {
        principals[as] = this.principal([...chosen.wants, ...wants], chosen.tenant);
        return true;
      } catch (err) {
        if (err instanceof NotDerivable) return false;
        throw err;
      }
    };
    if (attempt(name, [])) return name;
    const wants = this.chosenFor.get(principals[name]!)?.wants ?? [];
    return name !== row.creator && attempt(row.creator, wants) ? row.creator : undefined;
  }

  // ── what a create asks of its caller ──

  /** `p` with each create it counts on sent as the create's own preconditions
   *  ask: they read what is sent and who sends it, so a body is fitted to its
   *  caller.  A precondition outside the evaluator is left to the server. */
  private withinPreconditions(p: Pick<Probe, "principals" | "steps">): {
    principals: Record<string, PrincipalSpec>;
    steps: ProbeStep[];
  } {
    const principals: Record<string, PrincipalSpec> = { ...p.principals };
    let steps = [...p.steps];
    for (const [i, step] of p.steps.entries()) {
      const create = this.createAt(step);
      if (!create || !("principal" in step.as) || "token" in step.as) continue;
      const name = step.as.principal;
      const fitted = this.fitted(create, steps[i]!.body as Json, principals[name]!, name);
      if (fitted === "keeps") continue;
      if (!fitted) {
        // An attack is refused either way.
        if (step.role !== "setup") continue;
        throw new NotDerivable(
          `no values found that keep the preconditions of ${create.owner.aggregate}'s create`,
        );
      }
      const chosen = this.chosenFor.get(principals[name]!);
      const spec = { ...principals[name]!, claims: fitted.claims };
      if (chosen) this.chosenFor.set(spec, chosen);
      principals[name] = spec;
      // What the probe asks of the row is asked of the value it now holds.
      const old = steps[i]!.body as Json;
      steps = steps.map((s, n) => {
        if (n === i) return { ...s, body: { ...old, ...fitted.sent } };
        const expect = Object.entries(fitted.sent).reduce(
          (checks, [field, now]) => checks.map((c) => withValue(c, field, old[field], now)),
          s.expect,
        );
        const path = Object.entries(fitted.sent).reduce(
          (at, [field, now]) =>
            typeof old[field] === "string" && isMarker(old[field]) && typeof now === "string"
              ? at.replaceAll(old[field], () => now)
              : at,
          s.path,
        );
        return { ...s, path, expect };
      });
    }
    return { principals, steps };
  }

  private createAt(step: ProbeStep): Entry | undefined {
    if (step.method !== "POST") return undefined;
    return this.entries.find(
      (e) => e.kind === "create" && e.trigger.via === "http" && e.trigger.path === step.path,
    );
  }

  /** The fields of `body`, and the claims of its sender, that keep every
   *  precondition of `create`: `"keeps"` when they do as they are. */
  private fitted(
    create: Entry,
    body: Json,
    spec: PrincipalSpec,
    name: string,
  ): { sent: Json; claims: PrincipalSpec["claims"] } | "keeps" | undefined {
    const save = this.rulesOf(create).saves.find((s) => s.aggregate === create.owner.aggregate);
    const all = (save?.preconditions ?? []).map((p) => p.expr);
    const verdict = (e: ExprIR, params: Json, user: Json) => holds(e, { user, params });
    const user = asSent(spec.claims, name);
    const exprs = all.filter((e) => verdict(e, body, user) !== "undecidable");
    if (exprs.every((e) => verdict(e, body, user) === true)) return "keeps";
    const types = this.fieldTypes(create);
    const props = (requestSchemaOf(this.a.openapi, this.op(create))?.properties ?? {}) as Record<
      string,
      Json
    >;
    const params = [...new Set(exprs.flatMap((e) => [...paramsRead(e)]))].filter((f) => props[f]);
    const asked = [...new Set(exprs.flatMap((e) => [...userFieldsRead(e)]))];
    // A claim the caller was given no value for may be one the create asks for.
    const open = asked.filter(
      (f) =>
        spec.claims[f] === null &&
        f !== this.tenantField &&
        isText(this.userFields.find((u) => u.name === f)?.type),
    );
    const given = Object.fromEntries(open.map((f) => [f, `caller-${f}-{{run}}@probe.example`]));
    for (const claims of open.length > 0
      ? [spec.claims, { ...spec.claims, ...given }]
      : [spec.claims]) {
      const sender = asSent(claims, name);
      const vary = new Map(
        params.map((f) => [
          f,
          dedupe([
            ...this.candidatesFor(f, props, types, exprs, amounts(body, types)),
            ...asked.map((u) => sender[u]).filter((v) => typeof v === typeof body[f]),
          ]),
        ]),
      );
      const found = solve(
        exprs.map((expr) => ({ expr, want: true })),
        vary,
        amounts(body, types),
        { user: sender },
      );
      if (found === "undecidable" || !found) continue;
      const sent = Object.fromEntries(params.map((f) => [f, onWire(found[f], types.get(f))]));
      const row = amounts({ ...body, ...sent }, types);
      if ((save?.invariants ?? []).some((v) => holds(v.expr, { row }) === false)) continue;
      return { sent, claims };
    }
    return undefined;
  }

  // ── membership setup ──

  /** The founding of tenant `tenant`: the registry create's body, its `owner` the
   *  e-mail the founding listener invites.  Throws where the model gives the
   *  gate no way to seat a member. */
  private founding(org: "A" | "B"): {
    create: Entry;
    invite: Entry;
    body: Json;
    markers: string[];
    owner: string;
    role: string;
  } {
    const sys = this.a.sys;
    const registry = sys.tenancy?.registryName ?? "";
    const no = (why: string) => new NotDerivable(`the model exposes no invite route: ${why}`);
    const role = sys.tenancy?.founderRole;
    if (!role) throw no("the membership names no `founderRole:`, so a new org has no member");
    const create = this.createEntry(registry);
    if (create?.trigger.via !== "http") throw no(`no create operation for ${registry}`);
    const invite = this.createEntry(this.membership?.aggregate.name ?? "");
    if (invite?.trigger.via !== "http") throw no("no route creates a membership");
    const schema = requestSchemaOf(this.a.openapi, this.op(create));
    const props = (schema?.properties ?? {}) as Record<string, Json>;
    if (!props.owner) throw no(`${registry}'s create takes no \`owner\``);
    const body: Json = {};
    const markers: string[] = [];
    for (const field of (schema?.required ?? []) as string[]) {
      const value = sampleValue(this.a.openapi, props[field] ?? {}, `org${org}-${field}`);
      if (value === undefined) throw new NotDerivable(`no sample value for ${registry}.${field}`);
      body[field] = value;
      if (typeof value === "string" && value.includes("{{run}}")) markers.push(value);
    }
    const owner = `owner-${org.toLowerCase()}-{{run}}@probe.example`;
    body.owner = owner;
    return { create, invite, body, markers, owner, role };
  }

  /** `steps` with the setup that makes each member principal a member before
   *  it acts: the platform caller founds the tenant, its founder signs in and
   *  invites, and the invitee's first request binds. */
  private withMembers(
    principals: Readonly<Record<string, PrincipalSpec>>,
    steps: readonly ProbeStep[],
  ): { principals: Record<string, PrincipalSpec>; steps: ProbeStep[] } {
    const out: Record<string, PrincipalSpec> = { ...principals };
    const acting = new Set<string>();
    for (const s of steps) {
      if ("anonymous" in s.as || "token" in s.as) continue;
      if (!this.isExempt(s.method, s.path)) acting.add(s.as.principal);
    }
    const members: [string, NonNullable<PrincipalSpec["member"]>][] = [];
    for (const [name, spec] of Object.entries(principals)) {
      if (!spec.member) continue;
      if (acting.has(name)) members.push([name, spec.member]);
      // A caller no step needs inside a tenant keeps its claims, on a tenant of
      // its own.
      else if (this.tenantField) {
        out[name] = {
          claims: { ...spec.claims, [this.tenantField]: `{{tenant:${spec.member.org}}}` },
        };
      }
    }
    const orgs = new Set(members.map(([, m]) => m.org));
    // A step naming a tenant's id needs it founded even with no member in it.
    for (const org of ["A", "B"] as const) {
      if (this.membership && JSON.stringify([steps, out]).includes(`{{org:${org}}}`)) orgs.add(org);
    }
    if (orgs.size === 0) return { principals: out, steps: [...steps] };
    const setup: ProbeStep[] = [];
    for (const org of [...orgs].sort()) {
      const f = this.founding(org);
      if (f.create.trigger.via !== "http" || f.invite.trigger.via !== "http") continue;
      const founder = `founder_${org}`;
      const owner = `owner_${org}`;
      out[founder] = this.principal(this.grantAll(f.create), null, { freeTenant: true });
      const gates = this.grantAll(f.invite);
      const seated = this.member(gates, org);
      // The founder is invited in the founder role, so it is the founder role
      // that must admit the invite.
      if (seated.member?.role !== f.role) {
        throw new NotDerivable(
          `the model exposes no invite route: the founder role ${f.role} does not pass ${entryLabel(f.invite)}`,
        );
      }
      out[owner] = {
        claims: { ...seated.claims, [INVITE_EMAIL_CLAIM]: f.owner, [INVITE_VERIFIED_CLAIM]: true },
        member: { org, role: f.role, email: f.owner },
      };
      setup.push({
        role: "setup",
        as: { principal: founder },
        method: up(f.create.trigger.method),
        path: f.create.trigger.path,
        body: f.body,
        headers: APP_JSON,
        save: { [`org:${org}`]: "/id" },
        expect: [{ kind: "status", in: [200, 201] }],
      });
      for (const [name, m] of members) {
        if (m.org !== org) continue;
        setup.push({
          role: "setup",
          as: { principal: owner },
          method: up(f.invite.trigger.method),
          path: f.invite.trigger.path,
          body: {
            [this.membership!.bind.emailField]: `{{member:${name}}}`,
            [this.membership!.roleField]: m.role,
          },
          headers: APP_JSON,
          save: { [`row:${name}`]: "/id" },
          expect: [{ kind: "status", in: [200, 201] }],
          retryOn: [403],
        });
        setup.push(...this.bind(name, owner, org));
      }
    }
    return { principals: out, steps: [...setup, ...steps] };
  }

  /** `name`'s first request with the invited e-mail, verified, and the check
   *  that it bound: a refusal later must be the rule's, not a missing
   *  membership's. */
  private bind(name: string, owner: string, org: "A" | "B"): ProbeStep[] {
    const as: Caller = {
      principal: name,
      claims: { [INVITE_EMAIL_CLAIM]: `{{member:${name}}}`, [INVITE_VERIFIED_CLAIM]: true },
    };
    const feed = this.entries.find((e) => e.owner.handler === MEMBERSHIP_FEED_HANDLER);
    if (feed?.trigger.via === "http") {
      return [
        {
          role: "setup",
          as,
          method: up(feed.trigger.method),
          path: feed.trigger.path,
          expect: [
            { kind: "status", in: [200] },
            { kind: "present", values: [`{{org:${org}}}`] },
          ],
        },
      ];
    }
    const read = this.entryOf("getById", this.membership?.aggregate.name ?? "");
    if (read?.trigger.via !== "http") {
      throw new NotDerivable("no route shows whether an invite bound");
    }
    const path = read.trigger.path.replace("{id}", `{{row:${name}}}`);
    return [
      { role: "setup", as, method: "GET", path, expect: [{ kind: "status", in: [200, 403] }] },
      {
        role: "setup",
        as: { principal: owner },
        method: "GET",
        path,
        expect: [
          { kind: "status", in: [200] },
          { kind: "json", pointer: "/status", value: this.membership!.activeValue },
        ],
      },
    ];
  }

  /** A read of a paged list asks for the longest page the route serves: the row
   *  a step looks for may stand behind the first one's. */
  private wholeList(step: ProbeStep): ProbeStep {
    if (step.method !== "GET" || step.path.includes("?")) return step;
    const list = this.entries.find(
      (e) =>
        e.trigger.via === "http" && up(e.trigger.method) === "GET" && e.trigger.path === step.path,
    );
    const params = ((list && this.op(list)?.parameters) ?? []) as Json[];
    const size = params.find((x) => x.in === "query" && x.name === "pageSize");
    const top = (size?.schema as Json | undefined)?.maximum;
    return typeof top === "number" ? { ...step, path: `${step.path}?pageSize=${top}` } : step;
  }

  private push(p: Omit<Probe, "id" | "entry" | "promise" | "subject"> & { entry: Entry }): void {
    p = { ...p, ...this.withinPreconditions(p) };
    p = { ...p, ...this.withinReach(p) };
    const made = this.withMembers(p.principals, p.steps);
    p = { ...p, ...made };
    p = { ...p, steps: p.steps.map((s) => this.wholeList(s)) };
    const n = this.probes.length + 1;
    const promise = p.rule.promise ?? PROMISE_OF_RULE_KIND[p.rule.kind] ?? undefined;
    const { context, aggregate, operation } = p.entry.owner;
    this.probes.push({
      ...p,
      id: `P${String(n).padStart(3, "0")}`,
      entry: entryLabel(p.entry),
      ...(promise ? { promise } : {}),
      subject: { context, aggregate, operation },
    });
  }
}

// ── small helpers ───────────────────────────────────────────────────────────

/** The claims principal `name` sends: each gets an id of its own. */
function asSent(claims: Json, name: string): Json {
  return {
    ...Object.fromEntries(
      Object.entries(claims).map(([k, v]) => [
        k,
        typeof v === "string" ? v.replaceAll("{{sub}}", `{{sub:${name}}}`) : v,
      ]),
    ),
    isSystem: false,
  };
}

/** The blocks whose gates a request may pass by unasked, or be refused at before
 *  they are asked, and what the probe would have to know. */
const BLOCK_ASKS: Partial<Record<WorkflowStmtIR["kind"], string>> = {
  "if-let": "on the row it looks for, and the probe does not know which rows there are",
  "variant-match": "in an arm of a `match`, and the probe does not know which answer it gets",
  "for-each": "in a loop, once per row it finds, and the probe does not know which rows",
  "with-tenant": "in a tenant the body enters, and the probe does not know one it may enter",
  "with-user": "as a principal of the body's own, not as the caller",
};

/** The path of an entry that addresses one row, its parameter spelled `{id}`
 *  whatever the route calls it (`/notes/found/{note}`).  A path with several
 *  parameters says nothing about which one is the row, so it stays as it is. */
function rowPath(e: Entry): string {
  const path = e.trigger.via === "http" ? e.trigger.path : "";
  const params = path.match(/\{[^}]+\}/g) ?? [];
  return params.length === 1 ? path.replace(params[0]!, "{id}") : path;
}

function entryLabel(e: Entry): string {
  return e.trigger.via === "http" ? `${e.trigger.method.toUpperCase()} ${e.trigger.path}` : e.kind;
}

function ownerLabel(e: Entry): string {
  const o = e.owner;
  if (o.aggregate && o.operation) return `${o.aggregate}.${o.operation}`;
  if (o.aggregate) return `${o.aggregate} ${e.kind}`;
  if (o.workflow) return `workflow ${o.workflow}`;
  if (o.handler) return o.handler;
  return entryLabel(e);
}

/** The step expects the caller to be let through. */
const isGranted = (s: ProbeStep) =>
  s.expect.some((c) => c.kind === "status" && c.in.every((n) => n >= 200 && n < 300));

/** A text field that takes only a UUID gets this one. */
const SAMPLE_GUID = "00000000-0000-4000-8000-0000000000a1";

/** A number that does not turn up in an answer by chance. */
const TELLING = 918_273_645;

interface Level {
  readonly level: string;
  readonly when?: ExprIR;
  readonly where?: ExprIR;
}

/** A row a probe's setup writes, on an aggregate with level rules. */
interface SeededRow {
  readonly step: ProbeStep;
  readonly aggregate: string;
  readonly idVar: string;
  readonly creator: string;
  readonly body: Json;
  /** The path that lists the aggregate's rows. */
  readonly list?: string;
}

const up = (m: string) => m.toUpperCase();

/** A `METHOD /path` route as a matcher of a probe step's request. */
function routePattern(route: string): RegExp {
  const escaped = route.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/\{[^}]+\}/g, "[^/]+")}$`);
}

/** The references inside the value object `field` holds that a request must name. */
function nestedIn(refs: readonly ScopedReference[], field: string): ScopedReference[] {
  return refs.filter(
    (r) => inValueObject(r) && !r.part && rowFieldOf(r) === field && !r.collection && !r.optional,
  );
}

function bare(t: TypeIR): TypeIR {
  return t.kind === "optional" ? t.inner : t;
}

function dedupe(xs: unknown[]): unknown[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function isLiteralTrue(e: ExprIR): boolean {
  return e.kind === "literal" && e.lit === "bool" && e.value === "true";
}

function isLiteralFalse(e: ExprIR): boolean {
  return e.kind === "literal" && e.lit === "bool" && e.value === "false";
}

function andAll(es: readonly ExprIR[]): ExprIR {
  return es.reduce((l, r) => ({ kind: "binary", op: "&&", left: l, right: r }));
}

function orAll(es: readonly ExprIR[]): ExprIR {
  return es.reduce((l, r) => ({ kind: "binary", op: "||", left: l, right: r }));
}

/** The numeric types whose JSON form is text (`codecFor`): the document says
 *  "string" where a rule compares a number. */
function textNumber(t: TypeIR | undefined): "money" | "long" | undefined {
  const b = t && bare(t);
  if (b?.kind !== "primitive" || (b.name !== "money" && b.name !== "long")) return undefined;
  return b.name === "money" && isNumberSized(sizeOf(b)) ? undefined : b.name;
}

/** A field whose stored value is answered as it was sent. */
function isPlain(t: TypeIR | undefined): boolean {
  const b = t && bare(t);
  if (b?.kind === "enum") return true;
  return (
    b?.kind === "primitive" &&
    ["string", "int", "long", "decimal", "money", "bool", "date", "datetime"].includes(b.name)
  );
}

/** The texts that tell `value` in an answer: the run's own strings in it, else
 *  the value as JSON. */
function tellingTexts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  const own = leaves(value).filter((v) => typeof v === "string" && isMarker(v));
  return own.length > 0 ? (own as string[]) : [JSON.stringify(value)];
}

/** `check` with field `field`'s value `now` where it asks for its value `old`. */
function withValue(check: Check, field: string, old: unknown, now: unknown): Check {
  switch (check.kind) {
    case "json":
    case "jsonNot": {
      const about = check.pointer === `/${field}` || check.pointer === `/${field}/value`;
      return about && check.value === old ? { ...check, value: now } : check;
    }
    case "absent":
    case "present":
      return typeof now === "string" && isMarker(now)
        ? { ...check, values: check.values.map((v) => (v === old ? now : v)) }
        : { ...check, values: check.values.filter((v) => v !== old || v === now) };
    default:
      return check;
  }
}

function isText(t: TypeIR | undefined): boolean {
  const b = t && bare(t);
  return b?.kind === "primitive" && b.name === "string";
}

function leaves(v: unknown): unknown[] {
  return v !== null && typeof v === "object" ? Object.values(v).flatMap(leaves) : [v];
}

/** `body` with its money amounts and `long`s as numbers, the way a rule compares them. */
function amounts(body: Json, types: ReadonlyMap<string, TypeIR>): Json {
  return Object.fromEntries(
    Object.entries(body).map(([k, v]) => [
      k,
      textNumber(types.get(k)) && typeof v === "string" ? Number(v) : v,
    ]),
  );
}

const onWire = (v: unknown, t: TypeIR | undefined): unknown =>
  textNumber(t) && typeof v === "number" ? String(v) : v;

function nonNull(doc: OpenApiDoc, raw: unknown): Json | undefined {
  const s = resolveSchema(doc, raw);
  const variants = (s?.oneOf ?? s?.anyOf) as Json[] | undefined;
  const some = variants?.map((v) => resolveSchema(doc, v)).find((v) => v?.type !== "null");
  return some ?? s;
}

function defaultClaim(f: { type: TypeIR; optional: boolean }): unknown {
  if (f.optional) return null;
  const t = bare(f.type);
  if (t.kind === "array") return [];
  if (t.kind === "id" || (t.kind === "primitive" && t.name === "guid")) return "{{uuid}}";
  if (t.kind === "primitive") {
    if (t.name === "bool") return false;
    if (t.name === "int" || t.name === "long" || t.name === "decimal") return 0;
  }
  return "probe";
}

/** A value of `schema`'s type: a run-unique marker for a string, so a leak of
 *  the row is recognisable in any answer. */
function sampleValue(doc: OpenApiDoc, raw: Json, marker: string): unknown {
  const s = resolveSchema(doc, raw);
  if (!s) return undefined;
  const variants = (s.oneOf ?? s.anyOf) as Json[] | undefined;
  if (variants && variants.length > 0) {
    const nonNull = variants.find((v) => resolveSchema(doc, v)?.type !== "null");
    return nonNull ? sampleValue(doc, nonNull, marker) : null;
  }
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
  const type = Array.isArray(s.type) ? (s.type as string[]).find((t) => t !== "null") : s.type;
  switch (type) {
    case "string":
      if (s.format === "uuid") return undefined;
      if (s.format === "date-time") return "2026-01-01T00:00:00.000Z";
      if (s.format === "date") return "2026-01-01";
      if (s.format === "int64") return "1";
      if (s.format === "email")
        return `probe+${marker.replace(/[^a-z0-9]/gi, "")}{{run}}@example.com`;
      if (typeof s.pattern === "string") return undefined;
      return `${marker}-{{run}}`;
    case "integer":
      return 1;
    case "number":
      return 1;
    case "boolean":
      return true;
    case "array":
      return [];
    case "object": {
      const out: Json = {};
      const props = (s.properties ?? {}) as Record<string, Json>;
      for (const k of (s.required ?? []) as string[]) {
        const v = sampleValue(doc, props[k] ?? {}, `${marker}-${k}`);
        if (v === undefined) return undefined;
        out[k] = v;
      }
      return out;
    }
    default:
      return undefined;
  }
}

/** How often a pattern's open quantifiers are repeated: a text long enough to
 *  tell, then shorter and longer ones for a rule on the length too. */
const PATTERN_REPEATS = [8, 4, 2, 1, 0, 16, 32, 64];

/** The most repeats of a pattern a rule on the length asks for. */
const LONGEST_LIKE = 1_000;

/** The longest text a probe sends to break a length rule. */
const LONGEST_TEXT = 100_000;

/** Candidates for a field an invariant reads: texts around the lengths a rule
 *  compares it with, or for a number the literals around it
 *  and a spread of values, inside the schema's bounds. */
function fieldCandidates(
  doc: OpenApiDoc,
  raw: Json,
  exprs: readonly ExprIR[],
  field: string,
  current: unknown,
): unknown[] {
  const s = resolveSchema(doc, raw) ?? {};
  const type = Array.isArray(s.type) ? (s.type as string[]).find((t) => t !== "null") : s.type;
  const lengths = exprs.flatMap((e) => lengthsRead(e).get(field) ?? []);
  const patterns = exprs.flatMap((e) => patternsRead(e).get(field) ?? []);
  const measured = exprs.some((e) => lengthsRead(e).has(field));
  if (type === "string" && !s.format && (measured || patterns.length > 0)) {
    const salt = (typeof current === "string" && current.replace(/\{\{.*?\}\}/g, "")) || field;
    const near = lengths.flatMap((n) => [n, n - 1, n + 1]).filter((n) => n >= 0);
    // A pattern may take one text of a length and not the next, so a field that
    // is held to one is sent texts of its patterns alone, and "!" to break them.
    const texts =
      patterns.length > 0
        ? [
            ...patterns.flatMap((p) =>
              [...PATTERN_REPEATS, ...near.filter((n) => n <= LONGEST_LIKE)].flatMap(
                (n) => runTextLike(p, n, salt) ?? [],
              ),
            ),
            "",
            "!",
          ]
        : [24, ...near.filter((n) => n <= LONGEST_TEXT), 0].map((n) => runText(n, salt));
    return dedupe([
      ...texts,
      ...exprs.flatMap((e) => mentionedLiterals(e).byField.get(field) ?? []),
    ]);
  }
  const lits = exprs.flatMap((e) => mentionedLiterals(e).byField.get(field) ?? []);
  if (type === "integer" || type === "number") {
    const nums = lits.filter((l): l is number => typeof l === "number");
    const out = [
      current,
      ...nums.flatMap((n) => [n, n + 1, n - 1, n + 10, n - 10]),
      1,
      0,
      10,
      100,
      -1,
      -100,
    ];
    const min = typeof s.minimum === "number" ? s.minimum : -Infinity;
    const max = typeof s.maximum === "number" ? s.maximum : Infinity;
    return dedupe(out.filter((v) => typeof v === "number" && v >= min && v <= max));
  }
  if (s.format === "date") return [current, "2026-01-02", "2025-12-31"];
  if (s.format === "date-time") {
    return [current, "2026-01-02T00:00:00.000Z", "2025-12-31T00:00:00.000Z"];
  }
  if (type === "string") return dedupe([current, ...lits, "", "x"]);
  if (type === "boolean") return [current, true, false];
  return [current];
}
