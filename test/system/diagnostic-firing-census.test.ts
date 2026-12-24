// Gate for D-REPO-VERBS, D-STORAGE-SPLIT (docs/decisions).
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type ToolkitOptions, validate } from "../../src/api/index.js";
import { codeOfMessageKey, DIAGNOSTIC_MESSAGES } from "../../src/diagnostics/messages.js";
import { fsDesignPackInspector } from "../../src/generator/_packs/loader-fs.js";
import { TABLE_FILTER_FRAMEWORKS } from "../../src/ir/validate/checks/ui-collection-display-checks.js";
import { VALUE_MENUS } from "../../src/language/validators/value-menus.js";
import { FLUTTER_UNRENDERED_PRIMITIVES } from "../../src/util/flutter-deferred-primitives.js";
import { expectReach } from "../_helpers/census-reach.js";
import { withPlurals } from "../_helpers/plurals.js";
import { designClauseFor } from "../fixtures/corpus/backends.js";
import { COVERED_ELSEWHERE, UNCOVERED } from "./diagnostic-firing-census.data.js";

// ---------------------------------------------------------------------------
// Diagnostic FIRING census (M-T9.33).
//
// `diagnostic-catalog.test.ts` gates the catalogue's WORDING — no inline
// literals, key⇒code agreement, no orphaned entries.  What nothing gated is
// whether a `loom.*` gate is ever REACHED.  A check can be refactored into
// unreachability with that test, the layering test, and 16,000 others all
// green, and the repo has already found four such arms by hand
// (`workflow-checks.ts`, M-T9.19) — plus one documented-covered claim that was
// simply false (`loom.workflow-emit-unknown-field`, cited to a test file that
// no longer exists).
//
// WHY THIS SHAPE, AND NOT A GREP.  Both static censuses were measured against
// the dynamic one on 2026-08-13 and both are wrong, in both directions
// (`https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/audits/test-coverage-audit-2026-08-13.md` §3.1):
//
//   code named nowhere under test/                         131 "uncovered"
//   …and no ≥14-char fragment of its message either        111 "uncovered"
//   never CONSTRUCTED during a full instrumented run        49  uncovered
//
// It over-reports because the suite's real coverage style includes split
// message assertions (`e.includes("self-hosted") && e.includes("issuer")`
// covers all five `auth.ts` codes) that no text search can reconstruct; and it
// under-reports because 23 of the 49 never-fired codes ARE named under test/ —
// in a register table that asserts the code is LISTED, or in a comment.
//
// So the gate does not search and does not instrument.  It DRIVES: each fixture
// below is a minimal `.ddd` that must make its code come out of `validate()`.
// That is deterministic, shard-safe (no whole-run state to union), and the
// drain it asks for produces real negative tests rather than a report.
//
// FIVE BUCKETS, and every catalogue code is in exactly one:
//
//   FIRING_FIXTURES   — proven here, by running it.
//   UNREACHABLE_PINS  — cannot fire from source; the reason is the entry.
//   DRIVEN_ELSEWHERE  — reachable, but not from `.ddd`: a named test drives it,
//                       and the pointer is CHECKED (file exists, names the
//                       code).  Added for the macro-authoring trio, which needs
//                       a misbehaving macro rather than a source defect.
//   UNCOVERED         — no proof yet.  Shrink-only.  The drain list.
//   COVERED_ELSEWHERE — raised by some other test per the 2026-08-13 census.
//                       Frozen; a NEW code can never join it.
//
// That last rule is what makes this a ratchet rather than a snapshot: a code
// added tomorrow fails this test until its author either writes a fixture or
// pins it with a reason.  Nobody has to remember to run a sweep.
// ---------------------------------------------------------------------------

/** A minimal system whose only defect is the one under test: a page action
 *  that awaits an `or`-returning operation and discriminates its result — the
 *  position an `or`-union value reaches a variant `match` in. */
const unionMatch = (arms: string) => `
system S {
  subdomain D { context Shop has handlers {
    error NotFound { resource: string }
    error Other { resource: string }
    aggregate Order has crud {
      code: string
      operation confirm(): Order or NotFound { fail NotFound { resource: code } }
    }
  } }
  api ShopApi has routes(of: D)
  ui WebApp {
    api Shop: ShopApi
    page OrderDetail {
      route: "/orders/:id"
      state { message: string = "" }
      action submit() {
        match await Shop.Order.confirm() { ${arms} }
      }
      body: Stack { Button { "Confirm", onClick: submit } }
    }
  }
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  deployable api { platform: node contexts: [Shop] dataSources: [st] serves: ShopApi port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { Shop: api } port: 3001 }
}`;

const uiWith = (clause: string, word: "is" | "has" = "has") => `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  ui WebApp ${word} ${clause} { }
}`;

const repoOnly = (body: string) => `
system S {
  subdomain Sub { context C has handlers {
${body}
  } }
}`;

/** One context `C` holding `body`, bound by a `resource` of `kind` carrying `layout`
 *  (the binding's `shape: { … }` / `inheritanceUsing: { … }` clause). */
const layoutSystem = (body: string, layout?: string, kind = "state") => `
system S {
  subdomain Sub { context C has handlers {
    ${body}
  } }
  storage pg { type: postgres }
  resource cState { for: C, kind: ${kind}, use: pg${layout ? `, ${layout}` : ""} }
}`;

const ES_ACCOUNT = `event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }`;

/** A system with a react ui whose single hand-written page carries `body`.
 *  The page-body gates need a MOUNTED ui (a `deployable` serving the bundle)
 *  and an aggregate with a `money` field to read rows off. */
const uiPage = (body: string) => `
system S {
  subdomain Catalog { context Stock has handlers {
    aggregate Item has crud { sku: string  price: money }
  } }
  api StockApi has routes(of: Catalog)
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  deployable api { platform: node contexts: [Stock] dataSources: [st] serves: StockApi port: 8080 }
  ui WebApp {
    api Catalog: StockApi
    page Browse {
      route: "/browse"
      body: ${body}
    }
  }
  deployable web { platform: web design: mantine targets: api ui: WebApp { Catalog: api } port: 3001 }
}`;

/** A deployable-bearing system — needed by the checks that read the deployment
 *  side (auth wiring, persistence mode) rather than the declaration alone. */
const deployed = (agg: string) => `
system P {
  subdomain D {
    context Orders has handlers {
${agg}
    }
  }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] dataSources: [st] port: 3000  serves: none }
}`;

/** A frontend SPA deployable that declares no `ui:` — the four
 *  `loom.<platform>-deployable-missing-ui` codes differ only in the platform
 *  they name, and stay four codes because the fix-hint registry dispatches on
 *  them per platform (`src/language/fix-hints.ts` → `missingUiFix`). */
const spaMissingUi = (platform: string) => `
system P {
  subdomain D { context Orders has handlers {
    aggregate Order has crud { name: string }
  } }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: node contexts: [Orders] dataSources: [st] port: 3000  serves: none }
  deployable web { platform: ${platform}${designClauseFor(platform)} targets: api port: 3001 }
}`;

/** A system whose SYSTEM-SCOPE members are the defect — the five
 *  name-uniqueness rules and the api → subdomain resolution rule that
 *  `ddd-validator.ts` owns (M-T9.56). */
const systemScope = (members: string): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
${members}
}`;

/** One aggregate whose MEMBERS are the defect, for the `structural.ts` shape
 *  rules (M-T9.56).  `modifiers`
 *  goes on the aggregate itself (`audited`). */
const aggShape = (modifiers: string, members: string): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Thing ${modifiers} {
${members}
    }
  } }
}`;

/** One context plus a relational AND a key-value storage, so the
 *  `datasource.ts` drain (M-T9.56) can state a `resource` whose kind, knob or
 *  storage is the mismatch under test. */
const resourced = (resources: string): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  storage pg { type: postgres }
  storage kv { type: redis }
  ${resources}
}`;

/** Top-level `requirement` declarations (they are Model members, not system
 *  members) over a minimal system, for the `traceability.ts` drain. */
const requirements = (decls: string): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
}
${decls}`;

/** One in-process `test … for <Aggregate>` block holding a single `expect`,
 *  for the matcher-vocabulary half of the `match.ts` drain (M-T9.56). */
const matcherTest = (expectStmt: string): string => `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string  total: int }
    test "matcher" for Thing {
      ${expectStmt}
    }
  } }
}`;

/** One aggregate with a field of every kind the `types.ts` drain (M-T9.56)
 *  type-checks against — a string, an int, a bool and a value object — so each
 *  fixture is the single member whose TYPE is wrong. */
const orderTypes = (member: string): string => `
system P {
  subdomain D { context Orders has handlers {
    valueObject Tag { label: string }
    aggregate Order has crud {
      name: string
      total: int
      flag: bool
      tag: Tag
      ${member}
    }
  } }
}`;

/** A system whose only content is a `theme { … }` block carrying one bad
 *  property — the shape every `theme` rule in the `ui.ts` drain (M-T9.56)
 *  needs, and nothing else. */
const themed = (props: string): string => `
system S {
  theme {
    ${props}
  }
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
}`;

/** A `ui { … }` whose members ARE the defect, over a minimal module + api so
 *  an `api <P>: SubApi` parameter resolves. */
const uiMembers = (members: string): string => `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api SubApi has routes(of: Sub)
  ui WebApp {
    framework: react
    ${members}
  }
}`;

/** One aggregate carrying every shape the `statements.ts` drain (M-T9.56)
 *  needs to reach — a derived field, a collection, a value-object member and
 *  an event to `emit` — so each fixture is one line: the member whose body IS
 *  the defect. */
const orderOps = (members: string): string => `
system P {
  subdomain D { context Orders has handlers {
    valueObject Tag { label: string }
    event Bumped is tenantOwned { by: int  note: string }
    aggregate Order has crud {
      name: string
      total: int
      tags: string[]
      tag: Tag
      derived label: string = name
      ${members}
    }
  } }
}`;

/**
 * The shared base for the `deployable.ts` drain (M-T9.56): one clean backend
 * deployable serving one api over one context, plus whatever extra deployable
 * or knob the fixture is proving.  Everything optional is off by default so
 * each fixture's defect is the ONLY thing wrong with the source.
 *
 *   `ui`               — declare `ui WebApp { … }` (needed by every `ui:` /
 *                        `design:` rule, since those read the mounted ui).
 *   `uiApiParam`       — give `WebApp` an `api Sales: OrdersApi` parameter,
 *                        which is what makes a compose binding required.
 *   `secondContext`    — a second context + its own `resource other`, for the
 *                        "resource's `for:` is not in `contexts:`" rule.
 *   `duplicateResource`— a SECOND `kind: state` resource for `Orders`.
 */
function topology(
  extra: string,
  opts: {
    ui?: boolean;
    uiFramework?: string;
    uiApiParam?: boolean;
    secondContext?: boolean;
    duplicateResource?: boolean;
  } = {},
): string {
  return `
system P {
  subdomain D {
    context Orders has handlers {
      aggregate Order has crud { name: string }
    }${
      opts.secondContext
        ? `
    context Billing has handlers {
      aggregate Invoice has crud { total: int }
    }`
        : ""
    }
  }
  api OrdersApi has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }${
    opts.secondContext ? "\n  resource other { for: Billing, kind: state, use: pg }" : ""
  }${opts.duplicateResource ? "\n  resource st2 { for: Orders, kind: state, use: pg }" : ""}${
    opts.ui
      ? `
  ui WebApp {
    framework: ${opts.uiFramework ?? "react"}
${opts.uiApiParam ? "    api Sales: OrdersApi\n" : ""}    page Home { route: "/"  body: Stack { Text { "hi" } } }
  }`
      : ""
  }
  deployable api { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
${extra}
}`;
}

/**
 * code → the `.ddd` source that must raise it.
 *
 * A fixture asserts ONE code.  It may legitimately raise others (an
 * `index-suggestion` hint, a second error the same defect implies); the
 * assertion is containment, not equality, because pinning the full diagnostic
 * set would turn every unrelated validator change into a failure here.
 */
/** A ui-bearing system: the page-identity checks read the UI declaration AND
 *  the react deployable that serves it, so neither half can be dropped.  The
 *  `with` clause matters too — both collision codes fire when an AUTHORED page
 *  lands on a slot/path the SCAFFOLD also fills, so the fixture needs both. */
const uiPages = (withClause: string, uiBody: string) => `
system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order { code: string  derived display: string = code }
    workflow ship {
      create(code: string) { precondition code.length > 0 }
    }
  } }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ui WebApp${withClause} {
    api Sales: SalesApi
${uiBody}
  }
  deployable api { platform: node, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 8080 }
  deployable web { platform: web design: mantine, targets: api, ui: WebApp { Sales: api }, port: 3001 }
}`;

/** The same shape, hosted by an ELIXIR deployable that also serves the ui — the
 *  phoenixLiveView frontend, whose component HOISTING the two collision gates
 *  describe. */
const heexUi = (uiBody: string) => `
system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order { code: string  derived display: string = code }
  } }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ui WebApp {
    api Sales: SalesApi
${uiBody}
  }
  deployable api { platform: elixir design: coreComponents, contexts: [Orders], dataSources: [st], serves: SalesApi, ui: WebApp { Sales: api }, port: 4000 }
}`;

/** A flutter-hosted ui — the self-hosting frontend whose Riverpod action-body
 *  emitter the two `loom.flutter-action-body-unsupported` arms describe. */
const flutterUi = (uiBody: string) => `
system S {
  api A has routes(of: D)
  subdomain D { context C has handlers {
    error Rejected { reason: string }
    aggregate Order {
      code: string
      operation confirm(): Order or Rejected { code := "c" }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui App {
    framework: flutter
    api Shop: A
${uiBody}
  }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 8080 }
  deployable app { platform: flutter, targets: api, ui: App { Shop: api }, port: 3006 }
}`;

/** The `toThrow(<kind>)` probe (audit F11 / design M-T5.36 § 2a): one operation
 *  carrying BOTH a `precondition` and a guarded collection `invariant`, with
 *  the assertion spliced into whichever tier the fixture is about. */
function throwKindProbe(opts: {
  unitBody?: string;
  contextTest?: string;
  e2eTest?: string;
  precondMessage?: string;
}): string {
  return `
system Probe {
  subdomain Ops {
    context Work has handlers {
      enum WorkStatus { Draft, InProgress, Completed }

      aggregate WorkOrder {
        reference: string
        status: WorkStatus = Draft
        contains tasks: Task[]
        entity Task { label: string }

        invariant tasks.count > 0 when status == Completed

        create(reference: string, status: WorkStatus) { }

        operation complete() {
          precondition status == InProgress${opts.precondMessage ?? ""}
          status := Completed
        }
${
  opts.unitBody
    ? `
        test "probe" {
          let wo = WorkOrder.create(reference: "WO-1", status: Draft)
${opts.unitBody}
        }`
    : ""
}
      }

${
  opts.contextTest
    ? `
      test "integration" {
        let wo = WorkOrder.create(reference: "WO-1", status: Draft)
${opts.contextTest}
      }`
    : ""
}
    }
  }
${
  opts.e2eTest
    ? `
  test e2e "wire" against d {
    let wo = api.workOrders.create({ reference: "WO-1", status: Draft })
${opts.e2eTest}
  }`
    : ""
}

  api WorkApi has routes(of: Ops)
  storage primary { type: postgres }
  resource workState { for: Work, kind: state, use: primary }

  deployable d {
    platform: node
    contexts: [Work]
    dataSources: [workState]
    serves: WorkApi
    port: 4000
  }
}`;
}

/** A bank context whose `workflow` members are the defect under test — the
 *  `create(…): T { … return x }` pairing rules (`loom.workflow-return-*`). */
const workflowResult = (members: string, header = "") => `
system S {
  subdomain D { context Bank has handlers {
    aggregate Account has crud { number: string  balance: int }
    event Opened is tenantOwned { account: Account id }
    workflow w${header} {
      ${members}
    }
  } }
}`;

/** What a fixture needs from the HOST beyond its source — the toolkit parses in
 *  memory and reads no disk, so a check that inspects a file the model names
 *  fires only when the host hands phase ⑦ a reader, exactly as the CLI does. */
const FIXTURE_HOST_OPTIONS: Record<string, ToolkitOptions> = {
  "loom.design-pack-invalid": {
    designPacks: fsDesignPackInspector(dirname(fileURLToPath(import.meta.url))),
  },
};

/** A deployed, auth-required system with a `user` block, for the `as { … }`
 *  test-principal gates: `ctxTest` lands in the context, `e2e` / `extra` at
 *  system scope. */
const principalSys = (opts: {
  user?: string;
  ctxTest?: string;
  e2e?: string;
  extra?: string;
}): string => `
system P {
${opts.user ?? "  user { id: guid  role: string  level: int  nick: string? }"}
${opts.extra ?? ""}
  subdomain D { context C has handlers {
    aggregate Note has crud { text: string }
${opts.ctxTest ?? ""}
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required tenant: user.tenantId }
${opts.e2e ?? ""}
}`;

/** Two contexts: `Ordering`'s workflow `Place` sends `body` from its create;
 *  `Billing` is hosted by the same deployable, or by its own when `remote`. */
const sendModel = (body: string, remote = false, header = ""): string => `
system S {
  subdomain M {
    context Ordering has handlers {
      command Reserve { qty: int }
      command Release { qty: int }
      command Audit { qty: int }
      error OutOfStock { left: int }
      payload Reserved { left: int }
      commandHandler ReserveHandler(cmd: Reserve): Reserved or OutOfStock {
        return Reserved { left: cmd.qty }
      }
      commandHandler ReleaseHandler(cmd: Release) { }
      commandHandler AuditOne(cmd: Audit) { }
      commandHandler AuditTwo(cmd: Audit) { }
      workflow Place${header} {
        n: int
        create(qty: int) {
          ${body}
        }
      }
    }
    context Billing has handlers {
      command Charge { amount: int }
      commandHandler ChargeHandler(cmd: Charge) { }
    }
  }
  storage pg { type: postgres }
  resource os { for: Ordering, kind: state, use: pg }
  resource bs { for: Billing, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ordering${remote ? "" : ", Billing"}], dataSources: [os${remote ? "" : ", bs"}], port: 3000, serves: none }
  ${remote ? "deployable billing { platform: node, contexts: [Billing], dataSources: [bs], port: 3001, serves: none }" : ""}
}`;

/** A tenant system whose deployable and tests are the knobs of the `tenant:` /
 *  `in { tenant }` firing arms.  The registry's seed row names the tenant `acme`. */
const tenantSourceSys = (opts: {
  tenancy?: boolean;
  deployable?: string;
  extra?: string;
  ctxTest?: string;
  e2e?: string;
  web?: string;
}): string => `
system T {
  user { id: string  tenantId: string }
  subdomain D { ${opts.tenancy === false ? "" : "tenancy using Org "}context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Note is tenantOwned has crud { text: string }
    seed default raw { Org acme { id: "00000000-0000-4000-8000-0000000000a1", name: "Acme" } }
    policy { write Org requires currentUser.tenantId == "root" }
${opts.ctxTest ?? ""}
  } }
${opts.extra ?? ""}
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ${opts.deployable ?? 'deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required tenant: header "x-tenant" }'}
${opts.web ?? ""}
${opts.e2e ?? ""}
}`;

/** A system with a `Clinic` and a `Lab` tenancy and a shared context, each part
 *  open to one planted mistake. */
function severalTenancies(
  o: {
    clinicEntry?: string;
    clinicHosts?: string;
    labRegistry?: string;
    labJoin?: string;
    labHosts?: string;
    labClaim?: string;
    lab?: string;
    geo?: string;
    system?: string;
  } = {},
): string {
  const lab = o.labRegistry ?? "Lab";
  return `
system S {
  user { id: string  clinicId: string  labId: string  permissions: string[] }
  subdomain Clinics {
    permissions { manage }
    tenancy using Clinic${o.clinicEntry ?? ""}
    context ClinicDir has handlers { aggregate Clinic has crud { name: string } }
    context Visits has handlers, multitenancy(Clinic) { aggregate Visit has crud { patient: string } }
  }
  subdomain Labs {
    tenancy using ${lab}
    context LabDir has handlers { aggregate ${lab} has crud { name: string } }
    context Samples has handlers, ${o.labJoin ?? "multitenancy(Lab)"} { aggregate Sample has crud { code: string } ${o.lab ?? ""} }
  }
  subdomain Reference { context Geo has handlers { aggregate Country has crud { code: string } ${o.geo ?? ""} } }
  storage pg { type: postgres }
  resource cd { for: ClinicDir, kind: state, use: pg }
  resource vs { for: Visits, kind: state, use: pg }
  resource ld { for: LabDir, kind: state, use: pg }
  resource ss { for: Samples, kind: state, use: pg }
  resource gs { for: Geo, kind: state, use: pg }
  deployable clinics { platform: node  contexts: [ClinicDir${o.clinicHosts ?? ", Visits"}]  dataSources: [cd${o.clinicHosts === undefined ? ", vs" : ""}]  serves: none  port: 4000  auth: required  tenant: user.clinicId }
  deployable labs { platform: node  contexts: [LabDir, Samples${o.labHosts ?? ""}]  dataSources: [ld, ss${o.labHosts ? ", vs" : ""}]  serves: none  port: 4001  auth: required  tenant: user.${o.labClaim ?? "labId"} }
  deployable reference { platform: node  contexts: [Geo]  dataSources: [gs]  serves: none  port: 4002  auth: required }
  ${o.system ?? ""}
}`;
}

// A ui placing `OrgSwitch`, for its three codes.
const orgSwitchSystem = (switcher: string, tenant: string, extra = "") => `
system S {
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  roles { admin grants [membersManage] }
  subdomain Core {
    tenancy using Org { membership using Member(manage: membersManage, founderRole: admin) }
    permissions { membersManage, found }
    sensitivity { pii }
    context People has handlers {
      aggregate Org has crud { name: string }
      aggregate Member is tenantOwned { }
      policy { write Org requires currentUser.permissions.contains(permissions.found) }
    }
  }
  api PeopleApi has routes(of: Core) { route GET "/orgs/search" send People.SearchOrgs }
  ${extra}
  storage primary { type: postgres }
  resource state { for: People, kind: state, use: primary }
  ui Web { page Home { route: "/" body: Stack { ${switcher} } } }
  deployable d {
    platform: node, contexts: [People], dataSources: [state], serves: PeopleApi, port: 4000
    auth: required
    tenant: ${tenant}
  }
  deployable w { platform: web, design: shadcn, targets: d, ui: Web, port: 3001, auth: ui }
}
language Domain {
  term Org { plural: Orgs }
  term Member { plural: Members }
  term MemberErasure { plural: MemberErasures }
  term MemberEraseEverywhere { plural: MemberEraseEverywheres }
  term MemberFounding { plural: MemberFoundings }
}
`;
const ORG_SWITCH = "OrgSwitch { mine: PeopleApi.myMemberships, others: PeopleApi.searchOrgs }";

const FIRING_FIXTURES: Record<string, string> = {
  // `toBeAbsent()` rewrites onto the receiver (`"<key>" in <obj>`), so it needs
  // a FIELD READ to name a key.  A bare let-bound name supplies none — and in
  // the e2e tier, which is the only one where the matcher is legal at all.
  "loom.absent-receiver-invalid": throwKindProbe({
    e2eTest: `    expect(wo).toBeAbsent()`,
  }),

  // An abstract inheritance base owning its own `contains`.  The part's table
  // would have no reader and no writer — the base has no repository and the
  // concretes do not inherit its parts.  This was a `persistence: mikroorm`-only
  // reject until the shape was generated on every other target and the output
  // read: silently dropped on drizzle / efcore / python / java, a dead FK'd
  // table on dapper, and a 500-producing half-emission on elixir (schema +
  // `has_many` + a serializing controller, no migration, no preload).
  "loom.abstract-aggregate-contains": repoOnly(`    abstract aggregate Party {
      name: string
      contains addresses: Address[]
      entity Address { street: string }
    }
    aggregate Customer extends Party has crud { creditLimit: int }
   `),
  // `is accessRecord` written by hand: the access record is the built-in `AccessRecord`.
  "loom.access-record-builtin": `
system S {
  roles { support }
  user { id: guid  tenantId: string  role: string }
  subdomain M { tenancy using Org context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Record is tenantOwned, accessRecord { }
    policy { allow on Org when currentUser.role == support  write Org requires true }
  } }
}`,
  // `signOut()` on a frontend whose deployable declares no `auth: ui`: no session to end.
  "loom.action-sign-out": `
system S {
  subdomain M { context C has handlers { aggregate Order has crud { name: string } } }
  api A has routes(of: M)
  ui Web {
    framework: react
    api C: A
    page Home { route: "/" body: "out"
      action leave() { signOut() } }
  }
  storage primary { type: postgres }
  resource st { for: C, kind: state, use: primary }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web { C: api }, port: 3001 }
}`,
  // An adapter bound by a deployable that does not host its port's context.
  "loom.adapter-port-not-hosted": `
system S {
  subdomain D {
    context Billing has handlers {
      aggregate Invoice has crud { email: string }
      port Gateway { read quote(amount: int): int }
    }
    context Shop has handlers { aggregate Order has crud { code: string } }
  }
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  adapter Fake for Billing.Gateway
  deployable d { platform: node, contexts: [Shop], dataSources: [st], adapters: [Fake], port: 4000 }
}`,
  // An adapter setting an environment variable cannot carry.
  "loom.adapter-setting-type": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    port Gateway { read quote(amount: int): int }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  adapter Fake(limits: int[]) for Billing.Gateway
  deployable d { platform: node, contexts: [Billing], dataSources: [st], adapters: [Fake], serves: A, port: 4000 }
}`,
  // An adapter whose `use:` storage is not a restApi.
  "loom.adapter-use-not-rest": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    port Gateway { read quote(amount: int): int }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  adapter Fake for Billing.Gateway { use: pg }
  deployable d { platform: node, contexts: [Billing], dataSources: [st], adapters: [Fake], serves: A, port: 4000 }
}`,
  // F-114.  An aggregate with no `create`, no `has crud`, nothing that
  // builds one and no seed row: `POST /policies` is 405 and the table can only
  // ever be empty.  The `Claim` beside it is the control — it carries
  // `has crud`, so exactly one of the two is flagged.
  "loom.aggregate-not-constructible": repoOnly(`    aggregate Claim has crud { reference: string }
    aggregate Policy { code: string }
   `),
  // Two enums in one context declaring the same member, and a bare use with no
  // expected type to resolve it — an untyped `let`.  First-wins would silently
  // pick `OrderStatus` and lower a comparison between two different enums
  // (F-022); the refusal is the honest answer.  The typed sites in the same
  // aggregate stay silent, which is what makes this the ambiguous one.
  "loom.ambiguous-enum-value": `
system EnumAmbiguity {
  subdomain S { context Billing {
    enum OrderStatus   { Draft, Confirmed }
    enum InvoiceStatus { Draft, Issued, Paid }
    aggregate Invoice has crud {
      status: InvoiceStatus = Draft
      label: string
      operation touch() { let x = Draft  label := "x" }
    }
  } }
}`,
  // An event reactor calls an api whose server requires auth: it has no
  // caller credential to forward.
  "loom.anonymous-route-tenant-data": `
system S {
  user { id: string  tenantId: string }
  subdomain M { tenancy using Org context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Note is tenantOwned has crud { text: string }
    policy { read Note requires true  read Org requires true }
    policy { write Org requires currentUser.isSystem }
  } }
  api A has routes(of: M)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 auth: required tenant: user.tenantId }
}`,
  // A page's call on an api operation: an argument that fills no parameter,
  // an unknown operation, and an api the page's backend does not serve.
  "loom.api-call-argument": `
system S {
  subdomain Notes { context NotesCtx has handlers {
    aggregate Note has crud { title: string }
  } }
  subdomain Tasks { context TasksCtx has handlers {
    aggregate Task has crud { name: string }
  } }
  api NotesApi has routes(of: Notes)
  api TasksApi has routes(of: Tasks)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  resource tasksState { for: TasksCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [notesState], serves: NotesApi, port: 3000 }
  deployable tasksApi { platform: node, contexts: [TasksCtx], dataSources: [tasksState], serves: TasksApi, port: 3002 }
  ui Web { page Board { route: "/board"
    action go() { match await NotesApi.createNote(title: "x", colour: "r") { } }
    body: Stack { Button { "Go", onClick: go } } } }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`,
  "loom.api-call-principal-unsupported": `
system S {
  user { id: string  tenantId: string }
  subdomain Net { context Orgs has handlers { aggregate Org has crud { name: string } } }
  subdomain Shop { context Sales has handlers {
    aggregate Sale has crud { label: string }
    event Poked is tenantOwned { org: Org id, at: datetime }
    workflow onPoke { org: Org id  create(p: Poked) by p.org { let o = orgs.getOrgById(p.org) } } } }
  api NetApi has routes(of: Net)
  api ShopApi has routes(of: Shop)
  storage pg { type: postgres }
  resource orgState { for: Orgs, kind: state, use: pg }
  resource saleState { for: Sales, kind: state, use: pg }
  resource orgs { for: Sales, kind: api, use: NetApi }
  deployable netSvc { platform: python contexts: [Orgs] dataSources: [orgState] serves: NetApi auth: required port: 3000 }
  deployable shopSvc { platform: node contexts: [Sales] dataSources: [saleState, orgs] serves: ShopApi auth: required port: 3001 }
}`,
  // An api with no `from`, no `with` macro and no `route` serves nothing.
  "loom.api-call-unknown-operation": `
system S {
  subdomain Notes { context NotesCtx has handlers {
    aggregate Note has crud { title: string }
  } }
  subdomain Tasks { context TasksCtx has handlers {
    aggregate Task has crud { name: string }
  } }
  api NotesApi has routes(of: Notes)
  api TasksApi has routes(of: Tasks)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  resource tasksState { for: TasksCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [notesState], serves: NotesApi, port: 3000 }
  deployable tasksApi { platform: node, contexts: [TasksCtx], dataSources: [tasksState], serves: TasksApi, port: 3002 }
  ui Web { page Board { route: "/board"
    action go() { match await NotesApi.createNot(title: "x") { } }
    body: Stack { Button { "Go", onClick: go } } } }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`,
  "loom.api-call-unmatched": `
system S {
  subdomain Notes { context NotesCtx has handlers {
    aggregate Note has crud { title: string }
  } }
  api NotesApi has routes(of: Notes)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [notesState], serves: NotesApi, port: 3000 }
  ui Web { page Board { route: "/board"
    action go() { NotesApi.createNote(title: "x") }
    body: Stack { Button { "Go", onClick: go } } } }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`,
  "loom.api-call-unrouted-probe": `
system S {
  subdomain Notes { context NotesCtx has handlers {
    aggregate Note has crud { title: string }
    repository Notes for Note { }
  } }
  api NotesApi has routes(of: Notes)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [notesState], serves: NotesApi, port: 3000 }
  ui Web { page Board { route: "/board"
    state { blocked: bool = true }
    action go() { blocked := !(can NotesApi.createNote("x")) }
    body: Stack { Button { "Go", onClick: go } } } }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`,
  "loom.api-call-unserved": `
system S {
  subdomain Notes { context NotesCtx has handlers {
    aggregate Note has crud { title: string }
  } }
  subdomain Tasks { context TasksCtx has handlers {
    aggregate Task has crud { name: string }
  } }
  api NotesApi has routes(of: Notes)
  api TasksApi has routes(of: Tasks)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  resource tasksState { for: TasksCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [notesState], serves: NotesApi, port: 3000 }
  deployable tasksApi { platform: node, contexts: [TasksCtx], dataSources: [tasksState], serves: TasksApi, port: 3002 }
  ui Web { page Board { route: "/board"
    action go() { match await TasksApi.createTask(name: "x") { } }
    body: Stack { Button { "Go", onClick: go } } } }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`,
  "loom.api-from-removed": systemScope("  api Ghost from Nowhere"),
  "loom.api-no-surface": systemScope("  api Floating"),
  // A `httpStatus` line on a sent command record may only declare 201.
  "loom.api-status-command-code": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    command Rename { id: P id  name: string }
    commandHandler RenameHandler(cmd: Rename) { let p = P.get(cmd.id) }
  } }
  api A has routes(of: M) {
    httpStatus Rename -> 202
    route POST "/ps/{id}/rename" send C.Rename
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  // A `httpStatus` line naming neither an error nor a sent command record.
  "loom.api-status-unknown": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
  } }
  api A has routes(of: M) {
    httpStatus Nothing -> 418
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  // A second api the base's only backend never lists in `serves:` (#29).
  "loom.api-unserved": topology("api OrphanApi has routes(of: D)"),

  // A Loom-authored write (an operation that changes the row, a destroy, a
  // `<Repo>.remove`) of an aggregate whose save precondition refuses it always.
  "loom.api-use-not-a-call": `
system S {
  subdomain Notes { context NotesCtx has handlers {
    aggregate Note has crud { title: string }
  } }
  api NotesApi has routes(of: Notes)
  ui Web { page Board { route: "/board"
    use notes = NotesApi
    body: Stack { Text { "x" } } } }
}
`,
  "loom.append-only-write": repoOnly(`    aggregate Ledger is appendOnly {
      note: string
      create(note: string) { }
      operation amend() { note := "x" }
    }
   `),
  // An applier body is a pure fold; a CALL statement in one is the impurity.
  // (Raises several event-sourcing codes together — the assertion is
  // containment, so a fixture may legitimately trip more than its own.)
  "loom.applier-impure-call": repoOnly(`    event Opened is tenantOwned { account: Account id }
    aggregate Account persistedAs: eventLog {
      owner: string
      operation touch() { owner := "x" }
      create open(owner: string) { emit Opened { account: id } }
      apply(e: Opened) { touch() }
    }
   `),
  // An `emit` in a CONTEXT integration test: no backend's integration-test
  // renderer has an arm for it, and before #3133 every one crashed generate.
  // A `return` in an applier: a fold yields nothing, and the Phoenix fold
  // renderer has no arm for it (it crashed generate before the gate).
  "loom.applier-stmt-invalid": `
system Ledger {
  subdomain Core { context Accounts has handlers {
    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) {
        owner := e.owner
        return owner
      }
    }
  } }
}`,
  "loom.assign-through-local-unsupported": orderOps(
    'operation p() { let t = tag\n t.label := "x" }',
  ),
  "loom.assign-to-derived": orderOps('operation p() { label := "x" }'),
  "loom.assign-to-local": orderOps("operation p(n: int) { n := 2 }"),
  "loom.assign-type-mismatch": orderOps("operation p() { name := 1 }"),

  // The TARGET-AGNOSTIC `match await` subject gate (audit F66).  The fixture is
  // deliberately a REACT deployable: the whole point of the promotion is that
  // this model used to report `0 error(s), 0 warning(s)` there and emit
  // `await Promise.reject(new Error("no remote op for variant-match"))`, while
  // the identical model was refused on Feliz.  A plain `string` state field is
  // the subject — no frontend can resolve it to an aggregate instance op.
  "loom.async-effect-subject-unsupported": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Order { code: string  operation place() { code := "x" } }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    api C: Api
    page OrderDetail {
      route: "/orders/:id"
      state { message: string = "" }
      action submit() {
        match await message {
          Order o => { message := o.code }
        }
      }
      body: Stack { Button { "Place", onClick: submit } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // A criterion over the audit store that compares the stored actor.
  "loom.audit-actor-compared": `
system S {
  user { id: string }
  subdomain Sub { context C has handlers {
    aggregate Order is changeAudited has crud { code: string }
    criterion By(who: json) of AuditEntry = actor == who
  } }
  api A has routes(of: Sub)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 auth: required }
}`,
  // `AuditEntry` written as a stored field — it stands only as a queryHandler
  // `AuditEntry[]` return.
  "loom.audit-entry-position":
    repoOnly(`    aggregate Order has crud { code: string  trail: AuditEntry[] }
   `),
  // `auth: required` + a `user { … }` block with no `auth { oidc }`: the
  // generated verifier is the dev stub (on only under DEV_AUTH=1, header-
  // forgeable) — a development login, which the warning says.
  "loom.auth-dev-login-only": `
system S {
  user { id: string  role: string }
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000 auth: required   serves: none
}
}`,

  // An `oidc { … }` block with no `audience:` — the verifier then validates
  // signature / iss / exp and accepts ANY token that issuer minted, for any of
  // its clients.  Warning, not error: single-client deployments are legitimate
  // and every backend can still be switched on with OIDC_AUDIENCE at deploy
  // time.  What was not legitimate is the silence (CR1-b / P0-4).
  "loom.auth-oidc-no-audience": `
system S {
  user { id: string }
  auth { oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
}`,
  "loom.auth-ui-missing": `
system P {
  user { id: string }
  subdomain D { context Orders { aggregate Order { total: int } } }
  ui W { }
  deployable api { platform: node contexts: [Orders] auth: required port: 3000 serves: none }
  deployable web { platform: web design: mantine targets: api ui: W port: 3001 }
}`,
  "loom.bare-statement-invalid": orderOps("operation p() { name }"),
  // A property block's clauses come in any order; a repeated or absent one is
  // reported, and a block mixing commas with none is warned.
  "loom.block-comma-mixed": 'system S { theme { a: "x", b: "y" c: "z" } }',
  "loom.block-key-duplicate": "system S { storage pg { type: postgres, type: postgres } }",
  "loom.block-key-missing": "system S { storage pg { } }",

  // V8 — a `Button { icon: }` name the builtin registry lacks.
  "loom.builtin-position": repoOnly(`    aggregate Order has crud { code: string }
    event Placed is tenantOwned { order: Order id }
    channel L { carries: Placed  delivery: queue  retention: work }
    event Bad is tenantOwned { letter: DeadLetter id }`),
  "loom.builtin-readonly": repoOnly(`    aggregate Order has crud { code: string }
    event Placed is tenantOwned { order: Order id }
    channel L { carries: Placed  delivery: queue  retention: work }
    command Make { code: string }
    commandHandler Make(cmd: Make) {
      let d = DeadLetter.create()
    }`),
  "loom.button-icon-unknown": uiPage(`Button { "Delete", icon: "trash" }`),
  // A `bytes` with no maximum: the size is part of the type.
  "loom.bytes-max": `
system S {
  subdomain M { context C has handlers {
    command Upload { blob: bytes }
    commandHandler OnUpload(cmd: Upload) requires true { }
  } }
}`,
  // A `bytes` stored on an aggregate: it stands only on a request record.
  "loom.bytes-position": orderTypes("blob: bytes(max: 16)"),
  // A `bytes` on a payload record that is not a command or query.
  "loom.bytes-record": `
system S {
  subdomain M { context C has handlers {
    response Got { blob: bytes(max: 8) }
  } }
}`,
  // Two processes, two maps: a write in one evicts nothing in the other.
  "loom.cache-in-memory-shared": `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { label: string }
  } }
  api A has routes(of: D)
  storage primary { type: postgres }
  storage hot { type: inMemory }
  resource cState { for: C, kind: state, use: primary }
  resource cCache { for: C, kind: cache, use: hot }
  deployable api { platform: node, contexts: [C], dataSources: [cState, cCache], serves: A, port: 3000 }
  deployable api2 { platform: java, contexts: [C], dataSources: [cState, cCache], serves: A, port: 3001 }
}
`,
  // An \`exists\` row rule makes the read depend on another row, so the cache
  // resource leaves the aggregate's by-id read to the database.
  "loom.cache-read-uncached": `
system S {
  user { id: string  tenantId: string }
  subdomain D { tenancy using Org context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Share is tenantOwned has crud { grantee: string }
    aggregate Doc is tenantOwned has crud { title: string }
    policy {
      allow on Doc as d where exists Share as s where s.grantee == currentUser.tenantId
    }
    policy { write Org requires currentUser.isSystem }
  } }
  api A has routes(of: D)
  storage primary { type: postgres }
  storage hot { type: inMemory }
  resource cState { for: C, kind: state, use: primary }
  resource cCache { for: C, kind: cache, use: hot }
  deployable api { platform: node, contexts: [C], dataSources: [cState, cCache], serves: A, port: 3000, auth: required tenant: user.tenantId }
}
`,
  // A worker hosts the cached context on the same database but does not list
  // the cache: its writes would leave the api's cached answers stale.
  "loom.cache-writer-not-evicting": `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { label: string }
  } }
  api A has routes(of: D)
  storage primary { type: postgres }
  storage hot { type: redis }
  resource cState { for: C, kind: state, use: primary }
  resource cCache { for: C, kind: cache, use: hot }
  deployable api { platform: node, contexts: [C], dataSources: [cState, cCache], serves: A, port: 3000 }
  deployable worker { platform: python, contexts: [C], dataSources: [cState], port: 3001, serves: none
}
}
`,
  // `toBeCached()` needs a by-id api read of an aggregate the target caches;
  // this deployable wires no cache resource.
  "loom.cached-subject-invalid": `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { label: string }
  } }
  api A has routes(of: D)
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }
  deployable api { platform: node, contexts: [C], dataSources: [cState], serves: A, port: 3000 }
  test e2e "read" against api {
    let t = api.things.create({ label: "x" })
    expect(api.things.getById(t)).toBeCached()
  }
}
`,

  // A parameter given twice: by position and again by name.
  "loom.call-arg-duplicate": `
system P {
  subdomain S { context C {
    aggregate Thing has crud {
      name: string
      function g(a: int, b: int): int = a
      function f(): int = g(1, a: 2)
    }
  } }
}`,
  // A named call argument that is no parameter of the callee.
  "loom.call-arg-unknown": `
system P {
  subdomain S { context C {
    aggregate Thing has crud {
      name: string
      function g(a: int, b: int): int = a
      function f(): int = g(bogus: 1, a: 2)
    }
  } }
}`,
  // M-T5.21 — `audited` on a `domainService` operation.  Before the callable
  // fragments landed this was a bare parse error ("expecting '{' but found
  // 'audited'"); the grammar now accepts the whole modifier surface at every
  // callable site and `CALLABLE_SITES` refuses it WITH the reason.
  "loom.callable-modifier-not-allowed-here": `
system P {
  subdomain S { context C {
    domainService Pricing {
      operation quote(base: int): int audited { return base }
    }
    aggregate Thing { name: string }
  } }
}`,
  // A permission query that leaves out an argument a gate reads.
  "loom.can-args": `
system S {
  subdomain D { context Orders has handlers {
    aggregate Order has crud { total: int  operation close(n: int) requires n > 0 { total := n } }
    queryHandler Q(id: Order id): bool { let o = Order.get(id)  return can o.close() }
  } }
}`,
  // A permission query naming an operation the aggregate does not declare.
  "loom.can-operation": `
system S {
  subdomain D { context Orders has handlers {
    aggregate Order has crud { total: int  operation close(n: int) { total := n } }
    queryHandler Q(id: Order id): bool { let o = Order.get(id)  return can o.open(1) }
  } }
}`,
  // A permission query on a value that is not an aggregate.
  "loom.can-receiver": `
system S {
  subdomain D { context Orders has handlers {
    aggregate Order has crud { total: int  operation close(n: int) { total := n } }
    queryHandler Q(id: Order id): bool { let o = Order.get(id)  let k = 1  return can k.close(1) }
  } }
}`,
  "loom.capability-host-invalid": uiWith("timestamped", "is"),
  "loom.capability-shadowed-by-macro": `
capability crud { note: string }
system S { subdomain M { context C has handlers {
  aggregate Order has crud { code: string }
} } }`,
  // A channel with no `retention:` — the knob has no default.
  "loom.channel-retention-missing": `
system S { subdomain M { context C {
  event E { order: string }
  channel Ch { carries: E  delivery: broadcast }
} } }`,
  // An OPTIONAL reference collection: the schema has no optional form of a
  // join-table set, and JPA crashed demanding an association for it.
  "loom.collection-field-unpersisted": `
system OptRefColl {
  subdomain S { context C {
    aggregate Tag has crud { label: string }
    aggregate Order has crud {
      code: string
      tags: Tag id[]?
    }
  } }
}`,
  "loom.collection-mutation-element-type": orderOps("operation p() { tags += 1 }"),
  "loom.collection-mutation-non-collection": orderOps('operation p() { name += "x" }'),

  // A command's result is kept to answer a repeat of the request.
  "loom.command-sensitive-result": `
context C {
  aggregate P { ssn: string sensitive(pii) }
  repository Ps for P { }
  command Look { p: P id }
  commandHandler look(cmd: Look): P { let x = Ps.getById(cmd.p)  return x }
}`,
  // A criterion that shadows an enum case of the same name, so `status == Open`
  // compares the enum against the criterion's BOOLEAN.  The hint half of
  // `loom.compare-type-mismatch` (finding F13) — the bare mismatch text is the
  // same code without a shadow in scope.
  "loom.compare-type-mismatch": repoOnly(`    enum Status { Open, Done }
    aggregate Task has crud {
      title: string
      status: Status
      operation finish() {
        precondition status == Open
        status := Done
      }
    }
    criterion Open() of Task = this.status != Done
   `),

  // An EXTERN user component invoked with CHILDREN on an Angular-hosted ui.
  // An extern component's `@Component({ selector })` is the author's, so Loom
  // has no tag to spell and the call site is `<ng-container
  // [ngComponentOutlet]=…>` — which cannot project content from a template, so
  // the extra positional argument is dropped and the child markup appears
  // nowhere in the emitted project.  The declaration must be `extern` (wave C2
  // packet 2h, D-ANGULAR-EXTERN-CHILDREN): a WALKED component is addressed by
  // the selector Loom stamped on it and projects its children correctly, so it
  // no longer raises this.
  "loom.component-children-unsupported": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
  } }
  api Api has routes(of: D)
  ui WebApp {
    framework: angular
    api C: Api
    component Panel(label: string) extern from "widgets/panel"
    page Home { route: "/" body: Stack { Panel("a", Text { "child" }) } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable app { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,

  // A `component` whose NAME is a walker primitive.  The page-body dispatcher
  // resolves a call by name, primitives first, so the component is emitted to
  // `src/components/<Name>.tsx` and the PACK's primitive renders at the call
  // site — the author's body appears nowhere, at `0 error(s), 0 warning(s)`.
  // The `extern function` twin (`loom.extern-function-shadows-stdlib`) has
  // always been refused; this arm was missing.  See D-PAGE-PRIMITIVE-SHADOW.
  "loom.component-shadows-stdlib": uiPages(
    "",
    `    component Alert(msg: string) { body: Heading { msg, level: 3 } }
    page Home {
      route: "/"
      body: Stack { Heading { "Home", level: 1 }, Alert("hi") }
    }`,
  ),
  "loom.component-unknown-arg": uiPages(
    "",
    `    component Greeting(label: string) { body: Text { label } }
    page Home {
      route: "/"
      body: Greeting { ghost: "x" }
    }`,
  ),
  // `toContain` has exactly two lowerings, picked by the subject's type
  // (collection membership / string substring).  An ENUM subject is neither,
  // so it has no lowering and is refused at the IR, where the resolved type is
  // available.
  "loom.contain-receiver-invalid": throwKindProbe({
    unitBody: `          expect(wo.status).toContain("Draft")`,
  }),

  // Two entity parts that contain each other.  `contains` is ownership, so the
  // graph must be a tree; the cycle used to parse clean and then blow the JS
  // stack inside the TypeScript repository emitter's `nestedContainLoads`.
  // This census keys by bare code, so `loom.containment-cycle` gets ONE fixture.
  // Two arrived at once — a direct self-cycle and this INDIRECT one (X -> Y -> X).
  // The indirect chain is kept because it is the harder case: an implementation
  // that walks only one level catches the direct cycle and misses this.  The
  // direct case keeps its own coverage in `test/ir/containment-cycle.test.ts`
  // ("direct self-containment raises loom.containment-cycle").
  "loom.containment-cycle": repoOnly(`    aggregate A {
      n: string
      contains xs: X[]
      derived display: string = n
      entity X { contains ys: Y[] }
      entity Y { contains zs: X[] }
    }
   `),
  "loom.containment-optional-collection": aggShape(
    "",
    "      entity Part { n: int }\n      contains parts: Part[]?",
  ),
  "loom.containment-required-unset": aggShape(
    "",
    "      n: int\n      entity Part { n: int }\n      contains part: Part",
  ),
  // `CreateOrderRequest` is the body `POST /orders` publishes.
  "loom.contract-name-taken": `
system S {
  subdomain D {
    context Sales has handlers {
      valueObject CreateOrderRequest { x: int }
      aggregate Order has crud { note: CreateOrderRequest }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  deployable d { platform: node, contexts: [Sales], dataSources: [s], serves: A, port: 4000 }
}`,
  "loom.convert-aggregate-no-display": orderTypes("derived self: string = string(this)"),
  "loom.convert-non-primitive": orderTypes("derived bad: string = string(tag)"),
  "loom.convert-pair-invalid": orderTypes("derived bad: decimal = decimal(name)"),
  // A factory call with more positions than the create input has.
  "loom.create-args": repoOnly(`    aggregate Order has crud { name: string }
    workflow W {
      create(n: string) {
        let o = Order.create(n, n)
      }
    }`),

  // A create call site that omits a REQUIRED create-input field.  The factory
  // input is the field-derived contract, so the emitted `.test.ts` fails the
  // generated project's own tsc (TS2345, "Property 'binCode' is missing").
  "loom.create-call-missing-field": repoOnly(`    aggregate Part {
      sku: string
      binCode: string
      onHand: int
      derived display: string = sku
      test "part is built" {
        let p = Part.create(sku: "a", onHand: 1)
        expect(p.display).toBe("a")
      }
    }
   `),

  // An invariant over a CONTAINED collection cannot be satisfied from the create
  // input, so the aggregate is not constructible and every backend emits no
  // `static create(...)` — while the unit-test emitter kept emitting the call.
  "loom.create-call-not-constructible": repoOnly(`    aggregate Order {
      currency: string
      contains lines: Line[]
      derived display: string = currency
      invariant lines.all(l => l.currency == currency)
      entity Line { currency: string }
      test "an order can be built" {
        let o = Order.create(currency: "EUR")
        expect(o.display).toBe("EUR")
      }
    }
   `),
  // `CreateForm { of: … }` over an aggregate that serves no create: `Note`
  // declares no `create` and is not `has crud`, so no target emits the
  // create route, hook or context function the form would call.
  "loom.create-form-no-create": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Note { text: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page A { route: "/a"  body: Stack { CreateForm { of: Note } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // A declared `create(…)` is the create input, so a param must BE a
  // client-suppliable field — `n` names none.
  "loom.create-param-not-a-field": `
system P {
  subdomain S { context C {
    aggregate Thing {
      name: string?
      create(n: string) { }
    }
  } }
}`,
  // A narrowed `create(…)` leaves out a required, undefaulted field — nothing
  // would give `secret` a value at creation.
  "loom.create-param-required-omitted": `
system P {
  subdomain S { context C {
    aggregate Thing {
      name: string
      secret: string
      create(name: string) { }
    }
  } }
}`,
  // An aggregate factory call in the retired record form.
  "loom.create-record-form": repoOnly(`    aggregate Order has crud { name: string }
    workflow W {
      create(n: string) {
        let o = Order.create({ name: n })
      }
    }`),

  "loom.criterion-retrieval-name-clash": repoOnly(`    aggregate Thing has crud { name: string }
    criterion Named(n: string) of Thing = this.name == n
    retrieval Named(n: string) of Thing { where this.name == n  sort: [name asc] }`),
  // A workflow fold constructing an entity part of an aggregate: nothing
  // outside the owning aggregate can hold one (the IR arm; the AST arm — a part
  // TYPE named outside its aggregate — never links, see `ddd-scope.ts`).
  "loom.cross-aggregate-entity-part": `
system WFN {
  subdomain F { context F {
    aggregate Order {
      create(status: string) { }
      status: string
      entity Line { sku: string }
      lines: Line[]
    }
    event Started is tenantOwned { order: Order id }
    event Added is tenantOwned { order: Order id, sku: string }
    workflow Track persistedAs: eventLog {
      orderId: Order id
      last: string
      create(p: Started) by p.order { emit Added { order: p.order, sku: "x" } }
      apply(a: Added) {
        let l = Line { sku: a.sku }
        last := a.sku
      }
    }
  } }
}`,
  // A tenant aggregate raises a shared event.
  "loom.cross-tenant-event-raised": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Invoice is tenantOwned has crud { amountDue: int }
      aggregate Note is tenantOwned has crud { text: string }
      aggregate Plan has crud {
        code: string
        operation reprice() { emit Repriced { plan: this.id } }
      }
      event Repriced { plan: Plan id }
      event Noted is tenantOwned { at: string }
      criterion Owing of Invoice = this.amountDue > 0
      aggregate Desk is tenantOwned has crud {
        name: string
        operation ping(p: Plan id) { emit Repriced { plan: p } }
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // A ui listens to a shared event (one with no tenant).
  "loom.cross-tenant-event-ui": `
system RtShop {
  user { email: string  tenantId: string }
  subdomain Shipping {
    tenancy using Org
    context Fulfillment has handlers {
      aggregate Org has crud { name: string }
      aggregate Order has crud { customerId: string }
      policy { write Org requires currentUser.isSystem }
      published event OrderPlaced { order: Order id, ref: string mask unless currentUser.email == "ops" }
      channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
    }
  }
  storage primary { type: postgres }
  resource st { for: Fulfillment, kind: state, use: primary }
  api FulfillmentApi has routes(of: Shipping)
  ui WebApp has scaffold(subdomains: [Shipping], api: [FulfillmentApi]) {
    api Fulfillment: FulfillmentApi
    on Fulfillment.OrderPlaced(e) { toast("placed") }
  }
  deployable backend {
    platform: node
    contexts: [Fulfillment]
    serves: FulfillmentApi
    dataSources: [st]
    port: 3000
    tenant: user.tenantId
  }
  deployable webApp { platform: web design: mantine  targets: backend  ui: WebApp { Fulfillment: backend }  port: 3001 }
}`,
  // The registry rung with no `when`.
  "loom.cross-tenant-rung-ungated": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      policy { allow on Org }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // A row read across tenants and written outside a tenant block.
  "loom.cross-tenant-write": `
system R {
  user { id: string  tenantId: string }
  subdomain S {
    tenancy using Org
    context C has handlers {
      aggregate Org { name: string }
      aggregate Job is tenantOwned {
        code: string
        operation close() { code := "closed" }
      }
      criterion ByCode(c: string) of Job = this.code == c
      commandHandler CloseAll(c: string): int {
        let js = Job.all(ByCode(c)) ignoring tenantOwned
        for j in js { j.close() }
        return 1
      }
    }
  }
}`,
  "loom.crud-hard-delete": `
system HardDelete {
  subdomain Core { context Ledger has handlers {
    aggregate Account is softDeletable has crud { number: string }
  } }
  api LedgerApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Ledger, kind: state, use: pg }
  deployable d { platform: node, contexts: [Ledger], dataSources: [st], serves: LedgerApi, port: 3000 }
}`,
  "loom.current-user-needs-auth-ui": `
system S {
  user { id: guid  role: string }
  auth { oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    api C: Api
    page Home { route: "/" body: Text { currentUser.role } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  "loom.datasource-context-unlisted": topology(
    "deployable api2 { platform: node contexts: [Orders] dataSources: [st, other] port: 3002  serves: none }",
    { secondContext: true },
  ),
  "loom.datasource-duplicate": topology(
    "deployable api2 { platform: node contexts: [Orders] dataSources: [st, st2] port: 3002  serves: none }",
    { duplicateResource: true },
  ),
  "loom.datasource-multiple-storages": `
system P {
  subdomain D {
    context Orders has handlers {
      aggregate Order has crud { name: string }
    }
    context Billing has handlers {
      aggregate Invoice has crud { total: int }
    }
  }
  api OrdersApi has routes(of: D)
  storage pg { type: postgres }
  storage pg2 { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  resource log { for: Orders, kind: eventLog, use: pg2 }
  resource st2 { for: Billing, kind: state, use: pg }
  deployable api { platform: node contexts: [Orders, Billing] dataSources: [st, log, st2] serves: OrdersApi port: 3000 }
}`,
  "loom.datasource-several-databases-unsupported": `
system P {
  subdomain D {
    context Orders has handlers {
      aggregate Order has crud { name: string }
      workflow Bill {
        create(total: int) {
          send Billing.OpenInvoice { total: total }
        }
      }
    }
    context Billing has handlers {
      aggregate Invoice has crud { total: int }
      published command OpenInvoice { total: int }
      commandHandler OpenInvoiceHandler(cmd: OpenInvoice): Invoice id {
        let i = Invoice.create(total: cmd.total)
        return i.id
      }
    }
  }
  api OrdersApi has routes(of: D)
  storage pg { type: postgres }
  storage pg2 { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  resource st2 { for: Billing, kind: state, use: pg2 }
  deployable api { platform: node { persistence: mikroorm } contexts: [Orders, Billing] dataSources: [st, st2] serves: OrdersApi port: 3000 }
}`,

  "loom.default-deny-by-id-ungated": `
system S {
  roles { admin }
  user { id: guid  role: string }
  auth { enforcement: denyByDefault  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain D { context Vault has handlers {
    aggregate Secret { body: string  create() requires currentUser.role == admin { } }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Vault, kind: state, use: pg }
  deployable api { platform: node contexts: [Vault] dataSources: [st] serves: Api port: 3000 auth: required }
}`,

  // F-004: `denyByDefault` + `persistedAs: eventLog`.  An event-sourced create
  // cannot carry an ENFORCEABLE gate — its body renders into the domain `_init`,
  // which has no principal in scope, so `loom.target-unsupported#lifecycle-guard-event-sourced`
  // refuses one outright.  Demanding a `requires` here was therefore an
  // unsatisfiable error, and the two settings were mutually exclusive for any
  // event-sourced aggregate with a creation endpoint: gate present → 1 error,
  // gate absent → 1 error.  Now the honest warning, on the RECOURSE precedent
  // the by-id arm above is built on.
  "loom.default-deny-es-create-ungateable": `
system S {
  roles { admin }
  user { id: guid  role: string }
  auth { enforcement: denyByDefault  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain D { context Ledger has handlers {
    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
    policy { read Account requires currentUser.role == admin }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Ledger, kind: state, use: pg }
  resource el { for: Ledger, kind: eventLog, use: pg }
  deployable api { platform: node contexts: [Ledger] dataSources: [st, el] serves: Api port: 3000 auth: required }
}`,

  // Eval item 22 / ruling D5: the list read served by the injected `find all`.
  "loom.default-deny-list-ungated": `
system S {
  roles { admin }
  user { id: guid  role: string }
  auth { enforcement: denyByDefault  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain D { context Vault has handlers {
    aggregate Secret { body: string  create() requires currentUser.role == admin { } }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Vault, kind: state, use: pg }
  deployable api { platform: node contexts: [Vault] dataSources: [st] serves: Api port: 3000 auth: required }
}`,
  // A deployable origin with a path.
  "loom.deployable-origin": `
system S {
  subdomain M { context C {
    aggregate P { name: string }
    query Q { a: string }
    queryHandler OnQ(q: Q): string { return q.a }
  } }
  api A {
    route GET "/q" send C.Q
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A origins: ["https://x.example/path"] port: 8080 }
}`,
  "loom.deployable-shares-context": `
system P {
  subdomain D {
    context Orders has handlers {
      aggregate Order has crud { name: string }
    }
  }
  api OrdersApi has routes(of: D)
  storage pg { type: postgres }
  storage pg2 { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  resource st2 { for: Orders, kind: state, use: pg2 }
  deployable a { platform: node contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3000 }
  deployable b { platform: node contexts: [Orders] dataSources: [st2] serves: OrdersApi port: 3001 }
}`,

  "loom.derived-type-mismatch": orderTypes("derived bad: int = name"),
  "loom.design-pack-custom-unchecked": topology(
    'deployable web { platform: web targets: api ui: WebApp design: "./design/bespoke" port: 3001 }',
    { ui: true },
  ),
  "loom.design-pack-format-mismatch": topology(
    "deployable web { platform: web targets: api ui: WebApp design: coreComponents port: 3001 }",
    { ui: true },
  ),
  "loom.design-pack-ignored": topology(
    "deployable api2 { platform: node contexts: [Orders] dataSources: [st] design: mantine port: 3002  serves: none }",
  ),
  // Driven with the CLI's disk-backed pack reader (see FIXTURE_HOST_OPTIONS):
  // the path names no directory, so the pack has no `pack.json`.
  "loom.design-pack-invalid": topology(
    'deployable web { platform: web targets: api ui: WebApp design: "./no-such-design-pack" port: 3001 }',
    { ui: true },
  ),
  "loom.design-pack-unknown": topology(
    "deployable web { platform: web targets: api ui: WebApp design: mantinee port: 3001 }",
    { ui: true },
  ),
  "loom.design-pack-version-unknown": topology(
    'deployable web { platform: web targets: api ui: WebApp design: "mantine@v999" port: 3001 }',
    { ui: true },
  ),
  "loom.design-required": topology(
    "deployable web { platform: web targets: api ui: WebApp port: 3001 }",
    { ui: true },
  ),
  "loom.design-theme-unknown": topology(
    "deployable web { platform: feliz targets: api ui: WebApp design: mantine port: 3001 }",
    { ui: true, uiFramework: "feliz" },
  ),
  // `DestroyForm { of: … }` whose `of:` is not an aggregate carrying a canonical
  // destroy.  `Note` declares no `destroy { }` and is not `has crud`, so the
  // form has nothing to submit — five frontends drop it for a comment and Feliz
  // dispatches a `Msg` case that does not exist.
  "loom.destroy-form-of-unresolved": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Note { text: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page A(id: Note id) { route: "/a/:id"  body: Stack { DestroyForm { of: Note } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // A service calling the operation of an aggregate it was handed.
  "loom.domain-service-changes-aggregate": `
system R {
  subdomain S {
    context C {
      aggregate Account { balance: int  operation withdraw(n: int) { balance := balance - n } }
      domainService Transfer {
        operation run(src: Account, dst: Account, n: int) { src.withdraw(n) }
      }
    }
  }
}`,
  // A domainService's `reading` tier is scoped to its OWN context: a body
  // naming another context's repository never lowers to a `repo-read`, so all
  // five backends render the unresolved receiver verbatim.
  "loom.domain-service-cross-context-read": `
system S {
  subdomain Sub {
    context Billing has handlers {
      aggregate Customer { name: string }
      criterion CustomersByName(name: string) of Customer = this.name == name
    }
    context Ordering has handlers {
      aggregate Order { ref: string }
      domainService Naming {
        operation isFree(r: string): bool { return Customer.find(CustomersByName(r)) == null }
      }
    }
  }
}`,
  // `shareable` with no `tenancy by … of <Registry>` to name grantee tenants by.
  // A principal read inside a stateless domain service.
  "loom.domain-service-no-principal": `
system R {
  user { id: string  permissions: string[] }
  subdomain S {
    context C {
      domainService Calc {
        operation f(x: int): int {
          requires currentUser.permissions.contains("x")
          return x + 1
        }
      }
    }
  }
}`,

  // A repository read used as a MEMBER RECEIVER never lowers to a `repo-read`
  // (the detector wants the whole chain), so no read port is threaded in and
  // every backend emits the bare repository name.
  "loom.domain-service-read-unsupported":
    repoOnly(`    aggregate Customer has crud { tier: string  unique (tier) }
    domainService Lookup {
      operation tierOf(t: string): string { return Customer.getBy(tier: t).tier }
    }`),
  // Needs the DEPLOYMENT side, and specifically a JAVA one: the same field is
  // legal on every other backend (`get case()` / `def case` / `field :case` /
  // `@case`), so a declaration-only system — or a node one — raises nothing.
  // F11: an operation whose C# method name hides the sibling entity part the
  // same class body constructs (`Comment._Create(...)` -> CS0119).
  "loom.dotnet-name-collision": `
system P {
  subdomain D { context Orders has handlers {
    aggregate Order has crud {
      note: string
      contains lines: Line[]
      operation line(sku: string) { lines += Line { sku: sku } }
      entity Line { sku: string }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: dotnet, contexts: [Orders], dataSources: [st], serves: A, port: 4000 }
}`,
  // Universal: a dunder field (Ecto's `__meta__`), on any backend.
  "loom.dropdown-arg-missing": uiPage(`Dropdown { Text { "Profile" } }`),
  "loom.dropdown-empty-needs-for": uiPage(
    `Dropdown { trigger: Text { "Me" }, label: "Inbox", empty: Empty { "None" }, Text { "One" } }`,
  ),
  "loom.dropdown-no-items": uiPage(`Dropdown { trigger: Text { "Me" }, label: "Account" }`),
  "loom.dunder-field-name": repoOnly(`    aggregate Thing has crud { __meta__: string }
   `),
  "loom.duplicate-api": systemScope("  api Api has routes(of: D)\n  api Api has routes(of: D)"),
  "loom.duplicate-derived": aggShape(
    "",
    "      name: string\n      derived display: string = name\n      derived display: string = name",
  ),
  "loom.duplicate-entity-part": aggShape(
    "",
    "      entity Part { n: int }\n      entity Part { n: int }",
  ),
  "loom.duplicate-let": orderOps("operation p() { let n = 1\n let n = 2\n total := n }"),
  // M-T9.19 recorded FOUR of this file's codes as unemittable from source.
  // Driving each one instead of re-reading the note found that claim wrong for
  // `loom.workflow-name-collision`: its stated preemption ("by
  // `loom.duplicate-workflow`") does not hold, because the two gates test
  // different things — `duplicate-workflow` fires on a REPEATED workflow name,
  // `workflow-name-collision` on a clash with an aggregate / value object /
  // enum / event / repository, and a workflow named after an aggregate trips
  // only the second.  The other three are confirmed preempted and pinned below.
  // Two `repository` declarations are the point of this fixture, so keep them as written.
  // Two `repository` declarations are the point of this fixture, so keep them as written.
  "loom.duplicate-repository": repoOnly(`    aggregate Thing has crud { name: string }
    repository Things for Thing
    repository Things2 for Thing`),
  "loom.duplicate-resource": systemScope(
    "  storage pg { type: postgres }\n" +
      "  resource st { for: C, kind: state, use: pg }\n" +
      "  resource st { for: C, kind: state, use: pg }",
  ),
  "loom.duplicate-storage": systemScope(
    "  storage pg { type: postgres }\n  storage pg { type: postgres }",
  ),
  // Both `#slug`s of the theme rule: `composition.ts` counts across composing
  // FILES, this arm counts inside one `system` block.  One source drives both.
  "loom.duplicate-theme-block": systemScope(
    '  theme { primary: "#3b82f6" }\n  theme { neutral: "#64748b" }',
  ),
  // The five system-scope declaration rules live on one `systemScope(...)`
  // base; the aggregate-shape rules and the one forwarding helper live on
  // `aggShape(...)`.
  "loom.duplicate-ui": systemScope(
    '  ui WebApp { framework: react  page H { route: "/" body: Stack { Text { "x" } } } }\n' +
      '  ui WebApp { framework: react  page H2 { route: "/2" body: Stack { Text { "x" } } } }',
  ),
  "loom.duplicate-workflow": repoOnly(`    aggregate Thing has crud { name: string }
    workflow Dup { create(n: string) { precondition n.length > 0 } }
    workflow Dup { create(n: string) { precondition n.length > 0 } }`),

  "loom.e2e-advance-placement": principalSys({
    ctxTest: `    test "t" { advance 1d  expect(1).toBe(1) }`,
  }),
  "loom.e2e-body-type-mismatch": withPlurals(`
system S {
  subdomain D { context C has handlers {
    aggregate Widget has crud { code: string  qty: int }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4103, serves: none
}
  test e2e "t" against d {
    let w = api.widgets.create({ code: "W-1", qty: "not-a-number" })
  }
}`),

  // An e2e operation call's optional THIRD argument in a shape the renderer
  // does not read — it used to be dropped silently, so a test that MEANT to
  // send a stale `If-Match` sent none (M-T6.91).  `{ version: 1 }` is the
  // natural misspelling of `{ ifMatch: 1 }`.
  "loom.e2e-call-options": withPlurals(`
system S {
  subdomain D { context C has handlers {
    aggregate Note is versioned has crud { text: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4100, serves: none
}
  test e2e "t" against d {
    let n = api.notes.create({ text: "a" })
    api.notes.update(n, { text: "b" }, { version: 1 })
  }
}`),

  "loom.e2e-missing-required-field": withPlurals(`
system S {
  subdomain D { context C has handlers {
    aggregate Widget has crud { code: string  qty: int }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4102, serves: none
}
  test e2e "t" against d {
    let w = api.widgets.create({ code: "W-1" })
  }
}`),
  "loom.e2e-principal-claim-not-carried": principalSys({
    e2e: `  test e2e "e" against d as { id: "00000000-0000-0000-0000-000000000001" } { let n = api.notes.create({ text: "a" }) }`,
  }),
  "loom.e2e-principal-ui": principalSys({
    extra: `  ui WebApp {
    api Core: A
    page Home { route: "/"  body: Stack { } }
  }`,
    e2e: `  deployable web { platform: web design: mantine targets: d ui: WebApp { Core: d } port: 3001 }
  test e2e "e" against web as { role: "agent" } { expect(1).toBe(1) }`,
  }),

  "loom.e2e-projection-read-arity": `
system S {
  subdomain D { context C has handlers {
    event Placed is tenantOwned { orderId: Widget id  qty: int }
    aggregate Widget has crud { code: string }
    projection Board keyed by orderId {
      orderId: Widget id
      total: int
      on(e: Placed) { total := total + e.qty }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4104, serves: none
}
  test e2e "t" against d {
    let w = api.widgets.create({ code: "W-1" })
    let bs = api.board.list(w)
  }
}`,

  // An explicit `route … -> <Ctx>.<Handler>` binding called with the WRONG
  // ARGUMENT COUNT.  `Sum` declares two params and the body passes one — and
  // because a routed handler's arguments bind POSITIONALLY, the miscount does
  // not merely drop the last one: it shifts every later argument into the
  // wrong slot and renders a literal `undefined` into a URL segment.
  "loom.e2e-routed-handler-arity": `
system S {
  subdomain D { context Sales has handlers {
    aggregate Order has crud { code: string }
    queryHandler Sum(a: int, b: int): int { return a + b }
  } }
  api A has routes(of: D) { route GET "/sum/{a}/{b}" -> Sales.Sum }
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d {
    platform: node, contexts: [Sales], dataSources: [st], serves: A, port: 4104
  }
  test e2e "t" against d {
    expect(api.sales.sum(2)).toBe(5)
  }
}`,
  //
  // Each fixture is minimal and ISOLATING — it raises its own code and no
  // sibling from the packet, so a future regression names one gate.  All four
  // share the audit's probe shape: ONE operation carrying BOTH rungs, a
  // `precondition` and a guarded collection `invariant`, so that deleting the
  // precondition leaves the invariant to throw in its place.  That substitution
  // is what `toThrow()` could not see and what the kind form exists to name.
  "loom.e2e-throw-kind-invalid": throwKindProbe({
    e2eTest: `    expect(api.workOrders.complete(wo, { })).toThrow(precondition)`,
  }),
  // Third tier, third reason (cf. `loom.e2e-ui-throw-invalid` just above): a ui
  // body asserts against RENDERED TEXT, which is always a string \u2014 so neither
  // absence spelling is observable there.  Needs a full react-targeting system,
  // because the diagnostic reads the target deployable's platform.
  "loom.e2e-ui-absence-invalid": `
system S {
  subdomain D { context C has handlers {
    aggregate Technician has crud {
      name: string
      derived display: string = name
    }
  } }

  ui WebApp has scaffold(subdomains: [D]) { }
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }

  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: none
}
  deployable webApp { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }

  test e2e "a ui body cannot assert an absence" against webApp {
    let t = ui.technicians.create({ name: "Grace" })
    let read = ui.technicians.getById(t)
    expect(read.name).toBeNull()
  }
}`,
  // `toThrow` in a block whose target is a FRONTEND deployable — it lowers to
  // the Playwright renderer, where there is no HTTP response to pin a status
  // on.  Needs a full system (the diagnostic reads the target deployable's
  // platform), so it cannot use `repoOnly`.
  "loom.e2e-ui-throw-invalid": `
system S {
  subdomain D { context C has handlers {
    aggregate Technician has crud {
      name: string
      invariant name.length > 0
      derived display: string = name
    }
  } }

  ui WebApp has scaffold(subdomains: [D]) { }
  storage primary { type: postgres }
  resource cState { for: C, kind: state, use: primary }

  deployable api { platform: node, contexts: [C], dataSources: [cState], port: 3000, serves: none
}
  deployable webApp { platform: web design: mantine, targets: api, ui: WebApp, port: 3001 }

  test e2e "a ui body cannot pin a status" against webApp {
    expect(ui.technicians.create({ name: "" })).toThrow(422)
  }
}`,

  "loom.e2e-unaddressable-call": `
system S {
  subdomain D { context C has handlers {
    aggregate Order has crud { code: string }
  } }
  api A has routes(of: D) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: A, port: 4000 }
  test e2e "t" against d {
    let summed = api.sum({ a: 1, b: 2 })
    expect(summed).toBe(3)
  }
}`,

  // The PAYLOAD half of the same file (F4).  Each body drives a verb that DOES
  // route — `Widget with crud` — so the only defect left is the one under
  // test, and the diagnostic cannot be the routing one wearing a new code.
  "loom.e2e-unknown-body-key": withPlurals(`
system S {
  subdomain D { context C has handlers {
    aggregate Widget has crud { code: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4101, serves: none
}
  test e2e "t" against d {
    let w = api.widgets.create({ kode: "W-1" })
  }
}`),

  "loom.e2e-unknown-query-key": withPlurals(`
system S {
  subdomain D { context C has handlers {
    aggregate Widget has crud { code: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4104, serves: none
}
  test e2e "t" against d {
    let ws = api.widgets.all({ pgae: 2 })
  }
}`),

  "loom.e2e-unknown-response-field": withPlurals(`
system S {
  subdomain D { context C has handlers {
    aggregate Widget has crud { code: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4104, serves: none
}
  test e2e "t" against d {
    let w = api.widgets.create({ code: "W-1" })
    let g = api.widgets.getById(w)
    expect(g.nonesuch).toBe("x")
  }
}`),

  // The one-level `api.<name>(…)` call shape in a `test e2e` body.  Every call
  // the harness can address is TWO-level (`api.<slug>.<method>(…)`), so this
  // resolves to nothing — and before the refusal it was rendered against a bare
  // `api` identifier the emitted file never binds.  `sum` on purpose: it
  // collides with the collection intrinsic, which is the arm that MIS-COMPILED
  // (to a `.reduce(…)` fold) rather than merely failing at run time.
  // An e2e body calling a verb whose ROUTE this same compilation does not emit:
  // `Product` declares no `create` (no `crud`), so no backend mounts
  // `POST /api/products` — and the emitted suite would POST there anyway.
  "loom.e2e-unrouted-verb": withPlurals(`
system S {
  subdomain D { context C has handlers {
    aggregate Product { sku: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node, contexts: [C], dataSources: [st], port: 4100, serves: none
}
  test e2e "t" against d {
    let p = api.products.create({ sku: "W-1" })
    expect(p.sku).toBe("W-1")
  }
}`),

  // A query handler sending mail: every read repeats it.
  "loom.effect-in-query": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    queryHandler Remind(email: string): int {
      mail.send(email, "Reminder", "Your invoice is due.")
      return 1
    }
  } }
  api A has routes(of: D) { route GET "/invoices/remind/{email}" -> Billing.Remind }
  storage pg { type: postgres }
  storage box { type: smtp, config: { from: "billing@rm.test" } }
  resource st { for: Billing, kind: state, use: pg }
  resource mail { for: Billing, kind: mailer, use: box }
  deployable d { platform: node, contexts: [Billing], dataSources: [st, mail], serves: A, port: 4000 }
}`,
  // A command handler sending mail inside its own transaction.
  "loom.effect-in-transaction": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    commandHandler Remind(email: string): int {
      mail.send(email, "Reminder", "Your invoice is due.")
      return 1
    }
  } }
  api A has routes(of: D) { route POST "/invoices/remind/{email}" -> Billing.Remind }
  storage pg { type: postgres }
  storage box { type: smtp, config: { from: "billing@rm.test" } }
  resource st { for: Billing, kind: state, use: pg }
  resource mail { for: Billing, kind: mailer, use: box }
  deployable d { platform: node, contexts: [Billing], dataSources: [st, mail], serves: A, port: 4000 }
}`,
  // F-009: under the RECOMMENDED `denyByDefault`, the synthesised
  // `GET /api/secrets/{id}` carries no gate on any backend and nothing said
  // so — the admin-only `find all` next to it is no protection at all.
  // #3023: an invariant the Ecto changeset carrier can enforce on NEITHER path
  // used to fall through both in silence — enforced at the domain floor on
  // node/.NET/python/java and nowhere on elixir, at `0 error(s), 0 warning(s)`.
  // `members` is a REFERENCE collection, whose join rows the repository writes
  // after the changeset runs: the changeset would read `[]` and the rule would
  // pass for every input, so it is reported rather than emitted as a check that
  // cannot fail.
  "loom.elixir-invariant-unenforced": `
system S {
  subdomain Shop { context Shop has handlers {
    aggregate Order {
      label: string
      members: Member id[]
      invariant members.count <= 6
    }
    aggregate Member { nick: string }
  } }
  storage pg { type: postgres }
  resource st { for: Shop, kind: state, use: pg }
  deployable api { platform: elixir design: coreComponents contexts: [Shop] dataSources: [st] port: 4000   serves: none
}
}`,

  // A guard inside a statement-`match` arm of an operation an elixir
  // deployable hosts: the statement renders on Phoenix, but a nested guard
  // could not be hoisted into the op's `with :ok <- ensure(…)` chain.
  "loom.elixir-match-stmt-unsupported": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud {
      code: string
      operation annotate(n: string?) {
        match n {
          string s => { precondition s.length > 0  code := s }
          else => { code := "none" }
        }
      }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: elixir design: coreComponents contexts: [C] dataSources: [st] port: 4000   serves: none
}
}`,
  "loom.emit-field-missing": orderOps("operation p() { emit Bumped { by: 1 } }"),
  "loom.emit-field-type": orderOps('operation p() { emit Bumped { by: "no", note: "n" } }'),
  // The code whose "covered by message in validation.test.ts" claim outlived
  // the file it cited (M-T9.33's own opening finding).  It fires: an `emit`
  // supplying a field the event does not declare.
  // The AST-phase (④) twin of `loom.workflow-emit-unknown-field`, and the one
  // site M-T9.56's gate half drained as its proof that the drain path works.
  // Deliberately an AGGREGATE emit, not a workflow one: the IR check below only
  // walks workflow bodies, so this shape is the half of the condition that used
  // to reach the user as `loom.unknown` with nothing else raised beside it.
  "loom.emit-unknown-field":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner, bogus: owner } }
      apply(e: Opened) { owner := e.owner }
    }
   `),
  // Each fixture is minimal and ISOLATING — it raises its own code and no
  // sibling from the packet, so a future regression names one gate.
  // An entity-part-typed parameter on a PUBLIC operation.  The value-object
  // spelling of the very same model is the passing sibling (it emits
  // `z.array(LineSchema)` + `new Line(e.sku, e.qty)`), pinned in
  // test/ir/entity-part-param.test.ts.
  "loom.entity-part-param-unsupported": `
system S {
  subdomain D { context Ops has handlers {
    aggregate Order {
      ref: string
      lines: Line[]
      entity Line { sku: string  qty: int }
      operation replaceLines(newLines: Line[]) { lines := newLines }
    }
  } }
}`,

  // An event default that reads differently per replay, and one on an event no
  // log holds.
  "loom.event-default-not-constant":
    repoOnly(`    event Opened { account: Account id, at: datetime = now() }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open() { }
      apply(e: Opened) { owner := "x" }
    }`),
  "loom.event-default-unstored": repoOnly(`    event Loose { a: int = 1 }
    aggregate Thing has crud { name: string }`),
  // These three read as "your backend can't do this", and the census read them
  // as undrivable because every backend family IS in their capability set.
  // But each carries a second arm their siblings don't: `!anyBackend` — no
  // db-owning deployable hosts the context at all — and that arm is one
  // deployable-less system away.  It is the arm that matters, too: it is what
  // stops an event-sourced / provenanced / audited declaration from being
  // written, parsed, and then hosted by nothing that could honour it.
  "loom.event-sourcing-backend-unsupported":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
   `),
  // A folded event declaring a member every stream element already carries.
  "loom.event-stream-field-reserved":
    repoOnly(`    event Opened is tenantOwned { account: Account id, version: int }
    aggregate Account persistedAs: eventLog {
      n: int
      create open(v: int) { emit Opened { account: id, version: v } }
      apply(e: Opened) { n := e.version }
    }
   `),
  // A declaration taking the name of an event-sourced aggregate's stream union.
  "loom.event-stream-name-reserved":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
    payload AccountEvent { note: string }`),
  // A stream read over an aggregate that keeps no stream.
  "loom.event-stream-not-event-sourced": repoOnly(`    aggregate Thing has crud { name: string }
    queryHandler ThingEvents(id: Thing id): ThingEvent paged {
      let e = Thing.events(id)
      return e
    }`),
  // The stream union as a field type rather than a paged return.
  "loom.event-stream-position":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
    payload Wrap { e: AccountEvent }`),
  // A stream read in a command handler — it stands only in a paged queryHandler.
  "loom.event-stream-read-placement":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
    commandHandler Peek(id: Account id) {
      let e = Account.events(id)
    }`),
  // An `exists` over another context's aggregate: a different database.
  "loom.exists-cross-context": `
system S {
  subdomain M {
    context C has handlers { aggregate Doc has crud { title: string  filter exists Tag as t where t.label == this.title } }
    context D has handlers { aggregate Tag has crud { label: string } }
  }
}`,
  // An `exists` in an operation guard: not a position compiled into a query.
  "loom.exists-outside-query": `
system S {
  subdomain M { context C has handlers {
    aggregate Tag has crud { label: string }
    aggregate Doc has crud {
      title: string
      operation touch() { precondition exists Tag as t where t.label == this.title  title := "x" }
    }
  } }
}`,
  // An `exists` over the filtered row's own aggregate.
  "loom.exists-unsupported": `
system S {
  subdomain M { context C has handlers {
    aggregate Doc has crud { title: string  filter exists Doc as d where d.title == this.title }
  } }
}`,
  "loom.expect-requires-matcher": matcherTest('expect("x")'),
  // `fail` answers a declared error (`validators/fail-statement.ts`).
  "loom.fail-not-error": orderOps("operation bad(): int { fail total }"),
  "loom.fail-undeclared": repoOnly(`    error Closed { why: string }
    aggregate Thing has crud { name: string
      operation shut() { fail Closed { why: "x" } }
    }`),
  "loom.fail-unreachable": repoOnly(`    error Closed { why: string }
    aggregate Thing has crud { name: string
      operation shut(): string or Closed { fail Closed { why: "x" }  name := "y" }
    }`),
  // The two SELF-HOSTING frontends (own build toolchain, not the static-bundle
  // pipeline) were missing from the rule entirely: feliz crashed codegen with a
  // raw `Error`, flutter emitted a placeholder app at exit 0.
  "loom.feliz-deployable-missing-ui": spaMissingUi("feliz"),
  // An event's own masked field on a channel bound to a broker: published in
  // the clear, so refused.
  "loom.field-mask-event-broker": `
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate P has crud {
      name: string
      operation ping(ssn: string) { emit Pinged { p: id, ssn: ssn } }
    }
    event Pinged is tenantOwned { p: P id  ssn: string mask unless currentUser.role == hr }
    channel Out { carries: Pinged  delivery: queue  retention: work }
  } }
  api A has routes(of: M)
  storage pg { type: postgres }
  storage bus { type: kafka }
  resource st { for: C, kind: state, use: pg }
  channelSource outBus { for: Out, use: bus }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A channels: [outBus] port: 8080 auth: required }
}`,
  // A part `derived` reading a nested part's masked member: the part's own
  // projection knows only its own masks.
  "loom.field-mask-on-part": `
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate T has crud {
      contains lines: Line[]
      entity Note { text: string  secret: bool mask unless currentUser.role == hr }
      entity Line {
        contains notes: Note[]
        derived anySecret: bool = notes.any(n => n.secret)
      }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required   serves: none
}
}`,
  // A payload field has no serializer of its own: masks come from the aggregate.
  "loom.field-mask-on-payload": `
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    response PView { name: string mask unless currentUser.role == hr }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required   serves: none
}
}`,
  // A value object has no read boundary of its own, so its field cannot be masked.
  "loom.field-mask-on-value-object": `
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain M { context C has handlers {
    valueObject Addr { city: string mask unless currentUser.role == hr }
    aggregate P has crud { home: Addr }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required   serves: none
}
}`,
  "loom.field-mask-principal-without-auth": deployed(`      aggregate Order {
        code: string
        total: decimal mask unless currentUser.role == admin
        create(code: string, total: decimal) { code := code  total := total }
      }`),
  // A unique key over a masked field with an ungated create: a 409 answers
  // whether a guessed hidden value exists.
  "loom.field-mask-unique-oracle": `
system S {
  roles { hr }
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate P has crud {
      ssn: string mask unless currentUser.role == hr
      unique (ssn)
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required   serves: none
}
}`,
  // A FOURTH of the same shape, found by reading `validateFieldMask` for the
  // `anyBackend` arm rather than trusting `FIELD_MASK_BACKENDS` (which does
  // list all five families).  `mask unless` on a context nothing hosts is the
  // drivable case, so this belongs here and not in the pins beside its
  // set-shaped siblings — the distinction the pin block warns about, caught in
  // the act.  The gate needs a `user {}` block for `currentUser` to resolve.
  "loom.field-mask-unsupported": `
system S {
  roles { admin }
  user { id: string  role: string }
  subdomain Sub { context C has handlers {
    aggregate Order has crud {
      code: string
      total: int mask unless currentUser.role == admin
    }
  } }
}`,

  // `navigate(…)` in a page action on a FLUTTER-hosted ui.  A Riverpod
  // Notifier holds no BuildContext, so the emitter replaced the call with a
  // `// TODO(flutter full-parity)` comment: the button was wired and did
  // nothing.  (The `match await` on a standard agg op is the same code's other
  // slug; one fixture per code is what the census asks for.)
  // The `toast(…)` arm this fixture used to drive is DRAINED (wave C2 packet
  // 2l gave the Notifier the `lib/toast.dart` bridge), so the fixture moved to
  // the arm that survives: a `match await` on a STANDARD aggregate op, which
  // the Flutter async-effect emitter resolves through `agg.operations` and so
  // cannot find.  `create` is deliberately NOT one of `Order`'s declared
  // operations here.
  "loom.flutter-action-body-unsupported": flutterUi(`    page Edit {
      route: "/edit"
      state { n: int = 0 }
      action go() {
        match await Shop.Order.create(code: "c") {
          Order o => n := 1,
          else => n := 2
        }
      }
      body: Stack { Heading { "Edit", level: 1 }, Button { "go", onClick: go } }
    }`),

  // A `match await` in a COMPONENT action, on a Flutter-hosted ui: the Flutter
  // component emitter filters such a component out entirely (no widget, every
  // call site an empty `SizedBox.shrink()`), so the gate makes the drop honest.
  "loom.flutter-async-effect-unsupported": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string
      operation reserve(): Order { return this }
    }
  } }
  api Api has routes(of: D)
  ui WebApp {
    api C: Api
    component Confirmer(order: Order) {
      state { note: string = "" }
      action go() {
        match await C.Order.reserve() {
          Order o => { note := o.customerId }
          else    => { note := "x" }
        }
      }
      body: Button { "Go", onClick: go }
    }
    page Detail(id: Order id) {
      route: "/orders/:id"
      body: Confirmer(order: C.Order.byId(id))
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable app { platform: flutter targets: api ui: WebApp { C: api } port: 3001 }
}`,
  "loom.flutter-deployable-missing-ui": spaMissingUi("flutter"),

  "loom.for-placement": repoOnly(`    aggregate Order has crud {
      code: string
      notes: string[]
      operation touch() { for n in notes { code := n } }
    }
   `),
  // Another context listening to an event its context keeps internal.
  "loom.foreign-internal-declaration": `
system P {
  context Billing {
    aggregate Invoice has crud { amount: int }
    event Invoiced is tenantOwned { invoice: Invoice id }
  }
  context Ledger {
    workflow book { on(e: Billing.Invoiced) { } }
  }
}`,
  // Inside a context, another context's declaration named bare (row 510).
  "loom.foreign-name-unqualified": `
system P {
  subdomain D {
    context Customers has handlers { aggregate Customer has crud { name: string } }
    context Orders has handlers { aggregate Order has crud { customer: Customer id } }
  }
}`,
  "loom.frame-banner-field": uiMembers('frame: Frame { banner: { left: Text { "x" } } }'),
  "loom.frame-duplicate": uiMembers("frame: none  frame: none"),
  "loom.frame-local-state": uiMembers(
    'component Picker() { state { open: bool = false }  body: Text { "p" } }  frame: Frame { nav: Picker {} }',
  ),
  "loom.frame-misplaced": uiMembers('page P { route: "/p"  body: Frame { } }'),
  "loom.frame-not-found-area": uiMembers(
    'area A { frame: Frame { notFound: Text { "x" } }  page P { route: "/p"  body: Text { "p" } } }',
  ),
  "loom.frame-subframe-region": uiMembers(
    'area A { subframe: Subframe { notFound: Text { "x" } } }',
  ),
  "loom.frame-subframe-ui": uiMembers('subframe: Subframe { top: Text { "t" } }'),
  "loom.frame-subframe-value": uiMembers("area A { subframe: none }"),
  "loom.frame-subframe-with-frame": uiMembers("area A { frame: none  subframe: Subframe { } }"),
  "loom.frame-value": uiMembers('frame: Text { "x" }'),
  "loom.frontend-contexts-ignored": topology(
    "deployable web { platform: web design: mantine targets: api contexts: [Orders] port: 3001 }",
  ),

  // A `component` param whose declared type the shared TypeScript prop layer
  // has no spelling for.  This USED to be `amount: money` — wave C2 packet 2k
  // taught the layer `money` (`Decimal`), `File` and a `valueobject` (both
  // structural) on all four TS-prop frontends, so those three no longer fire
  // and the fixture moves to what still does: a CARRIER kind.  `A or B` is the
  // only one a param position can even spell, and it is also refused by
  // `loom.union-position` — which is exactly why the register row is now a
  // latent `seam` rather than a drained gap.
  "loom.frontend-prop-type-unsupported": uiPages(
    "",
    `    component Picker(x: Order or Order) { body: Text { "pick" } }
    page Home {
      route: "/"
      body: Stack { Heading { "Home", level: 1 } }
    }`,
  ),
  "loom.frontend-targets-invalid": topology(`
  deployable web2 { platform: web design: mantine targets: api port: 3002 }
  deployable web { platform: web design: mantine targets: web2 port: 3001 }`),
  "loom.frontend-targets-missing": topology(
    "deployable web { platform: web design: mantine port: 3001 }",
  ),

  // A block-bodied `function` that mutates aggregate state.  The purity gate had
  // no catalog entry and no firing proof at all until W4.1 — the scanner never
  // saw the site, because its `message` was a shorthand property.
  "loom.function-block-impure": repoOnly(`    aggregate Counter has crud {
      n: int
      function bump(q: int): int {
        n := q
        return q
      }
    }
   `),
  // The member-function form.  Its two siblings — the top-level
  // expression-form function (`toplevel-function.ts`) and the block-body
  // `return` (`types.ts`) — share this code.
  "loom.function-return-type-mismatch": orderOps('function bad(): int = "x"'),

  // The `gateway` platform's `gathers:` clause (test/language/gateway-deployable.test.ts
  // drives every arm).  `topology` hosts `api`; these add the gathered parts.
  "loom.gateway-app-duplicate": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable site { platform: gateway port: 8080 gathers: [ web at "/" ] apps { app web label "A" app web label "B" } }`,
    { ui: true },
  ),
  "loom.gateway-app-not-gathered": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable web2 { platform: web design: mantine targets: api ui: WebApp port: 3002 }
  deployable site { platform: gateway port: 8080 gathers: [ web at "/" ] apps { app web2 label "Two" } }`,
    { ui: true },
  ),
  "loom.gateway-apps-misplaced": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 apps { app web label "Web" } }`,
    { ui: true },
  ),
  "loom.gateway-clause-invalid": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable site { platform: gateway port: 8080 contexts: [Orders] gathers: [ web at "/" ] }`,
    { ui: true },
  ),
  "loom.gateway-gathers-misplaced": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 gathers: [ web at "/" ] }`,
    { ui: true },
  ),
  "loom.gateway-gathers-missing": topology("deployable site { platform: gateway port: 8080 }"),
  "loom.gateway-part-duplicate": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable site { platform: gateway port: 8080 gathers: [ web at "/", web at "/b" ] }`,
    { ui: true },
  ),
  "loom.gateway-part-not-web": topology(
    `deployable site { platform: gateway port: 8080 gathers: [ api at "/" ] }`,
  ),
  "loom.gateway-part-shared": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable site { platform: gateway port: 8080 gathers: [ web at "/" ] }
  deployable site2 { platform: gateway port: 8081 gathers: [ web at "/" ] }`,
    { ui: true },
  ),
  "loom.gateway-path-duplicate": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable web2 { platform: web design: mantine targets: api ui: WebApp port: 3002 }
  deployable site { platform: gateway port: 8080 gathers: [ web at "/", web2 at "/" ] }`,
    { ui: true },
  ),
  "loom.gateway-path-invalid": topology(
    `deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable site { platform: gateway port: 8080 gathers: [ web at "ops" ] }`,
    { ui: true },
  ),
  "loom.gateway-targets-mixed": topology(
    `deployable api2 { platform: python contexts: [Orders] dataSources: [st] serves: OrdersApi port: 3009 }
  deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }
  deployable web2 { platform: web design: mantine targets: api2 ui: WebApp port: 3002 }
  deployable site { platform: gateway port: 8080 gathers: [ web at "/", web2 at "/b" ] }`,
    { ui: true },
  ),

  // These three arrived on `main` AFTER the 2026-08-13 census and were caught
  // by this gate on the very next run, with no firing proof between them —
  // which is the whole reason it exists.
  "loom.guard-principal-without-auth": deployed(`      aggregate Order {
        code: string
        create(code: string) requires currentUser.role == admin { code := code }
      }`),
  // A second handler for one record, which no route sends.
  "loom.handler-duplicate": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    command Rename { id: P id  name: string }
    commandHandler RenameA(cmd: Rename) { let p = P.get(cmd.id) }
    commandHandler RenameB(cmd: Rename) { let p = P.get(cmd.id) }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080   serves: none
}
}`,
  // A handler `return` nested in a branch would not stop the statements after
  // it; only a trailing single-row guard may hold one.
  "loom.handler-return-not-last": `
system S {
  subdomain D { context Orders has handlers {
    aggregate Order has crud { total: int }
    queryHandler Q(n: int): int { if n > 0 { return 1 } else { return 2 } }
  } }
}`,
  // A command handler that answers a value must declare its result type.
  "loom.handler-return-untyped": `
system S {
  subdomain D { context Orders has handlers {
    aggregate Order has crud { total: int }
    commandHandler C(n: int) { return n }
  } }
}`,
  // A name that binds to nothing inside a `commandHandler` body — the handler
  // twin of `loom.workflow-unknown-name`.
  // A handler body that names a workflow — a workflow starts through its own
  // command route, never from a handler.
  "loom.handler-starts-workflow": repoOnly(`    aggregate Thing has crud { name: string }
    workflow Onboard {
      thingId: Thing id
      create(thingId: Thing id) { let t = Thing.get(thingId) }
    }
    commandHandler StartOnboard(tid: Thing id) {
      Onboard.create(tid)
    }`),
  "loom.handler-unknown-name":
    repoOnly(`    aggregate Thing has crud { name: string  operation rename(n: string) { name := n } }
    commandHandler RenameThing(tid: Thing id) {
      let t = Thing.get(tid)
      t.rename(Nowhere.label)
    }`),
  // An assignment in a `commandHandler` body — a handler has no state to write.
  "loom.handler-unrecognised-statement":
    repoOnly(`    aggregate Thing has crud { name: string  operation rename(n: string) { name := n } }
    commandHandler RenameThing(tid: Thing id) {
      let t = Thing.get(tid)
      let n = 1
      t.rename("x")
      n := 2
    }`),

  // A page `action` and a rendered component's `action` with one name, on a
  // phoenixLiveView ui: a LiveView dispatches every `phx-click` BY NAME, so the
  // lift would put two `handle_event("bump", …)` clauses in one module.
  "loom.heex-handler-name-collision": heexUi(`
    component Panel() {
      state { n: int = 0 }
      action bump() { n += 1 }
      body: Button { "inc", onClick: bump }
    }
    page Home {
      route: "/"
      state { m: int = 0 }
      action bump() { m += 7 }
      body: Stack { Panel(), Button { "page inc", onClick: bump } }
    }`),

  // The same lift's other limit: one host assign per component NAME is one
  // cell, so a `state`-declaring component rendered twice would have its two
  // instances move together.
  "loom.heex-stateful-component-reused": heexUi(`
    component Counter() {
      state { n: int = 0 }
      action bump() { n += 1 }
      body: Button { "inc", onClick: bump }
    }
    page Home { route: "/" body: Stack { Counter(), Counter() } }`),
  // A history read over an aggregate that keeps no trail (no `audited` command).
  "loom.history-not-audited": repoOnly(`    aggregate Thing has crud { name: string }
    queryHandler ThingHistoryCount(tid: Thing id): int {
      let h = Thing.history(tid)
      return h.count
    }`),
  // A history read in a command handler — it binds only in a queryHandler.
  "loom.history-read-placement": repoOnly(`    aggregate Thing has crud {
      name: string
      operation rename(n: string) audited { name := n }
    }
    commandHandler RenameThing(tid: Thing id) {
      let h = Thing.history(tid)
      let t = Thing.get(tid)
      t.rename("x")
    }`),
  // Two contexts one deployable hosts, each declaring an `Order` aggregate.
  "loom.hosted-type-name-collision": `
system S {
  subdomain D {
    context Sales has handlers {
      aggregate Order has crud { qty: int }
    }
    context Billing has handlers {
      aggregate Order has crud { amt: int }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource s { for: Sales, kind: state, use: pg }
  resource b { for: Billing, kind: state, use: pg }
  deployable d { platform: node, contexts: [Sales, Billing], dataSources: [s, b], serves: A, port: 4000 }
}`,
  "loom.i18n-duplicate": systemScope('  i18n { source: "en" }\n  i18n { source: "de" }'),
  "loom.i18n-source-invalid": systemScope('  i18n { source: "not a tag" }'),
  // `let r = o.hold()` whose result can be an error, never matched: nothing may
  // save the tentative change.
  // `X id` naming a value object: only aggregates and entity parts carry an id.
  "loom.id-target-not-identity": repoOnly(`    valueObject Pt { x: int }
    aggregate R has crud { p: Pt id }`),

  "loom.if-let-placement": repoOnly(`    aggregate Order has crud {
      code: string
      operation touch() { if let c = code { code := c } }
    }
   `),

  // The same statement in a PAGE action.  A page body is an expression tree —
  // a condition is a VALUE there — and no frontend emitter has a
  // statement-position conditional.
  "loom.if-stmt-page-body-unsupported": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
  } }
  ui WebApp {
    page Home {
      route: "/"
      state { n: int = 0 }
      action bump() {
        if n == 0 {
          n := 1
        }
      }
      body: Button { "Go", onClick: bump }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000   serves: none
}
  deployable app { platform: web design: mantine targets: api ui: WebApp port: 3001 }
}`,

  // M-T5.25 — an `ignoring` bypass written on a `group by` operand.  It parses
  // (a postfix chain admits the trailing clause anywhere an expression is
  // admissible), binds to the GROUPING expression, and is then dropped: the
  // read keeps applying every capability filter the author asked it to skip.
  "loom.ignoring-clause-placement":
    repoOnly(`    aggregate Order is softDeletable has crud { code: string  total: int }
    projection TotalsByCode {
      code: string
      orders: int
      from Order as o
      group by o.code ignoring softDeletable
      select code = o.code, orders = count()
    }`),
  "loom.ignoring-create-event-log":
    repoOnly(`    aggregate Note persistedAs: eventLog is timestamped {
      text: string
    }
    command C { text: string }
    commandHandler H(cmd: C): int {
      let n = Note.create(text: cmd.text) ignoring timestamped
      return 1
    }`),
  "loom.ignoring-create-missing-field":
    repoOnly(`    aggregate Note is timestamped, optimisticallyConcurrent has crud {
      text: string
    }
    command C { text: string }
    commandHandler H(cmd: C): int {
      let n = Note.create(text: cmd.text) ignoring timestamped
      return 1
    }`),
  "loom.ignoring-create-no-stamp":
    repoOnly(`    aggregate Note is optimisticallyConcurrent has crud {
      text: string
    }
    command C { text: string }
    commandHandler H(cmd: C): int {
      let n = Note.create(text: cmd.text) ignoring timestamped
      return 1
    }`),
  "loom.ignoring-create-tenant":
    repoOnly(`    aggregate Note is timestamped, optimisticallyConcurrent has crud {
      text: string
    }
    command C { text: string }
    commandHandler H(cmd: C): int {
      let n = Note.create(text: cmd.text) ignoring tenantOwned
      return 1
    }`),
  "loom.ignoring-send": repoOnly(`    command C { text: string }
    commandHandler H(cmd: C): int {
      send C { text: cmd.text } ignoring timestamped
      return 1
    }`),

  // An import after a declaration: imports head the file.
  "loom.import-misplaced": 'system S {}\nimport "other.ddd"\n',
  // A workflow instance read in a command handler — it binds only in a
  // queryHandler.
  "loom.instance-read-placement": repoOnly(`    aggregate Thing has crud { name: string }
    workflow Track {
      thingId: Thing id
      create(thingId: Thing id) by thingId { let t = Thing.get(thingId) }
    }
    commandHandler TouchThing(tid: Thing id) {
      let xs = Track.instances()
      let t = Thing.get(tid)
    }`),
  // An instance read of a workflow that keeps no instance rows (no
  // correlation key).
  "loom.instance-read-unobservable": repoOnly(`    aggregate Thing has crud { name: string }
    workflow Ping {
      create(tid: Thing id) { let t = Thing.get(tid) }
    }
    queryHandler PingCount(tid: Thing id): int {
      let xs = Ping.instances()
      return xs.count
    }`),

  // An integer literal the `INT` terminal cannot hold: `9007199254740993`
  // reaches the AST as `…92`, so the value the author wrote is already gone
  // before any emitter runs (M-T5.23).  The fixture writes it in a `derived`
  // body — the position where it survived all the way into emitted source.
  "loom.integer-literal-imprecise": `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud {
      name: string
      derived big: long = 9007199254740993
    }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
}`,
  // Ruling 178: a format code in backend domain code is refused — only a ui
  // page has the translation layer that renders one.
  "loom.interp-format-in-domain": `
system IcuDrop {
  subdomain S { context Sales {
    aggregate Order has crud {
      qty: int
      derived label: string = \`{qty, plural, one {# item} other {# items}}\`
    }
  } }
}`,
  // A plural with no `other` branch: no ICU runtime can render it.
  "loom.interp-format-invalid": `
system IcuInvalid {
  subdomain S { context Sales {
    aggregate Order has crud { qty: int }
  } }
  ui Web {
    page Home(count: int) { route: "/:count"
      body: Text { \`You have {count, plural, one {# order}}\` }
    }
  }
}`,
  // Ruling 178: a format pattern is the fixed token set; `yy` is not in it.
  "loom.intrinsic-format-pattern": `
system FmtPattern {
  subdomain S { context Sales {
    aggregate Order has crud {
      placed: date
      derived label: string = placed.format("yy-MM-dd")
    }
  } }
}`,
  // The parse service's internal conversion called from authored code.
  "loom.intrinsic-parse": `
system ParseName {
  subdomain S { context Sales {
    aggregate Order has crud {
      qty: int
      raw: string
      operation read() { let r = raw.uncheckedInt() }
    }
  } }
}`,
  "loom.invariant-guard-not-bool": orderTypes("invariant total > 0 when total"),
  "loom.invariant-not-bool": orderTypes("invariant name"),

  // A member read off an event-handler parameter nothing types (`e.count`): the
  // member would type as a guessed `string`.
  "loom.lambda-param-type-unknown": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
  } }
  api Api has routes(of: D)
  ui WebApp {
    api C: Api
    page Home {
      route: "/"
      state { count: int = 0 }
      body: Stack { Button { "Go", onClick: e => { precondition e.count >= 0 } } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable app { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  "loom.language-term-duplicate": requirements(
    "language L { term Thing { plural: Things } term Thing { plural: Thingz } }",
  ),
  "loom.language-term-property-unknown": requirements("language L { term Thing { avoid: Item } }"),
  "loom.language-term-value-invalid": requirements(
    'language L { term Thing { plural: "Things" } }',
  ),
  "loom.let-type-mismatch": orderOps('operation bad() { let n: int = "x" }'),
  // A locator matcher (`toHaveText` / `toHaveCount` / `toBeVisible`) reads a
  // DOM node, so its receiver has to be a field read on a row the test has on
  // screen.  Anything else used to validate clean and then kill
  // `generate system` from `renderExpectStmt` (audit 2026-09-03 F6); a plain
  // string literal is the smallest receiver that can never be a locator.
  "loom.link-arg-type": uiMembers(
    'page P(n: int) { route: "/p/:n"  body: Anchor { "x", to: P("a") } }',
  ),
  "loom.link-args": uiMembers('page P(n: int) { route: "/p/:n"  body: Anchor { "x", to: P() } }'),
  "loom.link-navlink-label": uiMembers(
    'page P { route: "/p"  title: "P" + "x"  body: Nav { NavLink { P() } } }',
  ),
  "loom.link-navlink-params": uiMembers(
    'page P(n: int) { route: "/p/:n"  title: "P"  body: Nav { NavLink { P(1) } } }',
  ),
  "loom.link-navlink-target": uiMembers(
    'page P { route: "/p"  title: "P"  body: Nav { NavLink { label: "x" } } }',
  ),
  "loom.link-no-route": uiMembers('page P { body: Anchor { "x", to: P() } }'),
  "loom.link-params-undeclared": uiMembers(
    'page P { route: "/p/:n"  body: Anchor { "x", to: P() } }',
  ),
  "loom.link-position": uiMembers('page P { route: "/p"  body: Text { P() } }'),
  "loom.link-unknown-page": uiMembers(
    'page P { route: "/p"  body: Anchor { "x", to: Admin.Nope() } }  area Admin { page Q { route: "/q"  body: Text { "q" } } }',
  ),
  "loom.locator-matcher-receiver": repoOnly(`    aggregate Thing has crud { name: string }
    test "a locator matcher needs a page read" for Thing {
      expect("x").toHaveText("x")
    }`),
  // A `softDeletable` aggregate that keeps `crud`'s canonical destroy —
  // `DELETE /{id}` is a hard delete, documented but rarely what was meant.
  "loom.loop-gate-not-implied": repoOnly(`    enum Status { Open, Resolved, Closed }
    aggregate Ticket has crud {
      status: Status immutable
      age: int
      operation close() when status == Resolved { status := Closed }
    }
    criterion Stale() of Ticket = this.age > 30
    workflow Sweep {
      create(n: int) {
        let ts = Ticket.all(Stale(), page: { offset: n, limit: 100 })
        for t in ts { t.close() }
      }
    }`),
  "loom.macro-arg-duplicate": uiWith("scaffoldAggregate(of: Thing, of: Thing)"),
  "loom.macro-arg-kind-mismatch": uiWith(`scaffoldAggregate(of: "Thing")`),

  "loom.macro-arg-missing": uiWith("scaffoldAggregate()"),
  "loom.macro-positional-arg":
    "system S { subdomain M { context C {\n  aggregate Order has softDelete(Org) { code: string }\n} } }",
  // `crud` is a macro: `is` names capabilities, so the wrong word is refused.
  "loom.macro-word-mismatch":
    "system S { subdomain M { context C {\n" + "  aggregate Order is crud { code: string }\n} } }",
  // A collection op is an EXPRESSION: its lambda body renders through the
  // expression renderer, so a primitive there emits as a bare function call
  // (`Card(Text(i.name))`) that nothing imports.  `For { each: … }` is the
  // slot that renders markup.
  "loom.markup-primitive-in-collection-lambda": uiPage(
    `QueryView { of: Item.all, data: rows => Stack { rows.map(i => Card { Text { i.sku } }) } }`,
  ),
  // One masked write accepted where it is made.
  "loom.mask-exposed": `
system S {
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate P has crud {
      cost: int mask unless currentUser.role == "a"
      note: int
      operation copy() { note := exposed(cost) }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required }
}`,
  "loom.mask-exposed-nothing": `
system S {
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate P has crud {
      cost: int mask unless currentUser.role == "a"
      note: int
      operation copy() { note := exposed(note) }
    }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required }
}`,
  // A value computed from a masked field in a handler's result.
  "loom.mask-flow": `
system S {
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate P has crud { cost: int? mask unless currentUser.role == "a" }
    query Q { p: P id }
    queryHandler H(q: Q): int? { let p = P.get(q.p)  return p.cost }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required }
}`,
  // The key a projection is read by.
  "loom.mask-row-field": `
system S {
  subdomain M { context C has handlers {
    event Used { p: P id  n: int }
    aggregate P has crud { name: string }
    projection Uses keyed by p { p: P id secret  n: int  on(e: Used) { n := e.n } }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 }
}`,
  "loom.mask-unless-not-bool": orderTypes("masked: string  mask unless total"),
  "loom.mask-value-object-field": `
system S {
  subdomain M {
    context C has handlers {
      valueObject Contact { city: string  phone: string secret }
      event Moved { to: Contact }
    }
  }
  storage pg { type: postgres }
  resource s { for: C, kind: state, use: pg }
  deployable d { platform: node  contexts: [C]  dataSources: [s]  port: 3000 }
}
`,
  "loom.match-duplicate-variant": unionMatch(
    `Order o => { message := o.code }, Order p => { message := p.code }, NotFound => { message := "" }`,
  ),

  // The `match { … }` shape rules, and the `expect(<actual>).<matcher>(…)`
  // vocabulary's arity / placement / literal rules.  `matcherTest(...)` puts
  // one `expect` in an in-process `test` block; the two tier-restricted forms
  // need the opposite tier, so they carry their own source.
  "loom.match-empty": orderTypes("derived b: string = match { }"),
  "loom.match-no-else": orderTypes('derived a: string = match { total > 0 => "hi" }'),
  "loom.match-non-exhaustive": unionMatch(`Order o => { message := o.code }`),
  // The AST-level subject rule: a call subject is refused before its type is
  // asked, so a by-id read (no union at all) reaches it.
  "loom.match-subject-not-simple": repoOnly(`    error NotFound { resource: string }
    aggregate Order has crud { code: string }
    workflow resolve {
      create(id: Order id) {
        let label = match Order.get(id) { Order o => o.code, NotFound => "" }
      }
    }`),

  "loom.match-unknown-variant": unionMatch(
    `Order o => { message := o.code }, Other x => { message := x.resource }, else => { message := "" }`,
  ),
  "loom.matcher-arity": matcherTest('expect("x").toBe("x", "y")'),
  // Both `#slug`s of the tier restriction: `toBeSameInstant` and
  // `toThrow(<status>)` are wire-level and refused OUTSIDE a `test e2e`.
  "loom.matcher-e2e-only": matcherTest('expect("x").toBeSameInstant("y")'),
  "loom.matcher-type-mismatch": repoOnly(`    aggregate Order has crud {
      code: string
      test "t" { let o = Order.create(code: "a")  expect(o.code).toBe(1) }
    }`),
  "loom.matches-arity": matcherTest('expect("x").matches("a", "b")'),
  "loom.matches-invalid-regex": matcherTest('expect("x").matches("[A-Z")'),
  "loom.matches-named-arg": matcherTest('expect("x").matches(pattern: "a")'),
  "loom.matches-not-literal": matcherTest('expect("x").matches(1)'),
  // An operation reusing a field's name: one member namespace per aggregate.
  "loom.member-name-collision": repoOnly(`    aggregate Thing has crud {
      qty: int
      operation qty(n: int) { qty := n }
    }
   `),
  "loom.member-not-callable": orderOps("operation p() { tag.label() }"),
  // An invented member on a receiver the LANGUAGE layer types as `unknown`
  // (a `let` bound from a list literal), so the AST member check stands down
  // and only the IR backstop sees it. Before #3133 node emitted `…[0].nope`.
  "loom.member-unresolved": `
system MemberBackstop {
  subdomain S { context C {
    valueObject Addr { street: string }
    aggregate Task has crud {
      title: string
      addr: Addr
      operation probe() {
        let xs = [this.addr]
        title := xs.first().nope
      }
    }
  } }
}`,
  "loom.migration-enum-value-form": `
enum Status { Open, Closed }
${systemScope("")}
migration "m" { Status.Draft := Open }`,
  "loom.migration-enum-value-unknown": `
enum Status { Open, Closed }
${systemScope("")}
migration "m" { Status.Draft -> Pending }`,
  // A backfill expression outside the SQL-renderable subset: a call.
  "loom.migration-expr-invalid": `
system S {
  subdomain M { context C has handlers {
    aggregate Order has crud { label: string  code: string }
  } }
}
migration "fill-code" { Order.code := label.toUpper() }`,
  // Two contexts on one database whose references hold a foreign key into each
  // other: neither chain can create its tables first.
  "loom.migration-fk-cycle": `
system S {
  subdomain Sub {
    context A has handlers {
      aggregate Left has crud { right: B.Right id? }
    }
    context B has handlers {
      aggregate Right has crud { left: A.Left id? }
    }
  }
  api Api has routes(of: Sub)
  storage pg { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg }
  deployable d { platform: node contexts: [A, B] dataSources: [aState, bState] serves: Api port: 3000 }
}`,

  "loom.migration-move-across-databases": `
system S {
  subdomain D1 { context A { aggregate Keep has crud { name: string } } }
  subdomain D2 { context B { aggregate Note has crud { name: string } } }
  deployable one { platform: node, contexts: [A], port: 3000, serves: none
}
  deployable two { platform: node, contexts: [B], port: 3001, serves: none
}
}
migration "m" { A.Note -> B.Note }`,
  "loom.migration-move-across-deployable-databases": `
system S {
  subdomain D {
    context A { aggregate Keep has crud { name: string } }
    context B { aggregate Note has crud { name: string } }
  }
  storage pg { type: postgres }
  storage pg2 { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg2 }
  deployable d { platform: node, contexts: [A, B], dataSources: [aState, bState], port: 3000, serves: none }
}
migration "m" { A.Note -> B.Note }`,
  "loom.migration-step-ambiguous": `
system S {
  subdomain D {
    context A has handlers { aggregate Thing has crud { name: string }  }
    context B has handlers { aggregate Thing has crud { name: string } }
  }
}
migration "m" { Old -> Thing }`,
  "loom.migration-step-target-missing": `${systemScope("")}
migration "m" { Gone -> Missing }`,
  // Migration table steps (`Old -> New`, `A.Old -> B.New`), resolved on the
  // merged IR: a context the model lacks, a target it lacks, a name two
  // contexts declare, and a move between modules on different databases.
  "loom.migration-step-unknown-context": `${systemScope("")}
migration "m" { C.Thing -> Nowhere.Thing }`,

  // The state-controlled shell and the operation-form dialog do not combine on
  // react / vue / svelte / flutter — the WHOLE modal becomes a comment
  // (F2-CFE-12).  Angular, Feliz and HEEx render it, so the gate is per-target.
  "loom.modal-controlled-op-form-unsupported": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud {
      name: string
      operation activate() { }
    }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home {
      route: "/"
      state { shown: bool = false }
      body: Modal { open: shown, OperationForm { of: Thing, op: activate } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // `Home` references `Status`, declared by neither it nor the system level but by
  // both `Alpha` and `Beta`: the implicit form labels have no single owner.
  "loom.model-text-implicit-ambiguous": `
system S {
  subdomain D {
    context Alpha has handlers { aggregate Widget has crud { n: int } enum Status { On, Off } }
    context Beta has handlers { aggregate Gadget has crud { n: int } enum Status { Up, Down } }
    context Home has handlers { aggregate Hub has crud { s: Status } }
  }
  ui WebApp has scaffold(subdomains: [D]) { }
}`,
  "loom.model-text-in-template": uiPage("Text { `All {plural(Item)}` }"),
  "loom.model-text-outside-ui": repoOnly(`    aggregate Item has crud {
      sku: string
      derived caption: string = label(Item)
    }
   `),
  "loom.model-text-plural-member": uiPage(`Text { plural(Item.sku) }`),
  // `label(…)` / `plural(…)` model text (i18n identity keys): a path naming no
  // model element, a plural of a member, a call outside every page/component
  // body, and a call spliced into a template.
  "loom.model-text-unresolved": uiPage(`Text { label(Item.nope) }`),
  // `money` deserialises client-side to a \`Decimal\` object, which is not a
  // renderable node — the emitted frontend fails its OWN typecheck.
  "loom.money-in-text-slot": uiPage(
    `QueryView { of: Item.all, data: rows => For { each: rows, i => Text { i.price } } }`,
  ),

  // A `money("…")` literal whose string is not a decimal.  One grammar rule now
  // serves both `money("10.50")` (the literal) and `money(x)` (the conversion)
  // — see `src/language/money-literal.ts` — and the STRING arm is checked as a
  // literal rather than run through the conversion table, because the string
  // reaches each backend's precise-decimal constructor verbatim (M-T9.60).
  "loom.money-literal-malformed": repoOnly(`    aggregate Invoice has crud {
      subtotal: money
      derived floor: money = money("USD 2.50")
    }
   `),
  // A sort on a Money amount that no earlier `.currency` term splits.
  "loom.money-sort-mixed-currency": `
system MoneySort {
  subdomain B {
    context Billing {
      aggregate Invoice has crud { total: Money }
      criterion Any() of Invoice = true
      retrieval Biggest() of Invoice { where Any()  sort: [total desc] }
    }
  }
}`,
  // Two complete `system { }` blocks and NO top-level members — the shape that
  // slipped past the fold-triggered composition check, because with nothing to
  // fold it returned before ever counting systems (F36).  The smallest system
  // pair that parses; the diagnostic lands on the SECOND one.
  "loom.multiple-systems": `
system Alpha {
  subdomain S { context Ops {
    aggregate Job { name: string }
  } }
}

system Beta {
  subdomain T { context Other {
    aggregate Task { title: string }
  } }
}`,
  "loom.named-lifecycle-dropped": deployed(`      aggregate Order {
        code: string
        create(code: string) { code := code }
        create draft(code: string) { code := code }
      }`),

  "loom.not-found-placement": repoOnly(`    aggregate Order has crud {
      code: string
      operation touch() { notFound }
    }
   `),

  "loom.not-found-unreachable": repoOnly(`    aggregate Order has crud { code: string }
    commandHandler Touch(code: string) {
      notFound
      precondition code != ""
    }`),
  "loom.not-throw-invalid": matcherTest('expect("x").not.toThrow()'),

  // Every member of a `T?` (field, property, intrinsic, collection op) is an
  // unguarded deref every backend emits bare (`this.path.length` over a
  // `string | null`).  The guarded form —
  // `this.path != null ? this.path.length : 0` — narrows and passes.
  "loom.nullable-receiver": repoOnly(`    aggregate Thing has crud {
      path: string?
      size: int
      operation measure() { size := this.path.length }
    }
   `),
  "loom.observe-body-effect": repoOnly(`    event Bumped is tenantOwned { by: int }
    aggregate Order has crud {
      qty: int
      observe onUpdate when exists Order as o where o.qty == qty { emit Bumped { by: 1 } }
    }
   `),
  "loom.observe-body-statement": repoOnly(`    aggregate Order has crud {
      qty: int
      observe onUpdate { qty := 1 }
    }
   `),
  "loom.observe-event-log":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      observe onUpdate { emit Opened { account: id, owner: owner } }
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
   `),
  "loom.observe-frozen-public-only": `
system S { subdomain M { context C {
  aggregate Order is changeAudited { code: string }
} }
storage pg { type: postgres }
resource st { for: C, kind: state, use: pg }
deployable d { platform: dotnet contexts: [C] dataSources: [st] serves: none port: 4000 } }`,
  "loom.observe-persisted-on-create": repoOnly(`    event Bumped is tenantOwned { by: int }
    aggregate Order has crud {
      qty: int
      observe onCreate { emit Bumped { by: persisted.qty } }
    }
   `),
  "loom.observe-persistence-unsupported": `
system P {
  subdomain D { context Orders has handlers {
    event Bumped is tenantOwned { by: int }
    aggregate Order has crud {
      qty: int
      observe onUpdate { emit Bumped { by: qty } }
    }
  } }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node { persistence: mikroorm } contexts: [Orders] dataSources: [st] port: 3000   serves: none
}
}`,
  // `OperationForm { of:, op: }` names no record, so every frontend targets the
  // page's route `:id` — on a route that declares none it submits an empty id.
  "loom.op-form-needs-route-id": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Item has crud { name: string  operation activate() { } }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page A { route: "/a"  body: Stack { OperationForm { of: Item, op: activate } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  "loom.operation-self-call": orderOps("operation p() { p() }"),

  // The expression type-checker's own refusals: the two operator arms, the
  // three `string(x)` / `decimal(x)` conversion arms, and the six leaf checks
  // on a property / invariant / derived / default.
  "loom.operator-non-bool-operands": orderTypes("derived bad: bool = total && name"),
  "loom.operator-operand-mismatch": orderTypes("derived bad: string = total + flag"),
  // Two `CreateForm`s on ONE page, over DIFFERENT aggregates.  React/Svelte
  // emit the pack's bare `create` / `form` / `register` / `handleSubmit` twice
  // in one scope (TS2300); Vue dedupes the declarations and COMPILES, so the
  // second form silently submits the first form's mutation with the first
  // form's schema.  (Angular scopes those locals by aggregate and would need
  // the SAME aggregate twice — the fixture uses react, where the shape fires.)
  "loom.page-form-locals-unsupported": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
    aggregate Note has crud { text: string }
  } }
  api Api has routes(of: D)
  ui WebApp {
    api C: Api
    page Home {
      route: "/"
      body: Stack { CreateForm { of: Order }, CreateForm { of: Note } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable app { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,

  // --- page-body / gate shapes that used to reach CODEGEN (audit D2/D3/D4) --
  // `permissions.<name>` is a subdomain-scoped catalogue reference; a `ui` is
  // declared outside the subdomain that owns it, so the name does not resolve
  // and no frontend can evaluate the gate.  Before the check this reached
  // `renderGateExpr`, which threw a bare JS `Error` with no code and no page.
  "loom.page-gate-not-client-evaluable": `
system S {
  user { id: string  role: string  permissions: string[] }
  subdomain Warehouse {
    permissions { manage }
    context Stock has handlers {
      aggregate Item has crud { sku: string }
    }
  }
  api StockApi has routes(of: Warehouse)
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  deployable api {
    platform: node
    contexts: [Stock]
    dataSources: [st]
    serves: StockApi
    auth: required
    port: 8080
  }
  ui WebApp {
    api Warehouse: StockApi
    page Secret {
      route: "/secret"
      requires currentUser.role.startsWith("staff")
      body: Stack { Text { "hi" } }
    }
  }
  deployable web {
    platform: web design: mantine
    targets: api
    auth: ui
    ui: WebApp { Warehouse: api }
    port: 3001
  }
}`,
  // `Stat(label, value)` is a fixed two-slot shape, not a children container —
  // a third positional is rendered by no design pack (A7's arity half).
  "loom.page-primitive-extra-children": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home { route: "/"  body: Stat { "Revenue", "10", Text { "extra" } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,

  // A named argument no emitter reads: `Card`'s caption is positional 0, so
  // `title:` — and the content it carries — vanishes from every frontend
  // without even reaching the message catalog (the named-arg half of A7).
  "loom.page-primitive-unknown-arg": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home { route: "/"  body: Card { title: "Caption", Text { "body" } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // A closed-vocabulary argument VALUE: `variant:` accepts primary/secondary/
  // ghost, and every pack's template falls to `ghost` for anything else — so
  // `"filled"` (the value this repo's own primitive reference used) rendered a
  // borderless text button where a primary action was written.
  "loom.page-primitive-unknown-arg-value": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home { route: "/"  body: Button { "Save", variant: "filled" } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  "loom.page-property-duplicate": uiMembers(
    'page P { route: "/a"  route: "/b"  body: Stack { Text { "hi" } } }',
  ),
  // A member off an explicitly-paged `QueryView` binding that the paged
  // envelope does not carry.
  "loom.page-unlinked": uiMembers('page ThingView { route: "/things/:id"  body: Text { "t" } }'),
  "loom.paged-envelope-unknown-member": uiPage(
    `QueryView { of: Catalog.Item.all, paged: true, data: rows => Text { rows.frob } }`,
  ),
  // The whole-collection read in a paged handler over an event-log aggregate.
  "loom.paged-list-unsupported": `
system S {
  subdomain M { context C has handlers {
    aggregate P persistedAs: eventLog has crud { name: string }
    queryHandler ListPs(): P paged { let r = P.all()  return r }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080   serves: none
}
}`,
  // A `paged` queryHandler over a named RETRIEVAL — no backend emits it (item 7
  // of the 2026-09-28 eval-closure review: it used to crash `generate`).
  // A paged find's own `page` parameter: the paged read adds a `page` query
  // control of its own, so the key would arrive twice and every generated
  // repository signature would declare `page` twice.
  "loom.paged-param-reserved": `
system PagedParam {
  subdomain S { context Shop {
    aggregate Thing has crud { rank: int }
    criterion ThingsByRank(page: int) of Thing = this.rank == page
    queryHandler ListThingsByRank(page: int): Thing paged {
      let r = Thing.all(ThingsByRank(page))
      return r
    }
  } }
}`,

  "loom.paged-query-handler-shape": `
system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order has crud { code: string  region: string }
    criterion InRegion(rgn: string) of Order = region == rgn
    retrieval ByRegion(rgn: string) of Order { where InRegion(rgn)  sort: [code asc] }
    queryHandler ListViaRetrieval(rgn: string): Order paged {
      let tag = "x"
      let r = Order.all(ByRegion(rgn))
      return r
    }
  } }
}`,
  // V2 — a default on a callable site whose lowerer drops it.
  "loom.param-default-unsupported": repoOnly(`    aggregate Thing has crud { n: int }
    domainService Calc {
      operation twice(x: int = 3): int { return x * 2 }
    }`),
  "loom.parameter-default-type-mismatch": orderTypes(
    'operation withDefault(n: int = "x") { total := total + n }',
  ),
  // A mistyped platform.  `loom.parse-error` is the code `src/api/report.ts`
  // stamps on Langium's `parsing-error`, and the wording it carries is
  // `src/language/parse-errors.ts`'s — the closed-set "did you mean" that
  // replaced chevrotain's numbered token-sequence dump.
  "loom.parse-error": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  ui WebApp has scaffold(subdomains: [Sub]) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
  deployable web { platform: reactt, targets: api, ui: WebApp, port: 3001 }
}`,
  // `partnership` with no tenancy block: there are no tenants to link.
  "loom.partnership-no-tenancy": `
system S {
  user { id: string  permissions: string[] }
  subdomain M {
    permissions { manage }
    context C { aggregate Org { name: string }  aggregate Partner has partnership(manage: manage) { note: string? } }
  }
}`,
  // `partnership` applied by hand instead of through the tenancy block.
  "loom.partnership-not-bound": `
system S {
  user { id: string  tenantId: string  permissions: string[] }
  subdomain M {
    tenancy using Org
    permissions { manage }
    context C {
      aggregate Org { name: string }
      aggregate Partner is tenantOwned, has partnership(manage: manage) { note: string? }
      policy { write Org requires currentUser.permissions.contains(permissions.manage) }
    }
  }
}`,
  // The bound aggregate is not tenant-owned: a partnership is a row in each tenant.
  "loom.partnership-not-tenant-owned": `
system S {
  user { id: string  tenantId: string  permissions: string[] }
  subdomain M {
    permissions { manage }
    tenancy using Org { partnership using Partner(manage: manage) }
    context C {
      aggregate Org { name: string }
      aggregate Partner { note: string? }
      policy { write Org requires currentUser.permissions.contains(permissions.manage) }
    }
  }
}`,
  // Only a command or query record may name a field `id`.
  "loom.payload-id-field": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    payload Note { id: P id  text: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080   serves: none
}
}`,
  // A response record field must name a readable member of its aggregate.
  "loom.payload-response-field": `
system S {
  user { id: string  role: string }
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    response PResponse { name: string  nickname: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required   serves: none
}
}`,
  // A bare permission name no subdomain catalogue holds.
  "loom.permission-unknown":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin  clerk grants [ordersRead] }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    "      policy { read Order requires currentUser.permissions.contains(ordersWrite) }\n" +
    "    } }\n" +
    "}",
  "loom.persisted-table-collision": repoOnly(`    aggregate Sweep has crud { at: datetime }
    event Tick is tenantOwned { sweep: Sweep id }
    workflow sweep { sweep: Sweep id  create(t: Tick) by t.sweep { } }`),
  // An aggregate whose derived table (`_ledgers`) lands in the runtime's
  // reserved `_` namespace.
  "loom.persisted-table-reserved": `
system S {
  subdomain M { context C has handlers {
    aggregate _Ledger has crud { label: string }
  } }
}`,
  "loom.platform-unknown": topology('deployable web { platform: "frobnicator" port: 3001 }'),
  "loom.platform-version-unknown": topology(
    'deployable api2 { platform: "node@v999" contexts: [Orders] dataSources: [st] serves: none port: 3002 }',
  ),

  // A share rule whose `exists` row is not tied to the shared row's tenant.
  "loom.policy-cross-tenant-unanchored": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      aggregate DocShare is tenantOwned has crud { doc: Doc id  grantee: string }
      policy {
        allow on Doc as d where exists DocShare as s where s.doc == d.id && s.grantee == currentUser.tenantId
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // Eval item 39 / ruling D9: a policy called from a context that does not declare it.
  "loom.policy-out-of-scope": `
system S {
  roles { admin }
  user { id: guid  role: string }
  subdomain D {
    context A has handlers {
      policy IsAdmin(): bool = currentUser.role == admin
      aggregate Foo { n: int  operation bump() requires IsAdmin() { n := n + 1 } }
    }
    context B has handlers {
      aggregate Bar { n: int  operation bump() requires IsAdmin() { n := n + 1 } }
    }
  }
  storage pg { type: postgres }
  resource st { for: A, kind: state, use: pg }
  resource st2 { for: B, kind: state, use: pg }
  deployable api { platform: node contexts: [A, B] dataSources: [st, st2] port: 3000 auth: required   serves: none
}
}`,
  // `own` on an aggregate without `auditable`.
  "loom.policy-own-no-creator": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      policy { allow own on Doc }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // Ruling D1 — an event starter reaches a claims gate with no `isSystem`
  // disjunct: the system principal it runs as can never pass it.
  // The policy read gate runs before the load, so it may read only
  // `currentUser` and constants — a row field there is refused.
  "loom.policy-read-gate-not-current-user": `
system S {
  user { id: guid  role: string }
  subdomain D { context Vault has handlers {
    aggregate Secret { body: string  open: bool }
    policy { read Secret requires open == true }
  } }
}`,
  // Two read scopes that reach each other through `exists`.
  "loom.policy-row-cycle": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate A is tenantOwned has crud { key: string }
      aggregate B is tenantOwned has crud { key: string }
      policy {
        allow on A as a where exists B as b where b.key == a.key
        allow on B as b where exists A as a where a.key == b.key
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // A row rule that never reads the row.
  "loom.policy-row-not-queryable": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      policy { allow on Doc as d where currentUser.role == admin }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // A rung (`allow on X when …`) on tenant data: it is valid on the registry only.
  "loom.policy-rung-not-registry": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      policy { allow on Doc when currentUser.role == admin }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // A row rule on a TPH concrete.
  "loom.policy-scope-inheritance-unsupported": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      abstract aggregate Doc inheritanceUsing: sharedTable is tenantOwned { title: string }
      aggregate Memo extends Doc is tenantOwned has crud { body: string }
      policy { allow on Memo as m where m.body == currentUser.role }
      policy { write Org requires currentUser.role == admin }
    }
  }
  storage pg { type: postgres }
  resource cState { for: C, kind: state, use: pg, inheritanceUsing: { Doc: sharedTable } }
}`,
  // `allow share` on an aggregate that is not `shareable`.
  "loom.policy-share-not-shareable": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      policy { allow share on Doc }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,

  // `read` heads the gate rule as an identifier, not a keyword, so any word
  // parses there — and every word but `read` is refused by name.
  "loom.policy-unknown-rule": `
system S {
  user { id: guid  role: string }
  subdomain D { context Vault has handlers {
    aggregate Secret { body: string }
    policy { view Secret requires true }
  } }
}`,
  // A `when` that is not a claim comparison.
  "loom.policy-when-not-caller-only": `
system S {
  roles { a admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      policy { allow local on Doc when currentUser.role == a && 1 > 0 }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // Two adapters bound to one port in one deployable.
  "loom.port-ambiguous": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    port Gateway { read quote(amount: int): int }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  adapter Fake for Billing.Gateway
  adapter Other for Billing.Gateway
  deployable d { platform: node, contexts: [Billing], dataSources: [st], adapters: [Fake, Other], serves: A, port: 4000 }
}`,
  // A port called from an aggregate operation, where no adapter is in scope.
  "loom.port-call-placement": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    port Gateway { read quote(amount: int): int }
    domainService Calc { operation total(x: int): int { return Gateway.quote(amount: x) } }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  deployable d { platform: node, contexts: [Billing], dataSources: [st], serves: A, port: 4000 }
}`,
  // A port operation marked neither `read` nor `effect`.
  "loom.port-op-kind": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    port Gateway { fetch quote(amount: int): int }
  } }
}`,
  // A port operation taking an aggregate.
  "loom.port-type-not-allowed": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    port Gateway { read quote(amount: int): int }
    port Store { effect keep(inv: Invoice): bool }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  deployable d { platform: node, contexts: [Billing], dataSources: [st], serves: A, port: 4000 }
}`,
  // A node deployable hosting a port with no adapter bound.
  "loom.port-unbound": `
system S {
  subdomain D { context Billing has handlers {
    aggregate Invoice has crud { email: string }
    port Gateway { read quote(amount: int): int }

  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  deployable d { platform: node, contexts: [Billing], dataSources: [st], serves: A, port: 4000 }
}`,
  "loom.precondition-not-bool": orderOps("operation p() { precondition name }"),
  // A projection over an abstract aggregate no concrete extends: it has no
  // polymorphic read, so there is no repository to read it through.
  "loom.projection-abstract-source-unsupported": `
system S {
  subdomain Sales { context Orders has handlers {
    abstract aggregate Unit { code: string }
    projection Codes {
      code: string
      from Unit as u
      select code = u.code
    }
  } }
  api Api has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg, inheritanceUsing: { Unit: sharedTable } }
  deployable d { platform: node contexts: [Orders] dataSources: [st] serves: Api port: 3000 }
}`,

  // A running total over an optional field with nothing to start from.
  "loom.projection-accumulate-optional": `
system AccumOptional {
  subdomain S { context C {
    aggregate Order has crud { code: string }
    published event OrderPlaced is tenantOwned { order: Order id, n: int }
    projection Board keyed by order {
      order: Order id
      seen: int?
      on(e: OrderPlaced) { seen += e.n }
    }
  } }
}`,
  // Declared names differ only in case, so the namespace gate above passes —
  // but both derive the table `sweeps`.
  // `count` takes no column; the grouped select passes one.
  "loom.projection-aggregate-arity":
    repoOnly(`    aggregate Ticket has crud { queue: string  breached: bool }
    projection ByQueue { queue: string  breached: int
      from Ticket as t
      group by t.queue
      select queue = t.queue, breached = count(t.breached) }`),

  // A declared row field whose type disagrees with the aggregation filling it
  // (M-T5.24): `avg` over a MONEY column is money, and the declaration says
  // `decimal` — which is what every backend's coercion reads, so the exact
  // money mean would have shipped as a lossy float64 JSON number.  The fixture
  // uses `avg` specifically because that is the operator the retype moved; a
  // `sum` mismatch fires the same arm.
  "loom.projection-aggregate-type-mismatch": `
system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order has crud { code: string  total: money }
    projection SalesTotals {
      avgTotal: decimal
      from Order as o
      select avgTotal = avg(o.total)
    }
  } }
  api Api has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d { platform: node contexts: [Orders] dataSources: [st] serves: Api port: 3000 }
}`,

  // A query-time projection whose direct-table arm aggregates a field that has
  // no column: the source is `shape: document`, so `total` lives inside the
  // `data` jsonb blob and `sum(o.total)` names nothing.  Universal, not
  // per-backend — every backend emitted the missing reference.
  "loom.projection-columnless-source": `
system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order shape: document, has crud { code: string  total: int }
    projection OrderVolume {
      revenue: int
      from Order as o
      select revenue = sum(o.total)
    }
  } }
  api Api has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg, shape: { Order: document } }
  deployable d { platform: node contexts: [Orders] dataSources: [st] serves: Api port: 3000 }
}`,

  // A per-row query-time projection reading another context's aggregate on a
  // backend that synthesises the source find only in the aggregate's context.
  "loom.projection-cross-context-source-unsupported": `
system S {
  subdomain D {
    context Orders has handlers {
      aggregate Order has crud { code: string  total: int }
    }
    context Reports has handlers {
      projection Codes {
        code: string
        from Order as o
        select code = o.code
      }
    }
  }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: node contexts: [Orders, Reports] dataSources: [st] serves: Api port: 3000 }
}`,

  // A ROW COUNT over a `shape: document` source — which the column gate above
  // deliberately allows, since a document table does have an `id` column —
  // whose aggregate is read-filtered by `tenantOwned` + `softDeletable`.  Those
  // predicates name `tenant_id` / `is_deleted`, which the `(id, data, version)`
  // triple has not: four backends emit the missing reference and EF Core emits
  // no filter at all, counting every tenant's rows.
  "loom.projection-document-source-capability-filtered": `
system S {
  user { id: guid  org: string }
  subdomain Sales { tenancy using Tenant context Orders has handlers {
    aggregate Tenant has crud { slug: string }
    aggregate Order shape: document, is tenantOwned, softDeletable has crud { code: string }
    projection OrderVolume {
      rows: int
      from Order as o
      select rows = count()
    }
    policy { write Tenant requires currentUser.isSystem }
  } }
  api Api has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg, shape: { Order: document } }
  deployable d { platform: node contexts: [Orders] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`,
  // A required fold column whose type has no zero and that declares no default.
  "loom.projection-field-no-start": `
system NoStart {
  subdomain S { context C {
    aggregate Order has crud { code: string }
    published event OrderPlaced is tenantOwned { order: Order id, at: datetime }
    projection Board keyed by order {
      order: Order id
      placedAt: datetime
      on(e: OrderPlaced) { placedAt := e.at }
    }
  } }
}`,
  // A fill step naming no projection.
  "loom.projection-fill-invalid": `migration "add-board" { Missing empty }
${repoOnly("    aggregate Thing has crud { name: string }")}`,
  // A projection joining a context of another subdomain (row 504).
  "loom.projection-foreign-source": `
system P {
  subdomain A { context Customers has handlers { aggregate Customer has crud { name: string } } }
  subdomain B {
    context Reports {
      projection Names { n: int  from Customers.Customer as c  select n = count() }
    }
  }
}`,
  // A fold assigning its own key: the row is created with the routing key.
  "loom.projection-key-assign": `
system KeyAssign {
  subdomain S { context C {
    aggregate Order has crud { code: string }
    published event OrderPlaced is tenantOwned { order: Order id }
    projection Board keyed by order {
      order: Order id
      placed: bool
      on(e: OrderPlaced) { order := e.order  placed := true }
    }
  } }
}`,
  // A projection's key is how a row is addressed, so it cannot be masked.
  "loom.projection-mask-invalid": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    context C has handlers {
      aggregate P has crud { name: string  operation go() { emit Went { p: this.id } } }
      event Went { p: P id }
      projection Seen keyed by p {
        p: P id mask unless currentUser.role == admin
        on(w: Went) { p := w.p }
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required   serves: none
}
}`,
  // A sum of a Money amount that no group-by key splits by currency.
  "loom.projection-money-sum-mixed-currency":
    repoOnly(`    aggregate Bill has crud { amount: Money }
    projection BillTotals { total: money
      from Bill as b
      select total = sum(b.amount.amount) }`),

  // A folded projection read in a command handler — it binds only in a
  // queryHandler.
  "loom.projection-read-placement":
    repoOnly(`    aggregate Thing has crud { name: string  operation tag() { emit Tagged { thing: id } } }
    event Tagged is tenantOwned { thing: Thing id }
    channel L { carries: Tagged  delivery: broadcast  retention: ephemeral }
    projection Tags keyed by thing {
      thing: Thing id
      count: int
      on(e: Tagged) { count += 1 }
    }
    commandHandler Touch(tid: Thing id) {
      let xs = Tags.all()
      let t = Thing.get(tid)
    }`),
  // A body read that does not fit the projection: \`.all()\` over one that
  // answers a single aggregate row.
  "loom.projection-read-shape": repoOnly(`    aggregate Thing has crud { name: string }
    projection Names { total: int  from Thing as t select total = count }
    queryHandler NameCount(): int {
      let xs = Names.all()
      return xs.count
    }`),
  // A folded projection over an event whose source has a row rule.
  "loom.projection-row-ruled-source": `
system S {
  roles { customer }
  user { id: string  tenantId: string  role: string  customerId: string }
  subdomain D {
    tenancy using Org
    context Orgs has handlers { aggregate Org has crud { name: string } }
    context C has multitenancy, handlers {
      aggregate Quote is tenantOwned {
        customerId: string
        create() { }
        operation accept() { emit Accepted { quote: id } }
      }
      published event Accepted { quote: Quote id }
      channel L { carries: Accepted  delivery: broadcast  retention: ephemeral }
      policy { allow local on Quote as q when currentUser.role == customer where q.customerId == currentUser.customerId }
      projection Board keyed by quote {
        quote: Quote id
        on(e: Accepted) { }
      }
    }
  }
  ui Web { on C.Accepted(e) { toast("ok") } }
}`,
  // A query-time projection selecting a \`datetime - datetime\` span: a
  // \`duration\` has no column and no wire form, and node / .NET crashed on it.
  "loom.projection-select-duration": `
system SpanSelect {
  subdomain S { context C {
    aggregate Order has crud {
      code: string
      openedAt: datetime
      closedAt: datetime
    }
    projection Spans {
      from Order as o
      select code = o.code, span = o.closedAt - o.openedAt
    }
  } }
}`,

  // A `select` whose target is no declared row field.
  "loom.projection-select-unknown-field": `
system P {
  subdomain S { context C {
    aggregate Order has crud { code: string  open: bool }
    projection OpenOrders { code: string  from Order as o  where o.open == true  select nope = o.code }
  } }
}`,
  // A projection's `where` is a selection position too — it is pushed down to
  // SQL by every backend — so it carries the same queryable-subset contract as
  // the find / retrieval twins above.  Arithmetic does not lower: node/drizzle
  // threw an internal error at generate time and the direct-table paths dropped
  // the filter silently (an endpoint returning every row) until this gate.
  "loom.projection-where-not-queryable": repoOnly(`    aggregate Order has crud { lineCount: int }
    projection SalesTotals {
      orders: int
      from Order as o
      where o.lineCount + 1 > 5
      select orders = count
    }`),
  "loom.property-check-not-bool": orderTypes("checked: int  check total"),
  "loom.property-default-type-mismatch": orderTypes('badDefault: int = "nope"'),
  "loom.provenanced-backend-unsupported": repoOnly(`    aggregate Order has crud {
      total: int provenanced
    }`),
  // `provenanced` on an entity part's field: lineage lives on the root only.
  "loom.provenanced-part-field": `
system S {
  subdomain M { context C has handlers {
    aggregate Cart has crud { label: string  contains lines: Line[]  entity Line { qty: int provenanced } }
  } }
}`,

  // A published event carrying a type its context keeps internal.
  "loom.published-carries-internal": `
system P {
  context Orders {
    enum Priority { Low, High }
    published event OrderPlaced is tenantOwned { priority: Priority }
  }
}`,
  // `published` on a root-level declaration, the shared kernel.
  "loom.published-root-level": `
published enum CurrencyCode { EUR, USD }
system P { context Orders { aggregate Order has crud { c: CurrencyCode } } }`,
  // A context calling `stats()` that declares its own `QueueStats`.
  "loom.query-send-cycle": sendModel(`send Release { qty: 1 }`).replace(
    "commandHandler ReleaseHandler(cmd: Release) { }",
    `commandHandler ReleaseHandler(cmd: Release) { }
      query Loop { n: int }
      queryHandler LoopHandler(q: Loop): int {
        let n = send Loop { n: q.n }
        return n
      }`,
  ),
  "loom.queue-stats-name-reserved": `
system S {
  user { id: string  role: string }
  subdomain D {
    context C has handlers {
      aggregate N has crud { t: string }
      payload QueueStats { depth: int }
      queryHandler Depth(): int {
        let s = jobs.stats()
        return 1
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  storage mq { type: rabbitmq }
  resource st { for: C, kind: state, use: pg }
  resource jobs { for: C, kind: queue, use: mq }
  deployable d { platform: node, contexts: [C], dataSources: [st, jobs], serves: A, port: 4000 }
}`,
  "loom.reactor-gate-unsatisfiable": `
system ReactorGate {
  user { id: guid  permissions: string[] }
  subdomain D {
    permissions { close }
    context Ord has handlers {
      aggregate Order has crud {
        code: string
        done: bool
        operation finish() requires currentUser.permissions.contains(permissions.close) {
          done := true
        }
      }
      event Shipped is tenantOwned { order: Order id, at: datetime }
      workflow closeOrder {
        orderRef: Order id
        create(e: Shipped) by e.order {
          send FinishOrderCommand { id: e.order }
        }
      }
    }
  }
}`,
  // Reactors, no starter.  The event IS carried by a channel, so
  // `loom.reactor-event-uncarried` (the sibling gate for the other cause)
  // stays quiet and this fixture isolates the missing-starter cause.
  "loom.reactor-without-starter": `
system S {
  subdomain D { context Ops has handlers {
    aggregate Order { ref: string }
    event OrderPaid is tenantOwned { order: Order id }
    channel bus { carries: OrderPaid  delivery: broadcast  retention: ephemeral }
    workflow Settle {
      order: Order id
      st: string
      on(e: OrderPaid) { st := "paid" }
    }
  } }
}`,
  // The dropped header spelling still parses so the error lands on the keyword;
  // it is the point of this fixture, so keep it as written.
  "loom.removed-aggregate-layout-header": layoutSystem(
    "aggregate Cart shape: document { name: string }",
  ),
  // `as tenant` is the removed spelling of the `with` block.
  "loom.removed-as-tenant": `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      event Noted { at: string }
      repository Orgs for Org { }
      criterion AllOrgs of Org = true
      workflow w {
        at: string
        create(e: Noted) by e.at {
          let os = Orgs.all(AllOrgs)
          for o in os { as tenant o { let n = Note.create(text: "x") } }
        }
      }
    }
  }
}`,
  // The retired name is the point of this fixture, so keep it as written.
  "loom.removed-auditable":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order is auditable { code: string }\n} } }",

  // The retired word is the point of this fixture, so keep it as written.
  "loom.removed-audited":
    "system S { subdomain M { context C {\n" + "  aggregate Order audited { code: string }\n} } }",

  // Written with `=` on purpose: this fixture proves the old backfill spelling is refused.
  "loom.removed-backfill-equals":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order { code: string  label: string }\n" +
    "} } }\n" +
    'migration "fill-code" { Order.code = label }',

  // Likewise the bare binding shape.
  "loom.removed-binding-shape-scalar": layoutSystem(
    "aggregate Cart { name: string }",
    "shape: document",
  ),
  // `crossTenant` is the point of this fixture: the removed stance word.
  "loom.removed-cross-tenant":
    "system S { subdomain M { context C {\n" +
    "  aggregate Plan crossTenant { code: string }\n} } }",

  // Written with `eventSourced` on purpose: this fixture proves the old spelling is refused.
  "loom.removed-event-sourced":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order { code: string }\n" +
    "  workflow Tally eventSourced {\n    count: int\n  }\n} } }",

  // `implements` is the point of this fixture, so keep it as written.
  "loom.removed-implements":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order {\n    implements softDeletable\n    code: string\n  }\n} } }",

  // The dropped `layout` spelling still parses so the error lands on the keyword;
  // the old spelling is the point of this fixture, so keep it as written.
  "loom.removed-layout":
    "system S {\n" +
    "  layout Shell { main }\n" +
    '  ui Web { page Home { route: "/"  layout: Shell  body: Text { "x" } } }\n}',

  "loom.removed-macro-name":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order has crudish { code: string }\n} } }",

  // The dropped `menu { }` spelling still parses so the error lands on the keyword;
  // the old spelling is the point of this fixture, so keep it as written.
  "loom.removed-menu":
    "system S {\n" +
    '  ui Web { page Home { route: "/"  body: Text { "x" } }\n' +
    '    menu { section "Main" { link Home } } }\n}',

  // The removed spelling is the point of this fixture, so keep it as written.
  "loom.removed-organization-context": `
system Ctx {
  user { id: guid  tenantId: string }
  subdomain Core {
    tenancy using Org
    context Books has handlers {
      aggregate Account is tenantOwned has crud {
        label: string
        scope: string?
        operation note() { scope := organizationContext.org } // rename-tenant:keep
      }
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  storage primary { type: postgres }
  resource b { for: Books, kind: state, use: primary }
  deployable api { platform: node, contexts: [Books], dataSources: [b], auth: required, tenant: user.tenantId, port: 3000, serves: none }
}`,

  // The `repository` declaration is the point of this fixture, so keep it as written.
  "loom.removed-repository":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order has crud { code: string }\n  repository Orders for Order\n} } }",
  // The dropped resource kinds and knobs still parse so the error lands on the
  // keyword.  The old spelling is the point of these fixtures: keep it as written.
  "loom.removed-resource-kind":
    "system S { subdomain D { context C { aggregate Thing { name: string } } }\n" +
    "  storage pg { type: postgres }\n  resource snap { for: C, kind: snapshot, use: pg } }",
  "loom.removed-resource-knob":
    "system S { subdomain D { context C { aggregate Thing { name: string } } }\n" +
    "  storage pg { type: postgres }\n  resource st { for: C, kind: state, use: pg, retain: 5 } }",

  // The dropped spelling still parses so the error lands on the keyword; the old
  // spelling (`where:`) is the point of this fixture, so keep it as written.
  "loom.removed-retrieval-where-colon":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order { code: string }\n" +
    '  retrieval ByCode of Order { where: code == "a" }\n} } }',

  // The string spelling of a permission is the point of this fixture, so keep it as written.
  "loom.removed-string-permission":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin  clerk grants [ordersRead] }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    '      policy { read Order requires currentUser.permissions.contains("ordersRead") }\n' +
    "    } }\n" +
    "}",
  // Likewise the string role.
  "loom.removed-string-role":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin  clerk grants [ordersRead] }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    '      policy { read Order requires currentUser.role == "clerk" }\n' +
    "    } }\n" +
    "}",

  // The `|` union spelling is the point of this fixture, so keep it as written.
  // The removed system-level tenancy line.
  "loom.removed-tenancy-by": `
system S {
  user { id: guid  tenantId: string }
  tenancy by user.tenantId of Org
  subdomain M { context C { aggregate Org { name: string } } }
}`,
  "loom.removed-ui-channel": `
system S {
  ui WebApp {
    channel Live: C.Lifecycle
  }
}`,
  "loom.removed-union-bar":
    "system S { subdomain M { context C {\n" +
    "  payload A { x: int }\n  payload B { y: int }\n" +
    "  payload U = A | B\n} } }",

  // Likewise `valueobject` stays as written.
  "loom.removed-valueobject":
    "system S { subdomain M { context C {\n" +
    "  valueobject Cost { amount: decimal }\n  aggregate Order { code: string }\n} } }",

  "loom.removed-versioned":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order is versioned { code: string }\n" +
    "} } }",

  // The `with` header is the point of this fixture, so keep it as written.
  "loom.removed-with-header":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order with softDeletable { code: string }\n} } }",

  // `all(…)` over an inline predicate rather than a criterion / retrieval
  // reference.
  "loom.repo-all-arg": `
system S {
  subdomain Sales { context Orders has handlers {
    aggregate Order has crud { code: string  region: string }
    criterion ActiveOrder of Order = region != ""
    command C { region: string }
    workflow W {
      create(c: C) { let xs = Order.all(this.region == c.region) }
    }
  } }
}`,
  // A retrieval selects a list, so it goes to `all`, never `find`.
  "loom.repo-find-retrieval": repoOnly(`    aggregate Order has crud { code: string }
    criterion ByCode(c: string) of Order = this.code == c
    retrieval Coded(c: string) of Order { where ByCode(c)  sort: [code desc] }
    workflow w { create(c: string) { if let o = Order.find(Coded(c)) { } } }`),
  // `get` takes an id; a criterion read is `find`.
  "loom.repo-get-criterion": repoOnly(`    aggregate Order has crud { code: string }
    criterion ByCode(c: string) of Order = this.code == c
    workflow w { create(c: string) { let o = Order.get(ByCode(c)) } }`),
  "loom.repo-key-incomplete":
    repoOnly(`    aggregate Product has crud { region: string  name: string  unique (region, name) }
    workflow w { create(n: string) { if let p = Product.findBy(name: n) { } } }`),

  "loom.repo-key-not-unique":
    repoOnly(`    aggregate Product has crud { sku: string  name: string  unique (sku) }
    workflow w { create(n: string) { if let p = Product.findBy(name: n) { } } }`),
  // `sort:` on an `all` over a retrieval, which declares its own order.
  "loom.repo-sort-placement": repoOnly(`    aggregate Order has crud { code: string }
    criterion ByCode(c: string) of Order = this.code == c
    retrieval Coded(c: string) of Order { where ByCode(c) }
    workflow w { create(c: string) { let xs = Order.all(Coded(c), sort: [code desc], page: { limit: 5 }) } }`),
  // A call on an aggregate's name by a member it does not answer.
  "loom.repo-unknown-call": repoOnly(`    aggregate Order has crud { code: string }
    workflow w { create(id: Order id) { let o = Order.getById(id) } }`),
  // A repository read by a name no contract verb spells.
  "loom.repo-unknown-read": withPlurals(
    repoOnly(`    aggregate Order has crud { code: string }
    domainService Q {
      operation taken(c: string): bool { return Orders.findByID(c) != null }
    }`),
  ),
  // The aggregate-side twin: a plain `operation` naming a repository — the
  // spelling that is legal in a `workflow`, where a repository IS in scope.
  // In a domain member body it lowers to an unresolved ref that all five
  // backends render verbatim into a class that binds no repository.
  "loom.repository-access-outside-workflow": `
system S {
  subdomain Sub { context Ops has handlers {
    aggregate Technician { name: string }
    aggregate Job {
      technicianId: Technician id
      assignedName: string
      operation assign(assignTo: Technician id) {
        technicianId := assignTo
        assignedName := Technician.get(assignTo).name
      }
    }
  } }
}`,
  // A repository verb on a name no repository declares.
  // A base read the base reader cannot serve: a second step beside the read.
  "loom.repository-base-read": repoOnly(`    abstract aggregate Party { name: string }
    aggregate Customer extends Party { email: string }
    queryHandler Both(): Party paged { let a = Customer.all()  let r = Party.all()  return r }`),
  // A member holding the plural an aggregate is read through.
  "loom.repository-name-taken": `
language L { term Thing { plural: Things } }
system S { subdomain D { context C {
  aggregate Thing { n: int }
  event Things { n: int }
} } }`,
  "loom.repository-unknown": repoOnly(`    aggregate Order has crud { code: string }
    workflow w { create(id: Order id) { let o = Orderz.get(id) } }`),
  "loom.requirement-parent-cycle": requirements(
    'requirement R9 parent R10 { type: UserStory title: "t" }\n' +
      'requirement R10 parent R9 { type: UserStory title: "t" }',
  ),
  "loom.requirement-priority-not-int": requirements(
    'requirement R6 { type: UserStory title: "t" priority: "high" }',
  ),
  "loom.requirement-property-duplicate": requirements(
    'requirement R2 { type: UserStory type: UserStory title: "t" }',
  ),
  // Both `#slug`s: the missing `type` and the missing `title`.
  "loom.requirement-property-missing": requirements(
    'requirement R7 { title: "t" }\nrequirement R8 { type: UserStory }',
  ),

  // The `requirement { … }` prop bag: an unknown key, a repeated key, the four
  // per-value shape rules, the two required keys and the parent-chain cycle.
  "loom.requirement-property-unknown": requirements(
    'requirement R1 { bogus: 1 type: UserStory title: "t" }',
  ),
  "loom.requirement-status-invalid": requirements(
    'requirement R4 { type: UserStory title: "t" status: Nonsense }',
  ),
  // `ship` names both the create's precondition and the operation.
  "loom.requirement-target-ambiguous": `
system S {
  subdomain D { context C has handlers {
    aggregate Order {
      total: int
      create(total: int) { precondition ship: total > 0 }
      operation ship() { total := total + 1 }
    }
  } }
}
requirement R12 { type: UserStory title: "t" }
testCase T12 verifies R12 { covers [ D.C.Order.ship ] }`,
  "loom.requirement-title-not-string": requirements("requirement R5 { type: UserStory title: 7 }"),
  "loom.requirement-type-invalid": requirements('requirement R3 { type: Nonsense title: "t" }'),
  "loom.requirement-value-invalid": requirements(
    'requirement R11 { type: UserStory title: "t" owner: 3 }',
  ),
  // A gate written as a body statement instead of in the header.
  "loom.requires-in-body": orderOps("operation p(n: int) { requires n > 0\n total := total + 1 }"),
  // The `requires` gate at the OPERATION site.  Its four siblings — the in-body
  // `requires` statement, the workflow create gate (`structural.ts`),
  // the read-path find/projection gate (`repository.ts`) and the handler-body
  // statement (`types.ts`) — share this code, so one fixture covers the family.
  "loom.requires-not-bool": orderOps("operation p() requires name { total := total + 1 }"),
  "loom.requires-private-operation": orderOps(
    "private operation p() requires true { total := total + 1 }",
  ),

  // `display`/`inspect` are reserved derived names that only mean something on
  // an aggregate — on a value object they are rejected.
  "loom.reserved-aggregate-verb":
    "system S { subdomain M { context C {\n" +
    "  aggregate Order { code: string  create get(code: string) { this.code := code } }\n} } }",

  "loom.reserved-derived-on-vo": repoOnly(`    valueObject Cost {
      amount: int
      derived display: string = "x"
    }`),

  // `type` is the tag every emitted event carries.
  "loom.reserved-event-field": repoOnly(`    event Changed { type: string }`),

  "loom.reserved-member-name": repoOnly(`    event Changed { constructor: string }`),

  // The parse-but-no-emit refusal.  `connection:` reaches the IR and no
  // generator reads it — the emitted compose / k8s wiring is derived
  // heuristically from the compose host instead.
  "loom.reserved-not-emitted": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  storage pg { type: postgres, connection: env("DB_URL") }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000   serves: none
}
}`,

  // Three rules, nine sites: the kind must suit the storage's type, a knob
  // must suit the kind, and a knob must suit the storage.  One fixture per
  // CODE; the `#slug`s are the individual knobs.
  "loom.reserved-type-name": repoOnly(`    valueObject Promise { v: string }`),
  "loom.resource-kind-storage-mismatch": resourced("resource bad { for: C, kind: state, use: kv }"),
  "loom.resource-knob-kind-mismatch": resourced(
    "resource ttlBad { for: C, kind: state, use: pg, ttl: 1m }",
  ),
  "loom.resource-knob-storage-mismatch": resourced(
    'resource schemaBad { for: C, kind: cache, use: kv, schema: "s" }',
  ),

  // A resource op whose capability the bound storage does not offer.
  // `localDisk` offers objectStore{blob,list}; `signedUrl` is s3-only — so the
  // SAME source on `type: s3` does not raise this code, which is what makes
  // the fixture discriminating rather than incidental.
  // One aggregate named twice in a layout map.
  "loom.resource-layout-duplicate": layoutSystem(
    "aggregate Cart { name: string }",
    "shape: { Cart: document, Cart: embedded }",
  ),
  // A layout map on a binding that is not `kind: state`.
  "loom.resource-layout-not-state": layoutSystem(
    "aggregate Cart { name: string }",
    "shape: { Cart: embedded }",
    "eventLog",
  ),
  // A binding's layout map naming an event-sourced aggregate.
  "loom.resource-layout-on-event-sourced": layoutSystem(ES_ACCOUNT, "shape: { Account: document }"),
  // A binding's layout map naming an aggregate the context lacks.
  "loom.resource-layout-unknown-aggregate": layoutSystem(
    "aggregate Cart { name: string }",
    "shape: { Cartt: document }",
  ),
  "loom.resource-missing-capability": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Doc has crud { name: string }
    workflow W {
      create(k: string) { let u = Blobs.signedUrl(k) }
    }
  } }
  storage pg { type: postgres }
  storage files { type: localDisk }
  resource st { for: C, kind: state, use: pg }
  resource Blobs { for: C, kind: objectStore, use: files }
  deployable api { platform: node contexts: [C] dataSources: [st, Blobs] port: 3000   serves: none
}
}`,

  // A resource handle is ambient over the whole context, but only the
  // application-layer emitters (workflow / command+query handler) have the
  // resource client in scope — a domainService body is rejected too.
  "loom.resource-op-outside-workflow": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing {
      name: string
      operation archive() { files.put("t/" + this.name, this.name) }
    }
  } }
  api Api has routes(of: Sub)
  storage pg { type: postgres }
  storage blobs { type: s3, config: { bucket: "b" } }
  resource st { for: C, kind: state, use: pg }
  resource files { for: C, kind: objectStore, use: blobs }
  deployable api {
    platform: node
    contexts: [C]
    dataSources: [st, files]
    serves: Api
    port: 3000
  }
}`,
  // A workflow body reading a resource its policy gates.
  "loom.resource-read-gate-placement": `
system S {
  roles { agent }
  user { id: string  role: string }
  subdomain D {
    context C has handlers {
      aggregate N has crud { t: string }
      policy { read jobs requires currentUser.role == agent }
      workflow Peek {
        create(t: string) {
          let s = jobs.stats()
        }
      }
    }
  }
  api A has routes(of: D)
  storage pg { type: postgres }
  storage mq { type: rabbitmq }
  resource st { for: C, kind: state, use: pg }
  resource jobs { for: C, kind: queue, use: mq }
  deployable d { platform: node, contexts: [C], dataSources: [st, jobs], serves: A, port: 4000 }
}`,
  "loom.retrieval-where-column-column":
    repoOnly(`    aggregate Thing has crud { name: string  other: string }
    retrieval Same() of Thing { where name == other }`),

  "loom.retrieval-where-unknown-field": repoOnly(`    aggregate Thing has crud {
      name: string
      derived shouty: string = name
    }
    retrieval Loud() of Thing { where this.shouty == "X" }`),
  "loom.return-error": repoOnly(`    error Closed { why: string }
    aggregate Thing has crud { name: string
      operation shut(): string or Closed { return Closed { why: "x" } }
    }`),
  "loom.return-missing": orderOps("operation bad(): int { if total > 0 { return 1 } }"),
  // Every other callable with a declared result type: an operation here; the
  // domain-service operation and handler arms share the check.
  "loom.return-type-mismatch": orderOps('operation bad(): int { return "x" }'),

  // A role declared twice.
  "loom.role-duplicate":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin  admin }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    "    } }\n" +
    "}",
  // A bare grant two subdomains declare.
  "loom.role-grant-ambiguous":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin grants [ordersRead] }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    "    } }\n" +
    "  subdomain Billing { permissions { ordersRead } }\n" +
    "}",
  // A grant no subdomain catalogue declares.
  "loom.role-grant-unknown":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin grants [ordersWrite] }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    "    } }\n" +
    "}",
  // A bare role the `roles { }` catalogue does not hold.
  // A service principal with a setting other than `role`, and none.
  "loom.role-service-principal":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { janitor grants [ordersRead] }\n" +
    "  user Janitor { shift: janitor }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "    } }\n" +
    "}",
  "loom.role-unknown":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin  clerk grants [ordersRead] }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    "      policy { read Order requires currentUser.role == superuser }\n" +
    "    } }\n" +
    "}",
  // A second `roles { }` block in one system.
  "loom.roles-duplicate-block":
    "system S {\n" +
    "  user { id: string  role: string  permissions: string[] }\n" +
    "  roles { admin }\n" +
    "  roles { clerk }\n" +
    "  subdomain Sales { permissions { ordersRead }\n" +
    "    context C has handlers {\n" +
    "      aggregate Order has crud { code: string }\n" +
    "      repository Orders for Order\n" +
    "    } }\n" +
    "}",

  // A route reads an event off a public request body.
  "loom.route-param-undecodable": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    event Renamed { p: P id }
    queryHandler OnRenamed(e: Renamed): string extern;
  } }
  api A has routes(of: M) {
    route POST "/e" -> C.OnRenamed
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  // A reply block on a route whose handler returns no declared record.
  "loom.route-reply": `
system S {
  subdomain M { context C {
    aggregate P { name: string }
    query Q { a: string }
    queryHandler OnQ(q: Q): string { return q.a }
  } }
  api A {
    route GET "/q" send C.Q reply { a: raw body "text/plain" }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  // A binding block names a field the record does not declare.
  "loom.route-send-binding": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    command Rename { id: P id  name: string }
    commandHandler RenameHandler(cmd: Rename) { let p = P.get(cmd.id) }

  } }
  api A has routes(of: M) {
    route POST "/ps/{id}/rename" send C.Rename { nope: header "X-Nope" }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  // A sent record no handler catches.
  "loom.route-send-handler": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    command Rename { id: P id  name: string }

  } }
  api A has routes(of: M) {
    route POST "/ps/{id}/rename" send C.Rename
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  // A path placeholder naming no field of the sent record.
  "loom.route-send-placeholder": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    command Rename { id: P id  name: string }
    commandHandler RenameHandler(cmd: Rename) { let p = P.get(cmd.id) }

  } }
  api A has routes(of: M) {
    route POST "/ps/{pid}/rename" send C.Rename
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  // A route sends a record its context does not declare.
  "loom.route-send-record": `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }

  } }
  api A has routes(of: M) {
    route POST "/ps/{id}/rename" send C.Missing
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
  "loom.route-tenant-param-reserved": orgSwitchSystem(ORG_SWITCH, "user.tenantId")
    .replace(
      'route GET "/orgs/search" send People.SearchOrgs',
      `route GET "/orgs/search" send People.SearchOrgs
    httpStatus WhereOrg -> 302
    route GET "/orgs/where" send People.WhereOrg { tenant: query "tenant" } reply { url: header "Location" }`,
    )
    .replace(
      "context People has handlers {",
      `context People has handlers {
      response Seen { url: string }
      query WhereOrg { tenant: string? }
      queryHandler WhereOrg(q: WhereOrg): Seen { return Seen { url: "/x" } }`,
    ),
  // A cross-aggregate invariant that reads through a repository.  It validated
  // clean and emitted `Technicians.get(...)` into the per-instance floor —
  // TS2304 on hono, the same unresolvable symbol on .NET/java, and on elixir the
  // rule was silently emitted nowhere at all.
  "loom.rule-expr-impure": repoOnly(`    aggregate Technician has crud { skill: string }
    aggregate WorkOrder has crud {
      technicianId: Technician id
      invariant Technician.get(technicianId).skill.length > 0
    }
   `),
  // Named rules: two rules of one aggregate sharing a name — an invariant and a
  // field check, which share the aggregate's rule namespace — and the removed
  // `message "…"` clause (an error that names the rule to write).
  "loom.rule-name-duplicate": repoOnly(`    aggregate Item has crud {
      sku: string check skuRequired: sku.length > 0
      invariant skuRequired: sku.length < 64
    }
   `),
  // An `else` error with fields: the guarded write has nothing to fill them.
  "loom.save-precondition-error-has-fields": repoOnly(`    error Stale { reason: string }
    aggregate Order has crud {
      n: int
      precondition onUpdate persisted.n == n else Stale
    }`),
  // A save-time precondition on an event-sourced aggregate: no row is ever
  // updated or deleted, so there is no write to guard.
  "loom.save-precondition-event-sourced":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      precondition onUpdate persisted.owner == owner
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
   `),
  // A save-time precondition runs inside the guarded UPDATE, so a method
  // call has no SQL form there.
  "loom.save-precondition-expr-invalid": repoOnly(`    aggregate Order has crud {
      tags: string[]
      precondition onUpdate persisted.tags.count() == 0
    }`),
  // Two `token` fields compared through `persisted`: a request carries one
  // `If-Match`.
  "loom.save-precondition-token-ambiguous": repoOnly(`    aggregate Order has crud {
      a: int token = 1
      b: int token = 1
      precondition onUpdate persisted.a == a && persisted.b == b
    }`),
  // `else` naming an error nothing declares.
  "loom.save-precondition-unknown-error": repoOnly(`    aggregate Order has crud {
      n: int
      precondition onDelete persisted.n == n else Nope
    }`),
  // A React/shadcn ui whose `scaffold(...)` names no api to read through.
  "loom.scaffold-api-required": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Order has crud { name: string }
  } }
  api SubApi has routes(of: Sub)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable svc { platform: node, contexts: [C], dataSources: [st], serves: SubApi, port: 3000 }
  ui Web has scaffold(subdomains: [Sub]) { framework: react }
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web, port: 3001 }
}`,
  // A scaffold whose listed apis route no context of one of its aggregates.
  "loom.scaffold-api-unrouted": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Order has crud { name: string }
  } }
  subdomain Other { context D has handlers {
    aggregate Item has crud { name: string }
  } }
  api SubApi has routes(of: Sub)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable svc { platform: node, contexts: [C], dataSources: [st], serves: SubApi, port: 3000 }
  ui Web has scaffold(subdomains: [Sub, Other], api: [SubApi]) { framework: react }
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web, port: 3001 }
}`,
  // A hand-written `command` holding the name the scaffold would give the
  // `ship` operation's handler.
  "loom.scaffold-name-taken": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Order has crud { name: string
      operation ship() { name := "x" } }
    command ShipOrder { id: Order id }
  } }
}`,
  "loom.seed-abstract-aggregate": repoOnly(`    abstract aggregate Base { name: string }
    aggregate Child extends Base has crud { extra: int }
    seed default { Base { name: "x" } }`),

  // Each of these parsed 0 errors / 0 warnings before the rule existed and
  // then produced a DIFFERENT wrong artefact per backend.
  "loom.seed-dataset-name-collision": repoOnly(`    aggregate Widget has crud { name: string }
    seed default { Widget { name: "a" } }
    seed Default { Widget { name: "b" } }`),
  "loom.seed-eventsourced-no-create":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      apply(e: Opened) { owner := e.owner }
    }
    seed default { Account { owner: "seeded-alice" } }`),
  "loom.seed-raw-document-shape": layoutSystem(
    `aggregate Article has crud { title: string }
    seed wired raw { Article { id: "11111111-1111-1111-1111-111111111111", title: "Anchor" } }`,
    "shape: { Article: document }",
  ),
  "loom.seed-raw-eventsourced":
    repoOnly(`    event Opened is tenantOwned { account: Account id, owner: string }
    aggregate Account persistedAs: eventLog {
      owner: string
      create open(owner: string) { emit Opened { account: id, owner: owner } }
      apply(e: Opened) { owner := e.owner }
    }
    seed wired raw { Account { id: "11111111-1111-1111-1111-111111111111", owner: "seeded-alice" } }`),
  "loom.seed-tenant-owned-needs-raw": `
system S {
  user { id: guid  tenantId: string }
  subdomain Sub { tenancy using Org context C has handlers {
    aggregate Invoice is tenantOwned has crud { label: string }
    aggregate Org has crud { name: string }
    seed default { Invoice { label: "Seeded" } }
    policy { write Org requires currentUser.isSystem }
  } }
}`,

  "loom.seed-unknown-field": repoOnly(`    aggregate Widget has crud { name: string }
    seed default { Widget { nme: "a" } }`),
  // `sensitive(...)` redacts the synthesized `inspect` and nothing else; the
  // response DTO serves `ssn` in cleartext to every caller (M-T3.8).  The
  // second field pins the suppression side — `mask unless` IS wired, so a
  // masked sensitive field must not warn.
  // Ruling 240: a workflow routed by a tagged value (the key is logged).
  "loom.sensitive-flow": `
system S {
  user { id: string  role: string }
  subdomain M {
    context C has handlers {
      aggregate Lead has crud {
        name: string
        operation nudge() { emit Nudged { lead: id } }
      }
      event Nudged is tenantOwned { lead: Lead id sensitive(pii) }
      workflow follow {
        lead: Lead id
        create(e: Nudged) by e.lead { }
      }
    }
  }
}`,
  "loom.sensitive-served-unmasked": repoOnly(`    aggregate Person has crud {
      ssn: string sensitive(pii)
      salary: money sensitive(pii) mask unless currentUser.role == hr
    }
   `),
  // A deployable serving `AApi from A` while hosting none of A's contexts.
  // Ruling 579: a tag no `sensitivity { … }` catalogue declares.
  "loom.sensitive-tag-unknown": `
system S {
  subdomain M {
    sensitivity { phi }
    context C has handlers {
      aggregate Person has crud { ssn: string sensitive(pii) internal }
    }
  }
}`,
  "loom.serves-context-unhosted": `
system S {
  subdomain A { context Ca has handlers { aggregate Foo has crud { name: string } } }
  subdomain B { context Cb { aggregate Bar has crud { name: string } } }
  api AApi has routes(of: A)
  storage pg { type: postgres }
  resource caState { for: Ca, kind: state, use: pg }
  resource cbState { for: Cb, kind: state, use: pg }
  deployable be { platform: node contexts: [Cb] dataSources: [cbState] serves: AApi port: 3000 }
  deployable ab { platform: node contexts: [Ca] dataSources: [caState] port: 3001   serves: none
}
}`,
  "loom.serves-duplicate-api": topology(
    "deployable api2 { platform: node contexts: [Orders] dataSources: [st] serves: [OrdersApi, OrdersApi] port: 3002 }",
  ),
  "loom.serves-none-with-apis": topology(
    "deployable api2 { platform: node contexts: [Orders] dataSources: [st] serves: none serves: OrdersApi port: 3002 }",
  ),
  "loom.serves-on-frontend": topology(
    "deployable web { platform: web design: mantine targets: api ui: WebApp serves: OrdersApi port: 3001 }",
    { ui: true },
  ),
  "loom.serves-required": topology(
    "deployable api2 { platform: node contexts: [Billing] dataSources: [other] port: 3002 }",
    { secondContext: true },
  ),
  // Two apis scaffolding one subdomain, served by the deployable hosting it.
  "loom.serves-route-duplicate": `
system S {
  subdomain A { context Ca has handlers { aggregate Foo has crud { name: string } } }
  api X has routes(of: A)
  api Y has routes(of: A)
  storage pg { type: postgres }
  resource caState { for: Ca, kind: state, use: pg }
  deployable ab { platform: node contexts: [Ca] dataSources: [caState] serves: [X, Y] port: 3001 }
}`,
  "loom.serves-unknown-api": topology(
    "deployable api2 { platform: node contexts: [Orders] dataSources: [st] serves: GhostApi port: 3002 }",
  ),

  // A write share whose record anyone in its tenant may create.
  "loom.settle-fail-send-unknown": principalSys({
    e2e: `  test e2e "e" against d { fail send Nothing }`,
  }),
  "loom.settle-park-subject": principalSys({
    e2e: `  test e2e "e" against d { expect(1).toPark() }`,
  }),
  "loom.settle-placement": principalSys({
    ctxTest: `    test "t" { settle  expect(1).toBe(1) }`,
  }),
  "loom.settle-send-verb": principalSys({
    e2e: `  test e2e "e" against d { drop send Nothing }`,
  }),
  "loom.share-create-ungated": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has crud { title: string }
      aggregate DocShare is tenantOwned has crud { doc: Doc id  grantee: string }
      policy {
        allow write on Doc as d where exists DocShare as s where s.doc == d.id && s.tenantId == d.tenantId && s.grantee == currentUser.tenantId
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  // A projection on another deployable reading a shareable aggregate's table.
  "loom.share-host-bypass": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context A has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has sharing, crud { title: string }
      policy { write Org requires currentUser.role == admin }
    }
    context B has handlers {
      projection DocCount {
        n: int
        from Doc as d
        select n = count()
      }
    }
  }
  storage pg { type: postgres }
  resource a { for: A, kind: state, use: pg }
  deployable da { platform: node, contexts: [A], dataSources: [a], port: 3000, auth: required, tenant: user.tenantId, serves: none
}
  deployable db { platform: node, contexts: [B], port: 3001, auth: required, tenant: user.tenantId, serves: none
}
}`,
  // `sharing(partners: P)` naming an aggregate no `partnership using` binds.
  "loom.share-partners-not-partnership": `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Partner is tenantOwned { }
      aggregate Doc is tenantOwned, has sharing(partners: Partner), crud { title: string }
      policy { write Org requires currentUser.role == "admin" }
    }
  }
}`,
  "loom.shareable-no-tenancy": `
context C {
  aggregate Doc is tenantOwned has sharing, crud { title: string }
}`,
  // `shareable` on an aggregate every caller already reads.
  "loom.shareable-not-tenant-owned": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc has sharing, crud { title: string }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,

  // `Slot { }` is a placement contract — only a `component` body has a caller
  // whose children it can render; in a PAGE body it is an unbound reference.
  "loom.slot-outside-component": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home { route: "/"  body: Stack { Slot { } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // A snapshot of an aggregate with no declared response record has no members.
  "loom.snapshot-no-response": `
system S {
  subdomain Care {
    context Clinic {
      aggregate Patient  {
        name: string
        create(name: string) { name := name }
        operation touch() { let d = changes(snapshot(this), snapshot(this)) }
      }
    }
  }
}`,
  // `snapshot` takes an aggregate row.
  "loom.snapshot-operand": `
system S {
  subdomain Care {
    context Clinic {
      aggregate Patient has handlers {
        name: string
        create(name: string) { name := name }
        operation touch() { let s = snapshot(name) }
      }
    }
  }
}`,

  // A document-shaped aggregate on an ELIXIR deployable whose stamp value calls
  // the aggregate's own function: the document write seam has no record to
  // evaluate it against.
  "loom.stamp-reads-aggregate-unsupported": `
system P {
  subdomain D { context Orders has handlers {
    aggregate Order shape: document has crud {
      qty: int
      total: int managed
      function doubled(): int = qty * 2
      stamp onCreate { total := doubled() }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg, shape: { Order: document } }
  deployable d { platform: elixir design: coreComponents, contexts: [Orders], dataSources: [st], serves: A, port: 4000 }
}`,

  // The uncoded sites below are deployable-composition rules that used to
  // reach the user as `loom.unknown`.  One fixture each, over the shared
  // `topology(...)` base above: the extra deployable / knob IS the defect.
  // A storage type the sourceType registry does not know.
  "loom.storage-type-unknown": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  storage pg { type: postgress }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none
}
}`,
  // A store field's default is evaluated when the store is created, so on the
  // JS-family store renderer it must be a constant: a call is refused.
  "loom.store-init-not-constant": `
system S {
  subdomain Catalog { context Stock has handlers {
    aggregate Item has crud { sku: string }
  } }
  api StockApi has routes(of: Catalog)
  storage pg { type: postgres }
  resource st { for: Stock, kind: state, use: pg }
  deployable api { platform: node contexts: [Stock] dataSources: [st] serves: StockApi port: 8080 }
  ui WebApp {
    api Catalog: StockApi
    store Prefs { state { stamp: string = now().toString() } }
    page Browse { route: "/browse" body: Stack { Text { "x" } } }
  }
  deployable web { platform: web design: mantine targets: api ui: WebApp { Catalog: api } port: 3001 }
}`,

  // The `persist:` ladder now ships on EVERY frontend, so the platform-wide arm
  // of this code is gone; what remains is field-scoped.  Persistence on feliz
  // and flutter crosses an untyped boundary per field, so a cell whose type has
  // no total conversion in that language's codec is refused rather than
  // silently dropped from the stored blob.  Since wave C2 packet 2i the FELIZ
  // residue is exactly the types that would need a RECORD codec — a value
  // object here; `datetime` (the fixture's old subject) now has a total
  // `System.DateTime.TryParse` codec and rides the ladder.  Packet 2l added the
  // `optional` arm, which does NOT widen this fixture: an optional of a record
  // is refused for the same reason the bare record is.
  "loom.store-lifetime-target-unsupported": `
system S {
  subdomain Sub { context C has handlers {
    valueObject Cost { amount: int  currency: string }
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: feliz
    api C: Api
    store Cart persist: local { state { price: Cost } }
    page Home { route: "/"  body: Stack { Heading { "hi", level: 3 } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: feliz design: corporate targets: api ui: WebApp { C: api } port: 3001 }
}`,

  // A quoted string is emitted as written: `${…}` in one is another language's
  // interpolation.
  "loom.string-dollar-placeholder": `
system Placeholder {
  subdomain S { context Sales {
    aggregate Order has crud {
      qty: int
      derived label: string = "qty \${qty}"
    }
  } }
}`,
  "loom.sub-primitive-misplaced": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home { route: "/"  body: Stack { Tab("one") } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,

  // A client-side `Table { filter: … }` over a SERVER-PAGED table narrows one
  // server window, so the walker drops the arg.  The auto-paged rewrite makes
  // this the shape the simplest hand-written paged table lands in (M-T1.1).
  "loom.table-filter-server-paged": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home {
      route: "/"
      state { q: string = "" }
      body: QueryView {
        of: C.Thing.all,
        data: rows => Table { rows: rows, filter: q, Column { "Name", o => Text { o.name } } }
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // A construct its target's capability table refuses: `DataGrid` on Flutter
  // (no JS runtime, so no TanStack row model).
  "loom.target-unsupported": `
system GridOnFlutter {
  subdomain Sales { context Orders has handlers {
    aggregate Customer has crud { name: string }
  } }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ui WebApp {
    framework: flutter
    api Sales: SalesApi
    page X { route: "/x"  body: QueryView { of: Sales.Customer.all, data: rows => DataGrid(
      Column("Name", o => o.name, sortable: true), rows: rows) } }
  }
  deployable api { platform: node, contexts: [Orders], dataSources: [st], serves: SalesApi, port: 3000 }
  deployable web { platform: flutter, targets: api, port: 3001, ui: WebApp { Sales: api } }
}`,
  "loom.targets-misplaced": topology(
    "deployable api2 { platform: node targets: api contexts: [Orders] dataSources: [st] port: 3002 }",
  ),

  "loom.tenancy-binding-elsewhere": severalTenancies({
    clinicEntry: " { partnership using Link(manage: manage) }",
    lab: "aggregate Link is tenantOwned { note: string? }",
  }),
  // Two `tenancy using` blocks in one subdomain.
  "loom.tenancy-block-duplicate": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain Core {
    tenancy using Org { membership using Member(profileReaders: Readers) }\n    tenancy using Org
    context People {
      aggregate Org { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member with tenantOwned { }
    }
  }
}`, // The block sits in another subdomain than the registry's.
  "loom.tenancy-block-registry-elsewhere": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain Core {
    
    context People {
      aggregate Org { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member with tenantOwned { }
    }
  }\n  subdomain Other { tenancy using Org { membership using Member(profileReaders: Readers) } context X { aggregate Y { n: string } } }
}`, // One entry kind twice.
  // Two deployables name their tenant by different token claims.
  "loom.tenancy-claim-disagreement": tenantSourceSys({
    deployable:
      "deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required tenant: user.tenantId }\n" +
      "  deployable d2 { platform: node contexts: [C] dataSources: [st] serves: A port: 3001 auth: required tenant: user.id }",
  }),
  "loom.tenancy-claim-shared": severalTenancies({ labClaim: "clinicId" }),
  "loom.tenancy-crossing": severalTenancies({
    lab: "aggregate Copy { visit: Visits.Visit id unchecked }",
  }),
  "loom.tenancy-deployable-several": severalTenancies({ labHosts: ", Visits", clinicHosts: "" }),
  "loom.tenancy-e2e-several-unsupported": severalTenancies({
    system: 'test e2e "x" against labs { let a = api.samples.all() }',
  }),
  "loom.tenancy-entry-duplicate": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain Core {
    tenancy using Org { membership using Member(profileReaders: Readers)  membership using Member(profileReaders: Readers) }
    context People {
      aggregate Org { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member is tenantOwned { }
    }
  }
}`, // An entry kind that is no tenancy binding.
  "loom.tenancy-entry-kind": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain Core {
    tenancy using Org { friendship using Member() }
    context People {
      aggregate Org { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member is tenantOwned { }
    }
  }
}`, // An entry binding no declared aggregate.
  "loom.tenancy-entry-unknown-aggregate": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain Core {
    tenancy using Org { membership using Nobody() }
    context People {
      aggregate Org { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member is tenantOwned { }
    }
  }
}`,
  // F-005: a one-word `ignoring tenantOwned` on an UNGATED query-time
  // projection under `enforcement: opt` (the language default until M-T3.1) — 0 errors /
  // 0 warnings before the gate, while the emitted route served every
  // tenant's revenue to any authenticated caller.
  "loom.tenancy-filter-bypass": `
system S {
  user { id: guid  orgId: string }
  auth { enforcement: opt  oidc { issuer: "https://idp.example.com"  clientId: "app" } }
  subdomain Ops { tenancy using Org context Work has handlers {
    aggregate Org has crud { name: string }
    aggregate WorkOrder is tenantOwned has crud { ref: string  amount: money }
    projection PlatformRevenue {
      revenue: money
      from WorkOrder as w ignoring tenantOwned
      select revenue = sum(w.amount)
    }
    policy { write Org requires currentUser.isSystem }
  } }
  api Api has routes(of: Ops)
  storage pg { type: postgres }
  resource st { for: Work, kind: state, use: pg }
  deployable api { platform: node contexts: [Work] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`,

  // A folded projection over a shared event AND a tenant event: the
  // fold row cannot be both shared and tenant-keyed.
  "loom.tenancy-folded-projection-mixed": `
system S {
  user { id: guid  tenantId: string }
  subdomain D { tenancy using Org context C has handlers {
    event Paid is tenantOwned { ref: string, amount: int }
    event Booked { ref: string, amount: int }
    aggregate Org has crud { name: string }
    aggregate Acct is tenantOwned has crud {
      owner: string
      operation pay(amount: int) { emit Paid { ref: owner, amount: amount } }
    }
    aggregate Ledger has crud {
      code: string
      operation book(amount: int) { emit Booked { ref: code, amount: amount } }
    }
    projection Totals keyed by ref {
      ref: string
      paid: int
      on(e: Paid) { paid := e.amount }
      on(e: Booked) { paid := e.amount }
    }
    policy { write Org requires currentUser.isSystem }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`,

  "loom.tenancy-join-missing": severalTenancies({ labJoin: "multitenancy" }),
  "loom.tenancy-join-unknown":
    "system S { user { id: string  tenantId: string } subdomain D { tenancy using Org context R { aggregate Org { name: string } } context C has multitenancy(Lab) { aggregate T { name: string } } } }",
  "loom.tenancy-owned-unjoined": severalTenancies({
    geo: "aggregate Note is tenantOwned { t: string }",
  }),
  // A query-time projection over a tenant-scoped fold: the raw-table query
  // path carries no fold read scope.
  "loom.tenancy-projection-over-scoped-fold": `
system S {
  user { id: guid  tenantId: string }
  subdomain D { tenancy using Org context C has handlers {
    event Paid is tenantOwned { acct: Acct id, amount: int }
    aggregate Org has crud { name: string }
    aggregate Acct is tenantOwned has crud {
      owner: string
      operation pay(amount: int) { emit Paid { acct: id, amount: amount } }
    }
    projection Totals keyed by acct {
      acct: Acct id
      paid: int
      on(e: Paid) { paid := e.amount }
    }
    projection Big {
      n: int
      from Totals as t
      select n = count()
    }
    policy { write Org requires currentUser.isSystem }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`,
  // The raw-table read over a workflow's instance rows applies no tenant floor.
  "loom.tenancy-projection-over-scoped-workflow": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context D has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.role == admin }
    }
    context C has handlers, multitenancy {
      aggregate P has crud { name: string  operation go() { emit Went { p: this.id } } }
      event Went { p: P id }
      workflow W {
        p: P id
        create(w: Went) by w.p { }
      }
      projection All {
        p: P id
        from W as w
        select p = w.p
      }
    }
  }
  storage pg { type: postgres }
  resource ds { for: D, kind: state, use: pg }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [D, C] dataSources: [ds, st] port: 8080 auth: required tenant: user.tenantId   serves: none
}
}`,
  // A tenantOwned row referencing a tenantOwned aggregate of another context.
  "loom.tenancy-ref-unresolvable": `
system S {
  user { id: string  tenantId: string }
  subdomain M {
    tenancy using Org
    context A has handlers {
      aggregate Org has crud { name: string }
      aggregate Invoice is tenantOwned has crud { number: string }
      policy { write Org requires currentUser.isSystem }
    }
    context B has handlers {
      aggregate Claim is tenantOwned has crud { invoice: Invoice id }
    }
  }
}`,
  "loom.tenancy-registry-duplicate": severalTenancies({ labRegistry: "Clinic" }),
  // The operating scope read on a deployable with no auth:
  // there is no auth middleware, so no switch gate, so the read would be an
  // unvalidated caller-submitted value.
  // The tenant registry's canonical create is the root-tenant create: with no
  // `requires` on it and no `policy { write Org requires … }`, any signed-in
  // caller could found a tenant.
  "loom.tenancy-registry-event-sourced-unsupported": `
system T {
  user { id: string  tenantId: string }
  subdomain R { tenancy using Org context Reg has handlers {
    aggregate Org persistedAs: eventLog { name: string  apply(e: OrgOpened) { name := e.name } }
    event OrgOpened { a: Org id, name: string }
  } }
}`,
  "loom.tenancy-registry-remote-unsupported": `
system T {
  user { id: string  tenantId: string }
  subdomain R { tenancy using Org context Reg has handlers {
    aggregate Org has crud { name: string }
    policy { write Org requires currentUser.tenantId == "root" }
  } }
  subdomain D { context C has handlers {
    aggregate Note is tenantOwned has crud { text: string }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource rs { for: Reg, kind: state, use: pg }
  resource st { for: C, kind: state, use: pg }
  deployable reg { platform: node contexts: [Reg] dataSources: [rs] serves: none port: 3001 }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required tenant: header "x-tenant" }
}`,
  "loom.tenancy-root-create-ungated": `
system S {
  user { id: guid  tenantId: string }
  subdomain Ops { tenancy using Org context Work has handlers {
    aggregate Org has crud { name: string }
  } }
  api Api has routes(of: Ops)
  storage pg { type: postgres }
  resource st { for: Work, kind: state, use: pg }
  deployable api { platform: node contexts: [Work] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`,

  "loom.tenancy-shared-tenant-context": severalTenancies({
    geo: "aggregate Note { t: string  operation x() { precondition currentTenant != t } }",
  }),
  // A part that contains itself.  The natural domain is ordinary (a sub-task
  // tree), and before the check this parsed clean and then killed `generate`
  // with a bare `RangeError: Maximum call stack size exceeded`.
  // A tenancy registry nothing can create — the signup loop's step one is
  // missing, so the first tenant can never exist.
  "loom.tenancy-source-frontend": tenantSourceSys({
    extra: '  ui WebApp { api T: A  page P { route: "/p"  body: Stack { } } }',
    web: '  deployable web { platform: web design: mantine targets: d ui: WebApp { T: d } port: 3001 tenant: header "x-tenant" }',
  }),
  "loom.tenancy-source-needs-auth": tenantSourceSys({
    deployable:
      'deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 tenant: path "org" }',
  }),
  "loom.tenancy-source-no-tenancy": tenantSourceSys({ tenancy: false }),
  "loom.tenancy-source-unknown": tenantSourceSys({
    deployable:
      'deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required tenant: foo "x" }',
  }),
  // A backend serving tenant data that never says how a request names its tenant.
  "loom.tenancy-tenant-missing": tenantSourceSys({
    deployable:
      "deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required }",
  }),
  // A gate on shared (`crossTenant`) data reading the caller's role in a tenant.
  "loom.tenancy-tenantless-gate": `
system S {
  roles { admin }
  user { id: guid  tenantId: string  role: string }
  subdomain D { tenancy using Org context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Plan has crud { code: string }
    policy {
      write Plan requires currentUser.role == admin
      write Org requires currentUser.isSystem
    }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`,

  // Shared (`crossTenant`) data holding an id of tenant data: every tenant would
  // see another tenant's row ids.
  "loom.tenancy-tenantless-ref": `
system S {
  user { id: guid  tenantId: string }
  subdomain D { tenancy using Org context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Acct is tenantOwned has crud { owner: string }
    aggregate Plan has crud { code: string  acct: Acct id }
    repository Accts for Acct { }
    repository Plans for Plan { }
    repository Orgs for Org { }
    policy { write Org requires currentUser.isSystem }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required tenant: user.tenantId }
}`,

  "loom.tenancy-test-tenant-context-placement": tenantSourceSys({
    ctxTest: '    test "t" { in { tenant: acme } let n = Note.create(text: "a") }',
  }),
  "loom.tenancy-test-tenant-key-unknown": tenantSourceSys({
    e2e: '  test e2e "t" against d { in { tenant: acme, orgs: acme } }',
  }),
  "loom.tenancy-test-tenant-missing": tenantSourceSys({
    e2e: '  test e2e "t" against d { in { reason: "x" } }',
  }),
  "loom.tenancy-test-tenant-no-tenancy": tenantSourceSys({
    tenancy: false,
    deployable:
      "deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required }",
    e2e: '  test e2e "t" against d { in { tenant: acme } }',
  }),
  "loom.tenancy-test-tenant-unknown": tenantSourceSys({
    e2e: '  test e2e "t" against d { in { tenant: nope } }',
  }),
  // An invite that could never bind: zero days.
  "loom.tenancy-workflow-mixed-hosts": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context D has handlers {
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.role == admin }
    }
    context C {
      aggregate P has crud { name: string  operation go() { emit Went { p: this.id } } }
      event Went { p: P id }
      workflow W {
        p: P id
        create(w: Went) by w.p { }
      }
    }
  }
  storage db { type: postgres }
  resource dst { for: D, kind: state, use: db }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: node contexts: [D, C] dataSources: [dst, st] port: 8080 auth: required tenant: user.tenantId serves: none }
  deployable other { platform: java contexts: [D, C] dataSources: [dst, st] port: 8081 auth: required tenant: user.tenantId serves: none }
}
language D { term Org { plural: Orgs }  term P { plural: Ps }  term W { plural: Ws } }`,
  "loom.tenant-context-gate-unmet": `
system OrgCtx {
  user { id: guid  tenantId: string }
  subdomain Core {
    tenancy using Org
    context Books has handlers {
      aggregate Note {
        label: string
        scope: string?
        operation stampScope() { scope := currentTenant }
      }
      aggregate Org { name: string }
    }
  }
  storage primary { type: postgres }
  resource b { for: Books, kind: state, use: primary }
  deployable api { platform: node, contexts: [Books], dataSources: [b], port: 3000, serves: none
}
}`,
  // M-T3.6 items 3+5 — `currentTenant` has exactly one member, `.orgPath`.
  // Any other shape is refused by name (the operating tenant's id is not
  // derivable from a submitted path without a registry read).
  "loom.tenant-context-surface": `
system OrgCtx {
  user { id: guid  tenantId: string }
  subdomain Core {
    tenancy using Org
    context Books has handlers {
      aggregate Account is tenantOwned has crud {
        label: string
        scope: string?
        operation note() { scope := currentTenant.tenantId }
      }
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  storage primary { type: postgres }
  resource b { for: Books, kind: state, use: primary }
  deployable api { platform: node, contexts: [Books], dataSources: [b], auth: required, tenant: user.tenantId, port: 3000, serves: none
}
}`,

  "loom.tenant-membership-invite-ttl": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain M {
    tenancy using Org { membership using Member(inviteTtl: 0) }
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Member is tenantOwned { }
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}`,
  // `tenantMembership` without the permission that gates managing members.
  "loom.tenant-membership-no-manage": `
system S {
  user { id: string  tenantId: string  email: string?  emailVerified: bool?  permissions: string[] }
  subdomain M {
    tenancy using Org { membership using Member() }
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Member is tenantOwned { }
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}`,
  "loom.tenant-membership-no-tenancy": `
context C {
  policy Readers(): bool = currentUser.email != null
  aggregate Member is tenantOwned has tenantMembership(profileReaders: Readers) { }
}`,
  // `tenantMembership` applied by hand, not through the tenancy block.
  "loom.tenant-membership-not-bound": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Member is tenantOwned has tenantMembership { }
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}`,
  // `membership using` an aggregate every caller already reads.
  "loom.tenant-membership-not-tenant-owned": `
system S {
  user { id: string  tenantId: string  email: string? }
  subdomain M {
    tenancy using Org { membership using Member(profileReaders: Readers) }
    context C has handlers {
      aggregate Org has crud { name: string }
      policy Readers(): bool = currentUser.email != null
      aggregate Member { }
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}`,
  // `tenantMembership` on a principal that cannot be invited: no verified e-mail.
  "loom.tenant-membership-user-fields": `
system S {
  roles { admin grants [manage] }
  user { id: string  tenantId: string  permissions: string[] }
  subdomain M {
    tenancy using Org { membership using Member(manage: manage) }
    permissions { manage }
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Member is tenantOwned { }
      policy { write Org requires currentUser.tenantId == "root" }
    }
  }
}`,
  // `is tenantRegistry` written by hand: the `tenancy using` block writes the marker.
  "loom.tenant-registry-authored": `
system S {
  user { id: guid  tenantId: string }
  subdomain M { tenancy using Org context C {
    aggregate Org is tenantRegistry { name: string }
  } }
}`,
  "loom.tenant-registry-not-constructible": `
system Billder {
  user { id: guid  email: string  tenantId: string }
  subdomain Billing {
    tenancy using Organization
    context Accounts {
      aggregate Organization { name: string }
    }
  }
  storage primary { type: postgres }
  resource b { for: Accounts, kind: state, use: primary }
  deployable api { platform: node, contexts: [Accounts], dataSources: [b], auth: required, tenant: user.tenantId, port: 3000, serves: none
}
}`,
  // A reaction to a shared event creates a tenant-owned row outside a tenant scope.
  "loom.tenantless-tenant-work": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Invoice is tenantOwned has crud { amountDue: int }
      aggregate Note is tenantOwned has crud { text: string }
      aggregate Plan has crud {
        code: string
        operation reprice() { emit Repriced { plan: this.id } }
      }
      event Repriced { plan: Plan id }
      event Noted is tenantOwned { at: string }
      criterion Owing of Invoice = this.amountDue > 0
      workflow w {
        plan: Plan id
        create(e: Repriced) by e.plan { send CreateNoteCommand { text: "x" } }
      }
      policy { write Org requires currentUser.role == admin }
    }
  }
}`,
  "loom.test-duration-verb": principalSys({
    e2e: `  test e2e "e" against d { wait 1d  let n = api.notes.create({ text: "a" }) }`,
  }),
  "loom.test-principal-claim-type": principalSys({
    ctxTest: `    test "t" as { level: "3" } { let n = Note.create(text: "a") }`,
  }),
  "loom.test-principal-duplicate-claim": principalSys({
    ctxTest: `    test "t" as { role: "a", role: "b" } { let n = Note.create(text: "a") }`,
  }),
  "loom.test-principal-no-user": principalSys({
    user: "",
    ctxTest: `    test "t" as { role: "a" } { let n = Note.create(text: "a") }`,
  }).replace(" auth: required", ""),
  // The `as { … }` test principal (test-placement.md).
  "loom.test-principal-placement": principalSys({
    ctxTest: `    valueObject Pin { label: string  test "unit" as { role: "x" } { expect(1).toBe(1) } }`,
  }),
  "loom.test-principal-unknown-claim": principalSys({
    ctxTest: `    test "t" as { nope: "a" } { let n = Note.create(text: "a") }`,
  }),
  "loom.test-principal-value": principalSys({
    ctxTest: `    test "t" as { role: 1 + 2 } { let n = Note.create(text: "a") }`,
  }),
  "loom.test-statement-invalid": `
system TestVocab {
  subdomain S { context C {
    event Pinged is tenantOwned { n: int }
    aggregate Task has crud { title: string }
    test "t" { emit Pinged { n: 1 } }
  } }
}`,
  // A `toThrow` over a value, which is read and never called.
  "loom.test-throw-not-a-call": `
system S {
  subdomain D { context C has handlers {
    aggregate Box has crud {
      size: int = 1
      test "t" { let n = 5  expect(n).toThrow() }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}`,
  // A `toThrow` over an operation that can only answer a declared error it
  // returns: nothing on its path throws.
  "loom.test-throw-returned-error": `
system S {
  subdomain D { context C has handlers {
    error Closed { reason: string }
    aggregate Box has crud {
      status: string = "open"
      operation close(): string or Closed {
        if status == "closed" { fail Closed { reason: "already" } }
        status := "closed"
        return "ok"
      }
      test "t" { let b = Box.create(status: "closed")  expect(b.close()).toThrow() }
    }
  } }
  api A has routes(of: D) { httpStatus Closed -> 409 }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 4000 }
}`,
  // An operation of a document-shaped aggregate, asserted to be refused by an
  // invariant on a target whose unit tier runs a pure core.
  "loom.test-throw-unsupported": `
system S {
  subdomain D { context C has handlers {
    aggregate Box shape: document, has crud {
      size: int = 1
      invariant size > 0
      operation shrink(by: int) { size := size - by }
      test "t" { let b = Box.create(size: 1)  expect(b.shrink(5)).toThrow(invariant) }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg, shape: { Box: document } }
  deployable d { platform: elixir design: coreComponents contexts: [C] dataSources: [st] serves: A port: 4000 }
}`,
  "loom.test-verifies-without-expect": requirements(
    'requirement R13 { type: UserStory title: "t" }\n' +
      "testCase T13 verifies R13 {}\n" +
      'system Q { subdomain E { context F { aggregate G { n: int  test "g" verifies T13 {} } } } }',
  ),
  "loom.theme-color-invalid": themed('neutral: "not-a-hex"'),
  "loom.theme-color-scheme-invalid": themed('colorScheme: "sepia"'),
  // Mantine honours `fontFamily`; Helvetica Neue is not a Fontsource family.
  "loom.theme-font-unbundleable": `
system S {
  theme {
    fontFamily: "Helvetica Neue, sans-serif"
  }
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api A has routes(of: D)
  ui W has scaffold(subdomains: [D], api: [A]) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
  deployable app { platform: web, targets: api, ui: W, design: mantine, port: 3001 }
}`,
  "loom.theme-property-duplicate": themed('primary: "#3b82f6"\n    primary: "#3b82f6"'),

  // The `theme { … }` block's five rules.  Each is one property in an
  // otherwise-valid block, so the fixture's diagnostic set is exactly one.
  "loom.theme-property-unknown": themed('bogus: "#fff"'),
  "loom.theme-radius-invalid": themed('radius: "gigantic"'),
  // Flutter renders its ui without a design pack and honours no theme token.
  "loom.theme-token-unsupported": `
system S {
  theme {
    primary: "#3b82f6"
  }
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api A has routes(of: D)
  ui W has scaffold(subdomains: [D], api: [A]) { }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], serves: A, port: 3000 }
  deployable app { platform: flutter, targets: api, ui: W, port: 3001 }
}`,
  "loom.throw-kind-integration-unsupported": throwKindProbe({
    contextTest: `        expect(wo.complete()).toThrow(precondition)`,
  }),
  "loom.throw-kind-outside-tothrow": throwKindProbe({
    unitBody: `          expect(wo.reference).toBe(invariant)`,
  }),
  // A timer fires with no tenant, so its tick must carry none.
  "loom.timer-event-tenant": `
system TimerOrg {
  user { id: guid  tenantId: string }
  subdomain Ops {
    tenancy using Organization
    context Jobs has handlers {
      aggregate Sweep { runId: string }
      event SweepTick is tenantOwned { sweep: Sweep id, at: datetime }
      workflow sweepRun {
        sweep: Sweep id
        create(t: SweepTick) by t.sweep { }
      }
      aggregate Organization has crud { name: string }
      policy { write Organization requires currentUser.isSystem }
    }
  }
  timerSource nightly { for: SweepTick, cron: "0 3 * * *" }
}`,
  // Ruling D1 — a timer tick has no tenant, so a tenant-scoped read from its
  // reactor must say `ignoring tenantOwned`.
  "loom.timer-tenant-read": `
system TimerTenant {
  user { id: guid  tenantId: string }
  subdomain Ops {
    tenancy using Organization
    context Jobs has handlers {
      aggregate Sweep { runId: string }
      event SweepTick { sweep: Sweep id, at: datetime }
      aggregate Job is tenantOwned has crud {
        code: string
        done: bool
        unique (code)
        operation close() { done := true }
      }
      workflow sweepRun {
        sweep: Sweep id
        create(t: SweepTick) by t.sweep {
          let j = Job.getBy(code: "x")
          send CloseJobCommand { id: j.id }
        }
      }
      aggregate Organization has crud { name: string }
      policy { write Organization requires currentUser.isSystem }
    }
  }
  timerSource nightly { for: SweepTick, cron: "0 3 * * *" }
}`,

  // A `toast(<expr>)` outside the message subset every realtime renderer
  // implements — a CONVERSION call.  (A member CHAIN off the binding —
  // `e.order.id` — used to sit here; it renders on all four renderers now, so
  // the fixture moved to a shape that is still refused.)  Without the gate this
  // aborts `ddd generate system` with a raw Error from `renderMessageExpr` /
  // `renderFsToastMessage` / `renderMessageExprElixir` /
  // `renderDartToastMessage`.
  "loom.toast-message-unsupported": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
    published event OrderPlaced is tenantOwned { order: Order id, at: datetime }
    channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
  } }
  api Api has routes(of: D)
  ui WebApp {
    api C: Api
    on C.OrderPlaced(e) { toast(string(e.at)) }
    page Home { route: "/" body: Stack { Heading { "home" } } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable app { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  "loom.tothrow-arity": matcherTest('expect("x").toThrow(404, 500)'),
  // The mirror of `#throw-status`: INSIDE a `test e2e`, the status argument
  // must be an integer literal for the e2e renderer to pin it.
  "loom.tothrow-status-not-int": `
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  test e2e "status must be an int literal" against api {
    expect(api.things.create({ name: "x" })).toThrow("404")
  }
}`,
  // A response record typed onto a stored aggregate field.
  "loom.transport-type-position": `
system S {
  subdomain M { context C has handlers {
    response Ok { n: int }
    aggregate Doc has crud { title: string  last: Ok }
  } }
}`,
  // A scaffold selecting a subdomain the frontend's `targets:` backend does not
  // serve (eval-closure #18): parsed clean, then failed on generated pages.
  "loom.ui-aggregate-unserved": `
system S {
  subdomain One { context A has handlers {
    aggregate Alpha has crud { code: string }
  } }
  subdomain Two { context B has handlers {
    aggregate Beta has crud { label: string }
  } }
  api OneApi has routes(of: One)
  api TwoApi has routes(of: Two)
  ui U has scaffold(subdomains: [One, Two], api: [OneApi]) { }
  storage pg { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg }
  deployable apiOne { platform: node, contexts: [A], dataSources: [aState], port: 3000, serves: OneApi }
  deployable apiTwo { platform: node, contexts: [B], dataSources: [bState], port: 3001, serves: TwoApi }
  deployable web { platform: web design: mantine, targets: apiOne, ui: U, port: 3002 }
}
`,
  // The `<apiParam>.<Aggregate>.<op>` body chain — an aggregate the api's
  // module does not hold, and an operation the aggregate does not declare.
  "loom.ui-api-aggregate-unknown": uiMembers(
    'api Sales: SubApi\n    page P { route: "/a"  body: Stack { Button { "go", onClick: Sales.Ghost.create({ name: "x" }) } } }',
  ),
  "loom.ui-api-operation-unknown": uiMembers(
    'api Sales: SubApi\n    page P { route: "/a"  body: Stack { Button { "go", onClick: Sales.Thing.explode({ name: "x" }) } } }',
  ),
  // The `ui { … }` member rules.
  "loom.ui-api-param-duplicate": uiMembers("api Sales: SubApi\n    api Sales: SubApi"),
  "loom.ui-api-unknown": uiMembers("api Ghost: NopeApi"),

  // Each validated clean and then crashed `generate system`: the shared JS
  // walker (`this`, a write to a non-state name), the Feliz MVU renderer (a block lambda in an action).
  "loom.ui-assign-not-state": uiPages(
    "",
    `    page Home {
      route: "/"
      state { count: int = 0 }
      action bump() { other := 1 }
      body: Stack { Button { "Bump", onClick: bump } }
    }`,
  ),
  "loom.ui-binding-duplicate": topology(
    "deployable web { platform: web design: mantine targets: api ui: WebApp { Sales: api, Sales: api } port: 3001 }",
    { ui: true, uiApiParam: true },
  ),
  // The four `ui: <Ui> { … }` compose-binding rules.  `WebApp` declares one
  // `api Sales: OrdersApi` parameter, so every shape below is a real binding
  // defect rather than a missing declaration.
  "loom.ui-binding-missing": topology(
    "deployable web { platform: web design: mantine targets: api ui: WebApp port: 3001 }",
    { ui: true, uiApiParam: true },
  ),
  "loom.ui-binding-source-not-serving": topology(
    `
  deployable plain { platform: node contexts: [Orders] dataSources: [st] port: 3002  serves: none }
  deployable web { platform: web design: mantine targets: api ui: WebApp { Sales: plain } port: 3001 }`,
    { ui: true, uiApiParam: true },
  ),
  "loom.ui-binding-unknown-param": topology(
    "deployable web { platform: web design: mantine targets: api ui: WebApp { Nope: api } port: 3001 }",
    { ui: true },
  ),
  "loom.ui-binding-unknown-source": topology(
    "deployable web { platform: web design: mantine targets: api ui: WebApp { Sales: ghost } port: 3001 }",
    { ui: true, uiApiParam: true },
  ),
  "loom.ui-binding-unmountable-platform": `
system P {
  subdomain D { context Orders has handlers {
    aggregate Order has crud { name: string }
  } }
  ui WebApp { }
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable api { platform: node contexts: [Orders] dataSources: [st] ui: WebApp port: 3000   serves: none
}
}`,
  "loom.ui-body-feature-unsupported": flutterUi(
    `    page Detail(id: Order id) {
      route: "/orders/:id"
      state { msg: string = "" }
      action go() {
        match await Shop.Order.confirm() {
          Order o => { match await Shop.Order.confirm() { Order p => { msg := p.code } else => { msg := "b" } } }
          else => { msg := "u" }
        }
      }
      body: Stack { Button { "Go", onClick: go } }
    }`,
  ),

  // A backend-body statement form in a ui action.  The sibling of
  // `loom.if-stmt-page-body-unsupported`: same reasoning, three more kinds,
  // each of which crashed the JS walker with a bare throw and emitted a silent
  // no-op comment on Flutter.
  "loom.ui-body-statement-kind": uiPages(
    "",
    `    page Home {
      route: "/"
      state { n: int = 0 }
      action bump() { precondition n > 0 }
      body: Button { "Go", onClick: bump }
    }`,
  ),

  // --- hand-authored `area` identity (the clause census's `Area` fixture) --
  // All three arrived with the page-identity fix and are the next instance of
  // the pattern the lifecycle trio above records: a code landing on `main` with
  // no proof it fires.  Shapes taken from `test/ir/ui-page-identity-gate.test.ts`.
  //
  // Two `area Ops` blocks in ONE scope: uniqueness was scoped per Area NODE, so
  // both pages computed `src/pages/ops/…` and the second silently won.
  "loom.ui-duplicate-area": uiPages(
    "",
    `    area Ops {
      page Dashboard { route: "/ops/a" body: Stack { Heading { "A", level: 1 }, testid: "a" } }
    }
    area Ops {
      page Overview { route: "/ops/b" body: Stack { Heading { "B", level: 1 }, testid: "b" } }
    }`,
  ),
  "loom.ui-event-single-replica": `
system S {
  subdomain Shipping { context Fulfillment has handlers {
    aggregate Order { customerId: string }
    published event OrderPlaced is tenantOwned { order: Order id }
    channel Lifecycle { carries: OrderPlaced  delivery: broadcast  retention: ephemeral }
  } }
  api FulfillmentApi has routes(of: Shipping)
  ui WebApp {
    api Fulfillment: FulfillmentApi
    on Fulfillment.OrderPlaced(e) { toast("placed") }
    page Home { route: "/" body: Heading { "hi" } }
  }
  deployable backend { platform: node contexts: [Fulfillment] serves: FulfillmentApi port: 3000 }
}`,
  "loom.ui-find-call-arity": uiPages(
    "",
    `    page Home {
      route: "/"
      body: QueryView { of: Order.findAllByByCode(), loading: Text { "l" }, error: Text { "e" }, empty: Text { "n" }, data: rows => Text { "x" } }
    }`,
  )
    .replace(
      "context Orders has handlers {",
      "context Orders has handlers, pagedHandler(of: ByCode) {",
    )
    .replace(
      "    aggregate Order { code: string  derived display: string = code }",
      "    aggregate Order { code: string  derived display: string = code }\n    criterion ByCode(code: string) of Order = this.code == code",
    )
    .replace(
      "api SalesApi has routes(of: Sales)",
      "api SalesApi has routes(of: Sales), pagedRoute(of: ByCode)",
    ),
  "loom.ui-function-duplicate": uiMembers(
    'function f(x: int): int extern from "./f"\n    function f(x: int): int extern from "./f"',
  ),

  // A page `requires` gate outside the closed, client-evaluable subset every
  // JS/F#/Dart gate renderer implements — a CONVERSION, the same shape that
  // catches the toast gate above.  Without this gate the model reports
  // `0 error(s), 0 warning(s)` and then aborts `ddd generate system` with a raw
  // `Error: UI gate: expression kind 'convert' is not supported in a UI gate`
  // from `renderGateExpr` / `renderFelizGate` / `renderFlutterGate`.
  "loom.ui-gate-expr-unsupported": `
system P {
  user { id: guid  role: string }
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
  } }
  api Api has routes(of: D)
  ui WebApp {
    api C: Api
    page Home {
      route: "/"
      requires string(currentUser.role) == "admin"
      body: Stack { Heading { "home" } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 auth: required }
  deployable app { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 auth: ui }
}`,

  // A UI-mounting deployable whose form would need a Select picker for an
  // `X id` naming no aggregate in the system.  Needs the ui + react deployable
  // — a backend-only system never reaches the id-reference walk.
  "loom.ui-id-ref-unknown-aggregate": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Order has crud { code: string  buyer: Ghost id }
  } }
  api A has routes(of: Sub)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  ui W { api Sales: A }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: W { Sales: api } port: 3001 }
}`,
  "loom.ui-instance-view-of": `
system S {
  subdomain Notes { context NotesCtx has handlers {
    aggregate Note has crud { title: string }
  } }
  api NotesApi has routes(of: Notes)
  storage db { type: postgres }
  resource notesState { for: NotesCtx, kind: state, use: db }
  deployable api { platform: node, contexts: [NotesCtx], dataSources: [notesState], serves: NotesApi, port: 3000 }
  ui Web { page Show(id: string) { route: "/show/:id"
    body: InstanceView { of: NotesApi.getNoteById(id: id) } } }
  deployable web { platform: web, design: shadcn, targets: api, ui: Web, port: 3001 }
}
`,
  "loom.ui-listener-internal-event": `
system S {
  subdomain Sub { context C {
    event Noted { a: int }
    channel L { carries: Noted  delivery: broadcast  retention: ephemeral }
  } }
  ui WebApp {
    on C.Noted(e) { toast("x") }
  }
}`,
  // A ui listener reading a field of such an event.
  "loom.ui-listener-row-ruled-field": `
system S {
  roles { customer }
  user { id: string  tenantId: string  role: string  customerId: string }
  subdomain D {
    tenancy using Org
    context Orgs has handlers { aggregate Org has crud { name: string } }
    context C has multitenancy, handlers {
      aggregate Quote is tenantOwned {
        customerId: string
        create() { }
        operation accept() { emit Accepted { quote: id } }
      }
      published event Accepted { quote: Quote id }
      channel L { carries: Accepted  delivery: broadcast  retention: ephemeral }
      policy { allow local on Quote as q when currentUser.role == customer where q.customerId == currentUser.customerId }
    }
  }
  ui Web { on C.Accepted(e) { toast("q " + e.quote) } }
}`,
  "loom.ui-listener-uncarried": `
system S {
  subdomain Sub { context C {
    published event Noted { a: int }
  } }
  ui WebApp {
    on C.Noted(e) { toast("x") }
  }
}`,
  // A frontend deployable whose ui READS `currentUser` while the ui is not
  // served under auth (`auth: ui` absent) — arrived on `main` mid-PR, same as
  // the three above.
  // A ui whose api handles fan out across two BACKENDS.  Parses and binds;
  // the frontend is generated against `targets:` alone, so the second
  // handle's api module is never written and the bundle does not typecheck.
  "loom.ui-multi-backend-unsupported": `
system S {
  subdomain One { context A has handlers {
    aggregate Alpha has crud { code: string  derived display: string = code }
  } }
  subdomain Two { context B has handlers {
    aggregate Beta has crud { label: string  derived display: string = label }
  } }
  api OneApi has routes(of: One)
  api TwoApi has routes(of: Two)
  ui U {
    api O: OneApi
    api T: TwoApi
    page Home { route: "/" body: Text { "hello" } }
  }
  storage pg { type: postgres }
  resource aState { for: A, kind: state, use: pg }
  resource bState { for: B, kind: state, use: pg }
  deployable apiOne { platform: node, contexts: [A], dataSources: [aState], port: 3000, serves: OneApi }
  deployable apiTwo { platform: node, contexts: [B], dataSources: [bState], port: 3001, serves: TwoApi }
  deployable web { platform: web, targets: apiOne, ui: U { O: apiOne, T: apiTwo }, port: 3002, design: mantine }
}
`,
  "loom.ui-page-duplicate": uiMembers(
    'page Twin { route: "/a"  body: Stack { Text { "hi" } } }\n' +
      '    page Twin { route: "/b"  body: Stack { Text { "hi" } } }',
  ),

  // `area Workflows { page Ship }` lands on `src/pages/workflows/ship.tsx` —
  // exactly where the scaffold's `ShipWorkflow` page goes.  The two classify
  // DIFFERENTLY, so only the path check sees this one.
  "loom.ui-page-path-collision": uiPages(
    " with scaffold(workflows: [ship])",
    `    area Workflows {
      page Ship {
        route: "/workflows/ship-custom"
        body: Stack { Heading { "Ship", level: 1 }, testid: "ship" }
      }
    }`,
  ),

  // Two pages of one ui sharing a `route:`.  Distinct names, distinct emit
  // paths, distinct archetype slots — so neither collision gate above sees it,
  // and only one of the two pages is reachable in any router (SvelteKit cannot
  // emit them at all, and used to `throw` a bare `Error` mid-generate).
  "loom.ui-page-route-collision": uiPages(
    "",
    `    page Alpha { route: "/dup" body: Stack { Heading { "Alpha", level: 1 } } }
    page Beta { route: "/dup" body: Stack { Heading { "Beta", level: 1 } } }`,
  ),

  // The author's `area Sales { area Orders { page List } }` and the SCAFFOLD's
  // `area Orders { page List }` both classify as aggregate Order's list page.
  // Only one can be routed; the other was emitted as an unreachable file.
  //
  // NOTE two sibling areas holding same-named pages is NOT this defect — that
  // is the documented silent case, and using it here made the fixture raise
  // nothing at all.
  "loom.ui-page-slot-collision": withPlurals(
    uiPages(
      " with scaffold(aggregates: [Order])",
      `    area Sales {
      area Orders {
        page List {
          route: "/orders"
          body: Stack { Heading { "Mine", level: 1 }, testid: "mine" }
        }
      }
    }`,
    ),
  ),
  // `api` and `channel` parameters share ONE namespace on a ui, which is what
  // this rule is for — hence a channel param colliding with an api param.
  // A `QueryView` `of:` naming an operation the repository never declares.
  // `findAllBySellable` is the shape a criterion gets only where `pagedHandler`
  // synthesizes it; without that macro the criterion exists and the find does
  // not, and the read used to become the unfiltered list on Phoenix.
  // A hand-written aggregate-shaped read on the reference pair.
  "loom.ui-read-api-shaped": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Order has crud { name: string }
  } }
  api SubApi has routes(of: Sub)
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable svc { platform: node, contexts: [C], dataSources: [st], serves: SubApi, port: 3000 }
  ui Web {
    framework: react
    page Board { route: "/board"  body: QueryView { of: Order.all, data: rows => Text { "x" } } }
  }
  deployable fe { platform: web, design: shadcn, targets: svc, ui: Web, port: 3001 }
}`,
  "loom.ui-read-unresolved": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Product has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Shop {
      route: "/shop"
      body: QueryView { of: Product.findAllBySellable(), data: rows => Text { rows.count } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,

  "loom.ui-tenant-switch-conflict": orgSwitchSystem(
    `${ORG_SWITCH}, ${ORG_SWITCH.replace("PeopleApi.searchOrgs", "OtherApi.searchOrgs")}`,
    "user.tenantId",
    'api OtherApi { route GET "/orgs/find" send People.SearchOrgs }',
  ),
  "loom.ui-tenant-switch-path-tenant": orgSwitchSystem(ORG_SWITCH, 'path "org"'),
  "loom.ui-tenant-switch-source": orgSwitchSystem(
    "OrgSwitch { mine: PeopleApi.myMemberships }",
    "user.tenantId",
  ),
  // `this` in a page action on a walker frontend: no aggregate instance is in
  // scope there.  Without the gate the model reports `0 error(s)` and then the
  // shared walker / Feliz update renderer abort `ddd generate system`.
  "loom.ui-this-unbound": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
  } }
  api Api has routes(of: D)
  ui WebApp {
    api C: Api
    page Home {
      route: "/"
      state { label: string = "" }
      action again() { label := string(this) }
      body: Stack { Button { "Again", onClick: again } }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable app { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // `unchecked` belongs on an `X id` field of an aggregate or part; a plain
  // field has no reference to opt out of.
  "loom.unchecked-position": repoOnly(`    aggregate Thing has crud { name: string unchecked }`),

  // A reference inside one context is always checkable, so opting out of the
  // check there leaves the id to dangle on delete.
  "loom.unchecked-same-context": `
system S {
  subdomain Sub { context C {
    aggregate Owner has crud { name: string }
    aggregate Thing has crud { owner: Owner id unchecked }
  } }
  api A from Sub
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
}`,

  // A `money managed` field: off the create input, no `= <default>`, no stamp,
  // and `money` is the one scalar with NO language-defined absent value — a
  // `Decimal` has no agreed zero, so node's create factory emitted `total:
  // null` into a non-nullable slot while .NET persisted a fabricated `0`.
  // Deliberately `money` and not `int`: an `int managed` IS constructible (the
  // seed is `0`) and must stay silent, which is what keeps this fixture
  // honest about what the gate refuses.
  "loom.unconstructible-server-field": `
system Unconstructible {
  subdomain S { context Billing {
    aggregate Invoice has crud {
      reference: string
      total: money managed
    }
  } }
}`,
  // A dropped `or E` result: the call statement throws the `error` case away.
  "loom.unhandled-result": repoOnly(`    error Rejected { reason: string }
    aggregate Order has crud {
      code: string
      operation probe(): Order or Rejected { fail Rejected { reason: code } }
      operation touch() { probe() }
    }`),
  // Reading straight through an `or`-returning operation's result without a
  // variant `match` (an unguarded dereference on all five backends).
  "loom.union-read-undiscriminated": repoOnly(`    error NotFound { resource: string }
    aggregate Order has crud {
      code: string
      operation probe(): Order or NotFound { fail NotFound { resource: code } }
      operation touch() {
        let r = probe()
        code := r.code
      }
    }
   `),
  // A `return match` in a union-returning operation with a case no arm answers.
  "loom.union-return-match-nonexhaustive": repoOnly(`    error Rejected { reason: string }
    aggregate Order has crud {
      code: string
      operation decide(kind: string): Order or Rejected {
        return match { kind == "x" => Rejected { reason: code } }
      }
    }
   `),
  // `ignoring tenantOwned` keeps a key global across tenants; on an aggregate
  // that is not tenant-owned there is no tenant scope to ignore.
  "loom.unique-ignoring-invalid": `
system UniqueIgnoring {
  subdomain S { context Catalog {
    aggregate Product {
      sku: string
      unique (sku) ignoring tenantOwned
    }
  } }
}`,
  // A `unique (…)` on an abstract TPC base lands on each concrete TABLE, so it
  // cannot stop the same value existing once per sibling subtype.
  "loom.unique-tpc-not-hierarchy-wide": `
system TpcUnique {
  subdomain S { context Parties {
    abstract aggregate Party {
      email: string
      unique (email)
    }
    aggregate Customer extends Party { creditLimit: decimal }
    aggregate Supplier extends Party { rating: int }
  } }
  storage pg { type: postgres }
  resource partiesState { for: Parties, kind: state, use: pg, inheritanceUsing: { Party: ownTable, Customer: ownTable, Supplier: ownTable } }
}`,
  // `toBeAbsent()` is a claim about a SERIALIZED PAYLOAD, so it is e2e-only:
  // a unit `test` asserts against an in-memory aggregate whose declared fields
  // always exist.  Fire it from the unit tier, which is the refusal.
  "loom.unit-absent-invalid": throwKindProbe({
    unitBody: `          expect(wo.reference).toBeAbsent()`,
  }),
  // The `user { }` block declares `id` and `role`; the gate reads a third,
  // undeclared claim.  Both member-typing sites fail OPEN on the principal
  // (unknown ⇒ `string`), so before this check the model parsed, validated and
  // GENERATED clean — and the emitted backend then failed its own compile
  // against a `UserClaims` shape built from exactly these two fields.
  // `money` is a precise decimal, not a record: before this check the read
  // typed as `unknown`, every operand validator suppressed on `unknown`, and
  // `.amount` reached the emitters verbatim — so `invariant m.amount > 0` was
  // a business rule that can never fire (python/elixir compile it happily).
  "loom.unknown-method": `
system UnknownMethod {
  subdomain S { context C {
    aggregate Task has crud { title: string }
    domainService Svc { operation f(t: Task) { t.zuk() } }
  } }
}`,
  "loom.unknown-primitive-member": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Cover has crud {
      limit: money
      invariant limit.amount > 0
    }
  } }
}`,
  "loom.unknown-user-claim": `
system S {
  user { id: string  role: string }
  subdomain Sub { context C has handlers {
    aggregate Widget has crud {
      name: string
      operation touch() requires currentUser.totallyBogusField == "x" { }
    }
  } }
}`,
  "loom.unresolved-call": orderOps("operation p() { nope() }"),
  "loom.unresolved-lvalue-head": orderOps("operation p() { ghost := 1 }"),
  // Both slugs of the code in one body: the mid-chain step (`tag.nope := …`)
  // and the final member-call step, which can name the receiver type.
  "loom.unresolved-member": orderOps(
    'operation p() { tag.nope := "x" }\n      operation q() { tag.nope() }',
  ),

  // An unresolved bare ref in a rendered slot: the walker emits a comment and
  // the content silently disappears on all six frontends (A17).
  "loom.unresolved-page-ref": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api Api has routes(of: Sub)
  ui WebApp {
    framework: react
    api C: Api
    page Home { route: "/"  body: Text { nosuchthing } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable web { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // The lowering backstop: a ui body reading a name nothing declares — the
  // names validator leaves ui bodies to the typing pass, so nothing else
  // refuses it.
  "loom.unresolved-type": `
system S {
  subdomain M { context C has handlers { aggregate Doc has crud { title: string } } }
  api A has routes(of: M)
  ui U { api Api: A  page P { route: "/" body: For { each: orders, render: o => Text { "x" } } } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  deployable web { platform: web design: mantine targets: d ui: U { Api: d } port: 3001 }
}`,
  // F-113.  A PARTIALLY-wired command body: `reference` is read (the control —
  // it proves the gate is not a blanket "a create has params"), `notes` is
  // not, so the emitted request schema publishes `notes` as required and the
  // body throws it away.  A wholly empty body is deliberately NOT this shape;
  // see the check's header.
  // An unread `find` read: it answers absence as a value, so the binding does
  // nothing (a `get` would be an existence check and is not flagged).
  "loom.unused-let": repoOnly(`    aggregate Claim has crud { reference: string }
    commandHandler Touch(c: Claim id) { let x = Claim.find(c) }`),
  // A `crud` aggregate whose `status` field is BOTH mass-assigned by the
  // macro's generic `update` and written by a `requires`-gated `approve()` —
  // audit D3.  `POST /invoices/{id}/update {"status":…}` skips the gate.  The
  // advisory points at `immutable`, which removes the field from the update
  // input while leaving the operation free to assign it.
  "loom.update-gate-suggestion": `
system UpdateGate {
  roles { admin }
  user { id: guid  role: string }
  subdomain Core { context Billing has handlers {
    enum InvoiceStatus { Draft, Approved }
    aggregate Invoice has crud {
      total: int
      status: InvoiceStatus
      operation approve() requires currentUser.role == admin {
        status := Approved
      }
    }
  } }
  api BillingApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  deployable d { platform: node, contexts: [Billing], dataSources: [st], serves: BillingApi, port: 3000, auth: required }
}`,

  // A `slot` param on a WALKED component, on an Angular-hosted ui: the Angular
  // component emitter filters such a component out entirely (no class file, and
  // every call site keeps `<!-- unknown layout component: Panel -->`), because
  // `ngComponentOutletInputs` sets INPUTS and has no content-projection channel.
  "loom.user-component-deferred-target": `
system P {
  subdomain D { context C has handlers {
    aggregate Order has crud { customerId: string }
  } }
  api Api has routes(of: D)
  ui WebApp {
    framework: angular
    api C: Api
    component Panel(head: slot) { body: Card { head } }
    page Home { route: "/" body: Stack { Panel(head: Text { "hi" }) } }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: Api port: 3000 }
  deployable app { platform: web design: mantine targets: api ui: WebApp { C: api } port: 3001 }
}`,
  // `isSystem` / `causedBy` are the system principal's built-in slots.
  "loom.user-reserved-field": `
system Reserved {
  user { id: guid  isSystem: bool }
  subdomain S { context C { aggregate A has crud { name: string } } }
}`,
  "loom.value-unknown": `
system S {
  subdomain Sub { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: stat, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`,
  // V7 — a value-object field read straight into a text slot.
  "loom.valueobject-in-text-slot": uiPage(
    `QueryView { of: Item.all, data: rows => For { each: rows, i => Text { i.place } } }`,
  ).replace("price: money }", "price: money  place: Spot }\n    valueObject Spot { city: string }"),
  // A bare call to a PRIVATE operation whose body reads `currentUser`.  Vanilla
  // lowers the call to a module-local `__op_<name>(record, …)` pure transform
  // (M-T6.55 F24) and has no way to thread the request principal into it — the
  // caller binds `current_user` only when its OWN body reads it.  Refused here
  // rather than emitted as a body `mix compile` rejects.
  "loom.valueobject-no-required-field": `
system NoRequired {
  subdomain Core { context People has handlers {
    valueObject Note { text: string?  tag: string? }
    aggregate Person has crud { name: string  note: Note? }
  } }
  api PeopleApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: People, kind: state, use: pg }
  deployable d { platform: node, contexts: [People], dataSources: [st], serves: PeopleApi, port: 3000 }
}`,
  "loom.vanilla-op-call-actor": `
system VanillaActor {
  roles { admin }
  user { id: guid  role: string }
  subdomain Core { context Billing has handlers {
    aggregate Invoice has crud {
      total: int
      operation bump(by: int) {
        total := total + by
        recompute()
      }
      private operation recompute() requires currentUser.role == admin {
        total := total * 2
      }
    }
  } }
  api BillingApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Billing, kind: state, use: pg }
  deployable d { platform: elixir design: coreComponents, contexts: [Billing], dataSources: [st], serves: BillingApi, port: 4000, auth: required }
}`,

  // The three positional statements, each written in a place its lowerer
  // does NOT reach: the statement `match` in a pure `function`, and `for` /
  // `if let` outside a workflow (which would lower to the `<unknown>` call
  // sentinel).
  "loom.variant-match-placement": repoOnly(`    aggregate Order has crud {
      code: string
      note: string?
      function noteLabel(): string {
        match note {
          string s => { let shown = s }
          else => { let shown = code }
        }
        return code
      }
    }
   `),
  // A source for another language version: read by the pre-scan, ahead of a parse.
  "loom.version-mismatch": "version 999\nsystem S {}\n",
  "loom.version-misplaced": "system S {}\nversion 0\n",
  "loom.version-repeated": "version 0\nversion 0\nsystem S {}\n",
  "loom.web-deployable-missing-ui": spaMissingUi("web"),
  "loom.when-not-bool": orderOps("operation p() when name { total := total + 1 }"),
  "loom.when-private-operation": orderOps(
    "private operation p() when total > 0 { total := total + 1 }",
  ),

  // A `when` gate that reads an operation parameter.  The companion
  // `GET /{id}/can_<op>` route takes no arguments, so the gate can only be a
  // predicate over the aggregate's own state.
  "loom.when-references-op-param": repoOnly(`    aggregate Order has crud {
      total: int
      operation addLine(qty: int) when qty > 0 { total := total + qty }
    }
   `),
  // An operation's `with currentTenant` block holds only emits.
  "loom.with-operation": `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud {
        text: string
        operation touch(o: string) { with currentTenant = o { text := "x" } }
      }
      policy { write Org requires currentUser.role == "admin" }
    }
  }
}`,
  // `with` outside a workflow or handler body (an operation takes only the
  // tenant block around its emits).
  "loom.with-placement": `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud {
        text: string
        operation touch() { with currentUser = cause { } }
      }
      policy { write Org requires currentUser.role == "admin" }
    }
  }
}`,
  // `with` over a provider that does not exist.
  "loom.with-provider": `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      command Remind { org: string }
      commandHandler Handler(cmd: Remind): int {
        with currentUser = cmd { }
        return 1
      }
      policy { write Org requires currentUser.role == "admin" }
    }
  }
}`,
  // A request-frame block replaces the caller's tenant.
  "loom.with-tenant-override": `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      command Remind { org: string }
      commandHandler Handler(cmd: Remind): int {
        with currentTenant = cmd.org { }
        return 1
      }
      policy { write Org requires currentUser.role == "admin" }
    }
  }
}`,
  // The tenant value is not a tenant id.
  "loom.with-tenant-value": `
system S {
  user { id: string  tenantId: string  role: string }
  subdomain M {
    tenancy using Org
    context C has handlers {
      aggregate Org has crud { name: string }
      aggregate Note is tenantOwned has crud { text: string }
      command Remind { org: string, n: int }
      commandHandler Handler(cmd: Remind): int {
        with currentTenant = cmd.n { }
        return 1
      }
      policy { write Org requires currentUser.role == "admin" }
    }
  }
}`,
  // `with currentTenant` in a system with no `tenancy by`.
  "loom.with-tenant-without-tenancy": `
system S {
  user { id: string  role: string }
  subdomain M {
    context C has handlers {
      aggregate Note has crud { text: string }
      command Remind { org: string }
      commandHandler Handler(cmd: Remind): int {
        with currentTenant = cmd.org { }
        return 1
      }
    }
  }
}`,
  // A workflow calling an operation of an aggregate itself instead of sending
  // the command whose handler does.
  "loom.workflow-changes-aggregate": `
system R {
  subdomain S {
    context C has handlers {
      aggregate Order has crud { open: bool  operation close() { open := false } }
      workflow Finish {
        create(id: Order id) {
          let o = Order.get(id)
          o.close()
        }
      }
    }
  }
}`,
  // An event-sourced workflow with only a command-triggered create and no
  // id-shaped state field: its event stream has no key, so it is refused even
  // though nothing consumes an event (the .NET / Java / Elixir ES emitters
  // need the key's id class).
  "loom.workflow-correlation-required": `
system EsNoKey {
  subdomain S { context C {
    event Recorded is tenantOwned { code: string, count: int }
    workflow Tracker persistedAs: eventLog {
      code: string
      archivedCount: int
      create(c: string) { emit Recorded { code: c, count: 1 } }
      apply(rec: Recorded) { archivedCount := archivedCount + rec.count }
    }
  } }
}`,
  // F58 / M-T6.62.  A correlation field exists, but the COMMAND create supplies
  // it neither way: `oid` does not name-match `orderId`, and the body never
  // assigns `orderId := oid` either — so the body would render against an
  // unbound receiver on all five backends.
  "loom.workflow-create-correlation-unsupplied":
    repoOnly(`    aggregate Order has crud { name: string }
    workflow W {
      orderId: Order id
      status: string
      create(oid: Order id) { status := "Pending" }
    }`),
  // A factory call that is not its own `let` has no save to lower to.
  "loom.workflow-create-position": repoOnly(`    aggregate Order has crud {
      name: string
      operation clone() { let c = Order.create(name: name)  name := c.name }
    }`),
  // The workflow-body twin of the gate above, and the same mechanism: the
  // workflow lowerer indexes `reposByName` from its own context alone, so a
  // foreign repository name never becomes a `repo-let` — it survives as a `ref`
  // with `refKind: "unknown"` and every backend renders it verbatim.
  "loom.workflow-cross-context-repository": `
system S {
  subdomain Sub {
    context Directory has handlers {
      aggregate Technician has crud { skills: string[] }
    }
    context Dispatch has handlers {
      aggregate WorkOrder has crud {
        status: string
        operation assign() { status := "Assigned" }
      }
      workflow scheduleWorkOrder transactional {
        create(workOrderId: WorkOrder id, assignTo: Technician id) {
          let tech = Technician.get(assignTo)
          precondition tech.skills.count > 0
          send AssignWorkOrderCommand { id: workOrderId }
        }
      }
    }
  }
}`,

  "loom.workflow-emit-unknown-field": repoOnly(`    aggregate Thing has crud { name: string }
    event Happened is tenantOwned { thing: Thing id, label: string }
    workflow W {
      create(n: string) { emit Happened { thing: id, label: n, bogus: n } }
    }`),
  // An explicit persistence statement in a workflow body: the body persists at
  // its exit, so `Orders.save(o)` is refused rather than reinterpreted.
  "loom.workflow-explicit-save": withPlurals(
    repoOnly(`    aggregate Order has crud {
      name: string
      operation rename(n: string) { name := n }
    }
    workflow W {
      create(oid: Order id) {
        let o = Order.get(oid)
        o.rename("x")
        Orders.save(o)
      }
    }`),
  ),
  // The header gate runs BEFORE any instance is loaded, so only `currentUser`
  // is in scope; `stage` is a workflow STATE field and has no value to read.
  // It is lowered in the bare context env precisely so such a reference cannot
  // silently resolve — this turns that into a diagnostic.
  "loom.workflow-gate-not-current-user": `
system S {
  user { id: guid  role: string }
  subdomain Sales { context Orders has handlers {
    aggregate Order { code: string }
    workflow Fulfilment requires stage == "started" {
      orderId: Order id
      stage: string
      create start(order: Order id) { orderId := order  stage := "started" }
    }
  } }
  api Api has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  deployable d {
    platform: node
    contexts: [Orders]
    dataSources: [st]
    serves: Api
    port: 3000
    auth: required
  }
}`,
  // A repository reached INLINE, inside a `precondition` expression, instead of
  // bound to its own `let`.  The let-bound sibling read (`Things.getById`) in
  // the same body is the control: only the inline `Others` is flagged, which is
  // what makes the fixture's diagnostic meaningful rather than a blanket
  // "a repository name appears in this workflow".
  "loom.workflow-inline-repository-call":
    repoOnly(`    aggregate Thing has crud { name: string  otherId: Other id }
    aggregate Other has crud { label: string }
    workflow W {
      create(tid: Thing id) {
        let t = Thing.get(tid)
        precondition t.name == "" || t.name == Other.get(t.otherId).label
      }
    }`),
  "loom.workflow-mutation-result-unmatched": repoOnly(`    error Held { reason: string }
    aggregate Order has crud {
      name: string
      operation hold(): string or Held { name := "held"  fail Held { reason: name } }
    }
    workflow W {
      create(oid: Order id) {
        let o = Order.get(oid)
        let r = o.hold()
        let s = r
      }
    }`),
  // A let-bound mutating call: `a.rename` mutates `o`, but no save covers it.
  "loom.workflow-mutation-unsaved": repoOnly(`    aggregate Order has crud {
      name: string
      operation rename(n: string): string { name := n  return n }
    }
    workflow W {
      create(oid: Order id) {
        let o = Order.get(oid)
        let r = o.rename("x") + "!"
      }
    }`),
  "loom.workflow-name-collision": repoOnly(`    aggregate Thing has crud { name: string }
    workflow Thing { create(n: string) { precondition n.length > 0 } }`),
  "loom.workflow-param-unused": repoOnly(`    aggregate Claim has crud { reference: string }
    command FileClaim { reference: string }
    commandHandler FileClaimHandler(cmd: FileClaim) {
      let c = Claim.create(reference: cmd.reference)
    }
    workflow file {
      create(reference: string, notes: string) {
        send FileClaim { reference: reference }
      }
    }`),
  // A `remove` is the aggregate's destroy; an aggregate with none has no delete.
  "loom.workflow-remove-without-destroy": repoOnly(`    aggregate Basket { code: string }
    workflow Drop { create(id: Basket id) { let b = Basket.get(id)  Basket.remove(b) } }
   `),
  // An `eventSourced` workflow's create may only `emit` — no state for a
  // result to read, and the event-sourced route has no result path.
  "loom.workflow-return-event-sourced": workflowResult(
    `
      apply(e: Opened) { }
      create(n: string): string {
        emit Opened { account: n }
        return n
      }`,
    " persistedAs: eventLog",
  ),
  // A `: T` with no `return` — nothing to answer the declared 200 with.
  "loom.workflow-return-missing": workflowResult(`
      create(n: string): Account id {
        let a = Account.create(number: n, balance: 0)
      }`),
  // `create(…): T` — a result needs a caller.  An event-triggered starter has
  // none (the in-process dispatcher drops whatever it would return).
  "loom.workflow-return-no-caller": workflowResult(`
      create(e: Opened): int by e.account {
        let a = Account.get(e.account)
        return a.balance
      }`),
  // A `return` before the last statement would be lowered apart from the body
  // and silently answered AFTER the steps that follow it.
  "loom.workflow-return-not-last": workflowResult(`
      create(n: string): Account id {
        let a = Account.create(number: n, balance: 0)
        return a.id
        let b = Account.create(number: n, balance: 1)
      }`),
  // `create(…): W` answers the workflow's instance state, but W has no
  // correlation field, so no instance is persisted.
  "loom.workflow-return-this-uncorrelated": repoOnly(`    error Declined { reason: string }
    workflow W {
      create(n: int): W or Declined {
        if n > 0 { notFound }
        return this
      }
    }`),
  // The returned value disagrees with the declared type.
  "loom.workflow-return-type-mismatch": workflowResult(`
      create(n: string): int {
        let a = Account.create(number: n, balance: 0)
        return a.number
      }`),
  // An aggregate result has no workflow-route wire projection yet.
  "loom.workflow-return-type-unsupported": workflowResult(`
      create(n: string): Account {
        let a = Account.create(number: n, balance: 0)
        return a
      }`),
  // A `return` with no `: T` — the route would answer a body its contract
  // never published.
  "loom.workflow-return-untyped": workflowResult(`
      create(n: string) {
        let a = Account.create(number: n, balance: 0)
        return a.id
      }`),
  // `Repo.run(<Retrieval>(args))` naming a retrieval the context does not
  // declare.  Its repository-side sibling is NOT drivable — an unknown
  // repository name never lowers to a `repo-run` at all — so only this half
  // gets a fixture.  Control: the same source with `ActiveOrders()` raises
  // nothing, which is what makes the fixture's single diagnostic meaningful.
  "loom.workflow-run-unknown-retrieval":
    repoOnly(`    aggregate Order has crud { code: string  archived: bool }
    criterion Active of Order = !this.archived
    retrieval ActiveOrders() of Order { where Active  sort: [code asc] }
    workflow W {
      create(n: string) { let batch = Order.all(Nope()) }
    }`),
  // A workflow `send` (D-WORKFLOW-STEPS).  Each fixture is the `sendModel`
  // system with one defect in the create body or the topology.
  "loom.workflow-send-handler": sendModel(`send Audit { qty: 1 }`, false, " transactional"),
  // A send joins the block's transaction, so the handler cannot run at a level
  // of its own there.
  "loom.workflow-send-isolation": `
system S {
  subdomain M { context C has handlers {
    aggregate Stock has crud { qty: int  operation take(n: int) { qty := qty - n } }
    command Take { stock: Stock id }
    commandHandler Take(cmd: Take) isolation(serializable) {
      let s = Stock.get(cmd.stock)
      s.take(1)
    }
    workflow Hold { create(stock: Stock id) { send Take { stock: stock } } }
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`,
  "loom.workflow-send-outbox-unsupported": sendModel(`send Billing.Charge { amount: 1 }`, true),
  "loom.workflow-send-placement": sendModel(
    `send Release { qty: 1 }`,
    false,
    " transactional",
  ).replace(
    "commandHandler ReleaseHandler(cmd: Release) { }",
    "commandHandler ReleaseHandler(cmd: Release) { send Audit { qty: 1 } }",
  ),
  "loom.workflow-send-record": sendModel(`send Nope { }`, false, " transactional"),
  "loom.workflow-send-result-unmatched": sendModel(
    `let r = send Reserve { qty: 1 }`,
    false,
    " transactional",
  ),
  // A workflow's instance reads apply no field mask.
  "loom.workflow-state-mask": `
system S {
  roles { admin }
  user { id: string  tenantId: string  role: string }
  subdomain M {
    context C has handlers {
      aggregate P has crud { name: string  operation go() { emit Went { p: this.id } } }
      event Went { p: P id }
      workflow W {
        p: P id
        note: int mask unless currentUser.role == admin
        create(w: Went) by w.p { note := 1 }
      }
    }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 8080 auth: required   serves: none
}
}`,
  "loom.workflow-step-cross-storage": sendModel(
    `send Billing.Charge { amount: 1 }`,
    true,
    " transactional",
  ),
  // `step`, `undo` and `final` come in a later language version.
  "loom.workflow-steps-later-version": `
system S {
  subdomain M {
    context Ordering {
      command Release { qty: int }
      commandHandler ReleaseHandler(cmd: Release) { }
      workflow Place transactional {
        create(qty: int) {
          step release { send Release { qty: qty } } final
        }
      }
    }
  }
  storage pg { type: postgres }
  resource os { for: Ordering, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ordering], dataSources: [os], port: 3000 }
}`,
  // The read twin: the create reads state the workflow keeps no row for.
  "loom.workflow-uncorrelated-state-read": repoOnly(`    aggregate Order has crud { name: string }
    workflow Tally {
      total: int
      create(n: int) { precondition total == 0 }
    }`),
  // A state write on a workflow with no id-shaped state field: no instance row
  // is kept, so the write is unaddressable.
  "loom.workflow-uncorrelated-state-write": repoOnly(`    aggregate Order has crud { name: string }
    workflow Tally {
      total: int
      create(n: int) { total := n }
    }`),
};

/**
 * code → why it cannot be driven from `.ddd` source at all.
 *
 * A pin is a REVIEWED claim, not a TODO — "I could not write a fixture" belongs
 * in UNCOVERED.  Each entry must say what preempts the arm, so the next reader
 * can re-test the claim instead of inheriting it.
 */
const UNREACHABLE_PINS: Record<string, string> = {
  // M-T9.56 drain of `structural.ts`.  Two arms of `checkValueObject` /
  // `checkContainment` that the GRAMMAR and the SCOPE PROVIDER already make
  // unreachable, found by writing their fixtures:
  //
  //   `loom.valueobject-contains-entity` — `ValueObjectMember` is
  //   `Property | DerivedProp | Invariant | FunctionDecl | TestBlock`; a
  //   `contains` clause in a `valueobject` is a PARSE error, so the
  //   `isContainment(m)` arm in `checkValueObject` never sees one.
  //
  //   `loom.containment-foreign-part` — the custom scope provider
  //   (`ddd-scope.ts`) restricts a containment's `partType` to entity parts of
  //   the SAME aggregate, so a cross-aggregate part never links: the check's
  //   own `if (!part) return;` fires first and the author gets a linking error
  //   naming the unresolved part. The arm's comment already calls itself a
  //   "friendly double-check"; this pin records that the double-check is dead
  //   in both directions rather than deleting a defensive arm the api toolkit
  //   could still hand an un-linked model to.
  "loom.valueobject-contains-entity":
    "`ValueObjectMember` admits no `Containment`, so a `contains` inside a `valueobject` is a parse error and this arm never runs.",
  "loom.containment-foreign-part":
    "the scope provider hides other aggregates' entity parts, so a cross-aggregate `contains` fails to LINK and the check returns on its own `!part` guard first.",
  // M-T9.55.  The one give-up code in its family with no known reachable shape:
  // `walker-core.ts`'s markup-position expression `default:` arm, reached only
  // by an `ExprIR.kind` that appears as a primitive's CHILD and has no arm in
  // the child-position switch.  Every kind the page-body lowerer can put there
  // today has one (`ref`, `match`, `ternary`, `member`, `method-call`, `call`,
  // `literal`), so the arm is the backstop to that exhaustiveness rather than a
  // condition an author can write.  Kept coded rather than converted to a
  // `never`-check because the api toolkit and the playground can both hand the
  // generator an un-validated model, where a throw would be a crash instead of
  // a comment.
  "loom.page-expr-unrenderable":
    "`walker-core.ts`'s markup-position `default:` arm — every `ExprIR.kind` a page body can " +
    "put in a child slot has an explicit arm above it, so the default is the exhaustiveness " +
    "backstop, not an authorable condition.  Re-test when the walker grows a new " +
    "child-position arm; see M-T9.55's hand-off H3 " +
    "(https://github.com/Loom-Harness/Loc/blob/cadbe3ba12fb833565704cb9d628c8f41b2090a8/docs/new-plan/waves/handoffs/wave-c1-1d-giveup-drain.md).",
  // (The backend-capability gates whose SUPPORTED set listed all five backend
  // families — query-time / paged / aggregation / group-by / workflow-source /
  // projection-source projections, unions, generic carriers, `when`, union
  // operation returns, event-sourced workflows, `ignoring`, the remote-api op —
  // were pinned here until they were DELETED, codes and all: a set naming every
  // backend gates nothing.  The pin below is the one survivor of that shape.)
  "loom.saving-shape-unsupported":
    "`SavingShape` has exactly three members (loom-ir.ts: relational | embedded | document) and " +
    "`PLATFORM_SAVING_SHAPES` (util/platform-axes.ts) gives every backend family all three once " +
    "`validateSavingShapeSupport`'s elixir branch adds `document` to that family's " +
    "{relational, embedded} — so `supported.includes(shape)` holds for every (family, shape) " +
    "pair.  Delete the elixir widening, or add a fourth shape, and this fires again.",

  // --- the same latent-set shape, but CHECKED -------------------------------
  // Each of the two below is registered in `LATENT_GATES`, so the set it names
  // is re-read on every run rather than trusted from this prose.
  "loom.table-filter-unsupported":
    "`TABLE_FILTER_FRAMEWORKS` (ui-collection-display-checks.ts) now covers every `framework:` " +
    "the grammar admits: the six `walkBody` targets declare `renderFilteredRows` + " +
    "`renderFilterInput`, and phoenixLiveView's `renderTable` override renders the equivalent " +
    '(the bound `<.input type="search">` plus ' +
    "`LoomTable.filter_rows/2`).  The gate's SIBLING, `loom.table-filter-server-paged`, is the " +
    "one that still bites and is driven by a fixture.  Checked by `LATENT_GATES`.",
  "loom.flutter-primitive-unsupported":
    "`FLUTTER_UNRENDERED_PRIMITIVES` is the EMPTY set — every page primitive has a Flutter " +
    "renderer today — and the gate only rejects a primitive that is a member.  Its own source " +
    "comment calls it a dormant safety net the gate re-arms from.  Checked by `LATENT_GATES`.",

  // --- workflow-checks.ts, the three M-T9.19 claims that HELD ---------------
  // Each was re-driven rather than inherited.  All three are preempted by
  // SCOPE resolution: the unknown name is reported as `loom.unknown-name`
  // during linking, and the statement never lowers to the `factory-let` /
  // `repo-let` / `repo-run` kind whose arm carries these codes — so the arm
  // switches on a shape that cannot exist.  Re-test by making the lowerer emit
  // the typed statement kind for an unresolved name (it currently degrades to a
  // generic `expr-let`), which is the change that would re-arm all three at once.
  "loom.workflow-create-unknown-aggregate":
    "`Nope.create({…})` in a workflow raises `loom.unknown-name` at link time and lowers to a " +
    "generic `expr-let`, never the `factory-let` this arm switches on.  Driven and confirmed: " +
    "the only code out of `validate()` is `loom.unknown-name`.",
  "loom.workflow-unknown-repository":
    "`Missing.getById(x)` in a workflow raises `loom.unknown-name` and lowers to a generic " +
    "`expr-let`, never the `repo-let` this arm switches on.  Driven and confirmed.",
  "loom.workflow-run-unknown-repository":
    "`Missing.run(ActiveOrders())` raises `loom.unknown-name` and never lowers to a `repo-run`, " +
    "so the repository half of that arm is unreachable — while its RETRIEVAL half is drivable " +
    "(`Orders.all(Nope())`) and has a fixture.  Both halves driven; only this one is dead.",
  "loom.isolation-requires-transactional":
    "The gate calls itself defence-in-depth against a future grammar change, and the grammar " +
    "still gates `isolation:` behind `transactional`: a workflow carrying `isolation:` alone is " +
    "a PARSE error, so no model reaches the IR with `wf.isolation && !wf.transactional`.  " +
    "Driven and confirmed: the only code out of `validate()` is `loom.parse-error`.  Re-test by " +
    "ungating `isolation:` in `ddd.langium`.",

  // --- the last singletons ------------------------------------------------
  "loom.ir-internal":
    "A catch-all: `irDiagnosticsFor` wraps the whole lower/enrich/validate pipeline and converts " +
    "a THROW into this code, so it fires only when the compiler crashes.  A `.ddd` that reaches " +
    "it is a compiler bug to fix, not a fixture to keep — pinning a crashing source here would " +
    "enshrine the crash as expected behaviour and make the fixture fail the day it is fixed.  " +
    "Re-test by removing the try/catch: every source that reaches it should be a bug report.",
  "loom.query-emission-invalid":
    "Not a `validate()` diagnostic at all — `QueryEmissionRefusal` (src/generator/_expr/" +
    "target.ts `refuseOutOfVocabulary`) throws from inside a phase-⑧ QUERY-LANGUAGE renderer " +
    "(java JPQL, the Postgres migration-backfill renderer, dotnet dapper raw SQL, python " +
    "SQLAlchemy filter lowering, node Drizzle predicate lowering) when a construct outside that " +
    "renderer's declared vocabulary reaches it — which `firstNonQueryableNode` (finds/" +
    "retrievals) and `loom.projection-where-not-queryable` (query-time-projection filters) " +
    "already gate at THIS census's own altitude (`validate()`), so no `.ddd` source this census " +
    "could construct ever reaches the renderer at all.  Re-test by removing one of those two " +
    "validator gates: the renderer refusal should then fire, not this census's fixture harness " +
    "(it cannot drive generation).  Its own coverage — a census, a pinned vocabulary, and a " +
    "reachability suite calling the real renderer entry points directly with an out-of-" +
    "vocabulary ExprIR node — lives in test/generator/_expr/emission-mode.test.ts.",
  "loom.flutter-action-statement-unsupported":
    "Not a `validate()` diagnostic either, for the same structural reason as " +
    "`loom.query-emission-invalid` above: it is a phase-⑧ GIVE-UP raised by " +
    "src/generator/flutter/riverpod-emit.ts `renderNotifierStmt` when a page / store / " +
    "component action statement has no Riverpod-Notifier-method form.  It does not `accept()` " +
    "a diagnostic — it returns the wording as a sentinel-carrying `giveUp()` comment in the " +
    "emitted Dart — so this census's harness (which drives `validate()` over a `.ddd`) cannot " +
    "observe it no matter what source it constructs.  Its own coverage lives beside the " +
    "emitter: test/generator/flutter/action-navigate.test.ts drives the one arm a well-formed " +
    "`.ddd` can reach (`#navigate-route-param` — `navigate(<Page>)` at a page whose route " +
    "carries a `:param` the call supplies no value for) through a real `generate system`, and " +
    "asserts both the `loom:unrendered` sentinel and that the broken " +
    "`navigateTo('/products/${id}')` interpolation is NOT emitted.  Re-test by deleting that " +
    "arm: the Dart then references an unbound `id`.",

  // The two `loom.java-{workflow-instance,projection}-field-unsupported` pins
  // that sat here are GONE, because the codes are (M-T6.36).  This census
  // reached the right diagnosis independently — "a part type never resolves in
  // workflow / projection scope, so no source can put one there" — and pinning
  // was the best available move while the codes existed.  Once that is true,
  // though, the codes are not backstops but PHANTOMS: they name java in their
  // identity for a shape the LANGUAGE refuses on every platform, so they made
  // java read as uniquely limited and carried two rows in the M-T9.27 open-gap
  // register that nothing could ever drain.  The emitters keep their
  // `guardInstanceField` / `guardProjectionField` throws as internal
  // invariants, and the unreachability is now pinned where it actually holds —
  // at the SCOPE layer, in
  // `test/generator/java/generator-java-readmodel-gates.test.ts`, which fails
  // if part-type scope ever widens.  That is this pin's "re-test" turned into
  // a test.
};

// ---------------------------------------------------------------------------
// LATENT CAPABILITY GATES — pins whose reason is CHECKED, not just written.
//
// The pins above are prose: a reader has to re-derive the claim by reading the
// validator.  That is the weak half of a pin, and it rots silently — the claim
// "this set lists every frontend" stops being true the moment a new frontend
// lands, and nothing says so.
//
// These entries close that.  Each names the actual `Set` its gate consults, so
// the pin's reason is re-evaluated on every run:
//
//   "covers-every-frontend" — the set covers every `framework:` the grammar
//                             value menu admits.  Latent until a new one lands.
//   "empty"                 — the gate fires only for members of SET, and SET
//                             has none.  Latent until something is added.
//
// (A "covers-every-backend" kind used to back the backend-capability pins; those
// gates were deleted with their five-of-five sets, so it has no entries left.)
//
// WHAT THIS DOES NOT PROVE.  That a gate cannot fire *via this set* — not that
// it cannot fire at all.  Every entry below was read for a second arm first.
// ---------------------------------------------------------------------------

/** Every `framework:` an author can write, read off the value menu the
 *  validator checks rather than listed here — the menu is what decides which
 *  frontends exist, so a seventh one lands in this roster the moment it is
 *  added and any "covers every frontend" pin below turns red until it is
 *  ported. */
const FRONTEND_FRAMEWORKS: readonly string[] = VALUE_MENUS.Ui.framework.values;

const LATENT_GATES: ReadonlyArray<{
  code: string;
  setName: string;
  set: ReadonlySet<string>;
  kind: "covers-every-frontend" | "empty";
}> = [
  // The inverted polarity: this gate fires only for a MEMBER, and has none.
  {
    code: "loom.flutter-primitive-unsupported",
    setName: "FLUTTER_UNRENDERED_PRIMITIVES",
    set: FLUTTER_UNRENDERED_PRIMITIVES,
    kind: "empty",
  },
  // The frontend twin of the shape above: the set covers every `framework:`
  // the grammar admits, so no ui can reach the push.  HEEx was the last
  // member, added in wave C2 packet 2m when its engine grew the filter.
  {
    code: "loom.table-filter-unsupported",
    setName: "TABLE_FILTER_FRAMEWORKS",
    set: TABLE_FILTER_FRAMEWORKS,
    kind: "covers-every-frontend",
  },
];

// ---------------------------------------------------------------------------
// DRIVEN_ELSEWHERE — proven, but not from `.ddd` source.
//
// A code can be perfectly reachable and still have no fixture here, because
// this census drives SOURCE TEXT and some gates are not defects in source at
// all.  The macro-authoring trio is the clean example: `loom.macro-threw` and
// its siblings fire when a registered MACRO misbehaves, so tripping them needs
// a macro, not a `.ddd`.
//
// Neither existing bucket fits, and forcing one would be a lie:
//   * UNREACHABLE_PINS says "cannot be driven from `.ddd` source at all" — true
//     here, but the word `unreachable` would then cover codes a test DOES
//     drive, which is precisely the confusion this census exists to remove.
//   * COVERED_ELSEWHERE is frozen and, by its own header, credits coverage
//     measured ONCE — if the test that raised a code is deleted, nothing
//     notices.  That is the weakness; adding to it would inherit the weakness.
//
// So this bucket carries a POINTER, and the pointer is checked: the named file
// must exist AND must name the code.  Delete the test, rename the file, or
// remove the assertion, and this fails — which is the guarantee
// COVERED_ELSEWHERE cannot make.
// ---------------------------------------------------------------------------
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const DRIVEN_ELSEWHERE: Record<string, string> = {
  // Root-ness is a workspace fact (no other file imports this one), and the
  // missing-line check is switched on by a flag; the pointed-at file loads a
  // two-file project and drives the check with the flag set.
  "loom.version-not-root": "test/language/validators/language-version.test.ts",
  "loom.version-missing": "test/language/validators/language-version.test.ts",
  // A missing import is found by the file-system project loader, which an
  // in-memory `validate()` of one source never runs; the name-slot census
  // loads a fixture through it and asserts the code on the `import` statement.
  "loom.import-not-found": "test/system/name-slot-census.rows-a.ts",
  // The frozen-target refusal fires only for a construct added after the
  // freeze; none has been added yet, so the pointed-at file drives it with a
  // stand-in construct on every frozen platform, framework and design pack.
  "loom.target-frozen-unsupported": "test/system/frozen-target-refusal.test.ts",
  // `loom_diff`'s refusals: they judge the diff's INPUTS (a previous model
  // that does not load, a `migrations/` directory that does not read), which
  // `validate()` of one source never sees.  The pointed-at file drives both
  // through the tool catalog and asserts each code.
  "loom.diff-baseline-invalid": "test/tools/catalog.test.ts",
  "loom.migration-chain-invalid": "test/tools/catalog.test.ts",
  // `loom_migration_record`'s name refusal judges the record call's `name`
  // against the chain — an input `validate()` never sees.
  "loom.migration-name-invalid": "test/tools/catalog.test.ts",
  // The post-lowering backstop: every construct lowering cannot express is
  // refused by an AST validator first, so no source reaches it.  The pointed-at
  // file seeds an ill-formed lowering and asserts the code at its span.
  "loom.ir-ill-formed": "test/ir/verify-lowered.test.ts",
  "loom.macro-threw": "test/macro/misbehaving-macro-diagnostics.test.ts",
  "loom.macro-non-ast-result": "test/macro/misbehaving-macro-diagnostics.test.ts",
  "loom.macro-escapes-host": "test/macro/misbehaving-macro-diagnostics.test.ts",
  // The attribution wrapped around any AST diagnostic raised on macro-
  // synthesised code.  No stdlib macro synthesises an ill-typed body, so the
  // pointed-at file registers one that does and asserts the wrapped message.
  "loom.macro-synthesised": "test/macro/macro-synthesised-diagnostic-range.test.ts",
  // The body-walker GIVE-UP codes (M-T9.55).  Reachable from ordinary `.ddd`
  // source — `Stack { CreateForm { } }` reaches one — but never out of
  // `validate()`: they are attached in phase 8 by `giveUp()` and rendered into
  // the emitted page as `loom:unrendered [<code>] ...`, because codegen has no
  // diagnostic channel.  The pointed-at file drives all four through all seven
  // frontend targets and asserts each is produced (`MUST_EXERCISE`), so this
  // pointer is the same kind of claim the macro trio's is.  They move to
  // FIRING_FIXTURES the day `generate system` grows a give-up-reporting pass.
  "loom.page-primitive-arg-missing": "test/generator/_walker/walker-declines-with-a-code.test.ts",
  "loom.page-primitive-arg-invalid": "test/generator/_walker/walker-declines-with-a-code.test.ts",
  // These two are NOT reachable by varying an argless page body, so they point
  // at the tests that do reach them: a primitive that NAMES something the ui
  // cannot serve (`CreateForm { of: "Ghost" }`, the corpus witness), and the
  // per-FRONTEND porting gap, whose fire-points are the HEEx engine's
  // unsupported-primitive arm and the two procedural packs' missing-renderer
  // fallback.
  "loom.page-ref-unreachable": "test/generator/_walker/walker-give-up-corpus-shapes.test.ts",
  // Phase ⑨ too: the ambiguous-rename refusal fires only when a BASELINE
  // snapshot diffs against a source that dropped+added columns the heuristic
  // cannot collapse — `validate()` has no baseline.  Its catalog entry is new
  // (#30: the text moved out of an inline literal); the pointed-at file drives
  // it and asserts the top-level placement hint.
  "loom.migration-ambiguous-rename": "test/ir/migrations-builder.test.ts",
  // Phase ⑨: the apply order of a deployable's chains is judged over the
  // RECORDED generations (two chains each moving a table in from the other),
  // which `validate()` of one source never sees.  The pointed-at file drives
  // it through `chainHistories` and asserts the code.
  "loom.migration-move-cycle": "test/ir/plan/migration-history.test.ts",
  // Phase ⑨: whether a context changed database is judged against its chain's
  // RECORDED head, which `validate()` of one source never sees.  The
  // pointed-at file records a chain and drives the refusal.
  "loom.migration-context-changes-database": "test/system/migration-context-database.test.ts",
  // Phase ⑨, and not reachable from a `.ddd` at all: the discarded-backfill
  // invariant (F-018 §4) needs a BASELINE SNAPSHOT to diff against — one
  // generation's schema plus a second source that adds the backfilled column.
  // `validate()` has no baseline, so no fixture here can drive it. The pointed
  // -at file builds the pair and asserts the code, both directions (it also
  // pins the inert cases that must stay silent).
  "loom.migration-backfill-discarded": "test/ir/migrations-builder.test.ts",
  // Phase ⑨, same reason (F-3): the warning announcing the drop+add → RENAME
  // inference fires only when the collapse does, and the collapse needs a
  // BASELINE SNAPSHOT — one generation's schema, then a source that renames a
  // field. `validate()` has no baseline, so no fixture here reaches it. The
  // pointed-at file drives both directions: the warning on a bare drop+add
  // pair, and NO warning on a pair carrying a declared backfill (which proves
  // it tracks the COLLAPSE, not merely the diff shape).
  "loom.migration-rename-inferred": "test/ir/migrations-builder.test.ts",
  // Phase ⑨ again: "this block is spent" is a judgement against a BASELINE
  // SNAPSHOT (the schema and the applied-data ledger), which `validate()` does
  // not have. The pointed-at file drives two generations and asserts it fires
  // on the second, and stays silent on the first run, on the generation that
  // runs the block, and while one sql step is still unledgered.
  "loom.migration-block-applied": "test/ir/migrations-builder.test.ts",
  // Phase ⑨, same reason (B-20b): a unique index added to a table the
  // BASELINE already has — no baseline reaches `validate()`.  The pointed-at
  // file drives the warning, its `sql before` silencing, and the rebuild /
  // new-table / first-generation exemptions.
  "loom.migration-unique-on-existing-table": "test/ir/migrations-sql-before.test.ts",
  // Phase ⑨, same reason: an enum CHECK losing a member is judged against the
  // BASELINE's value set. The pointed-at file drives the refusal, its
  // declared-rename / `sql` / `--allow-destructive` releases, and the
  // widening / first-generation exemptions.
  "loom.migration-enum-narrowed": "test/system/migration-enum-value-set.test.ts",
  "loom.migration-projection-fill": "test/system/migration-projection-fill.test.ts",
  "loom.migration-stored-event": "test/system/migration-stored-events.test.ts",
  // Phase ⑨, same reason: a declared enum value rename announces the JSON
  // places it cannot rewrite only on a generation that runs it, against a
  // BASELINE. The pointed-at file drives it on a document-shaped aggregate and
  // its silence on a purely relational one.
  "loom.migration-enum-value-unmigrated": "test/system/migration-enum-value-rename.test.ts",
  // Phase ⑨, same reason: the destructive-change gate needs a BASELINE.  Its
  // catalog entries are the capability-column lines (a `tenantOwned` /
  // `auditable` column added to a populated table); the pointed-at file drives
  // both refusals and asserts the code and the wording.
  "loom.migration-destructive": "test/ir/migrations-capability-columns.test.ts",
  // B-20: the AST validator rejects any `sql <placement>` other than `before`.
  "loom.migration-sql-placement": "test/language/validation/migration-data-steps.test.ts",
  "loom.page-primitive-target-gap": "test/generator/elixir/heex-standalone-op-form-marker.test.ts",
};

const catalogueCodes = (): string[] => [
  ...new Set(
    Object.keys(DIAGNOSTIC_MESSAGES).map((k) =>
      codeOfMessageKey(k as keyof typeof DIAGNOSTIC_MESSAGES),
    ),
  ),
];

/** UNCOVERED's size on 2026-08-13, the day the census was taken.  Shrink-only:
 *  lowering it is the drain; raising it is what this number exists to stop.
 *
 *  38 -> 31: four codes moved to UNREACHABLE_PINS (their capability-set literal
 *  already lists every backend family, so the arm cannot be reached), and three
 *  — event-sourcing / provenanced / audited backend-unsupported — turned out to
 *  be drivable after all, through the `no db-owning deployable hosts this
 *  context` arm their pinned siblings lack.  That split is the point: "every
 *  backend supports it" is a reason to pin only when the gate has NO second
 *  arm, and reading for the second arm is what separates a real pin from a
 *  TODO.
 *
 *  31 -> 17: the backend-capability cluster.  Thirteen were latent — their
 *  gate's capability set already lists every backend-owning platform (or, for
 *  two, is empty) — and are pinned, but as CHECKED pins: `LATENT_GATES` reads
 *  the real `Set` on every run, so a sixth backend family re-arms the gate and
 *  fails the pin instead of leaving a stale claim in a comment.  The
 *  fourteenth, `loom.field-mask-unsupported`, looked identical and is NOT
 *  pinned: reading `validateFieldMask` for the `anyBackend` arm its siblings
 *  have showed it fires on a context no backend hosts, so it got a fixture.
 *  That one-in-fourteen split is the whole reason the pin block insists on
 *  reading for the second arm.
 *
 *  17 -> 9: the workflow-checks cluster.  Four are drivable and get fixtures;
 *  four are pinned after being DRIVEN rather than inherited — three preempted
 *  by scope resolution (the unknown name reports `loom.unknown-name` and the
 *  statement lowers to a generic `expr-let`, never the typed kind the arm
 *  switches on) and one by the grammar (`isolation:` without `transactional`
 *  is a parse error).  M-T9.19 had listed FOUR as unreachable; one of them,
 *  `loom.workflow-name-collision`, fires cleanly — its recorded preemption was
 *  simply wrong, which is the second false unreachability claim this census
 *  has caught in that one file. */
const UNCOVERED_BASELINE = 0;

describe("diagnostic firing census", () => {
  it("FIRING_FIXTURES is sorted by code, so concurrent additions land on different lines", () => {
    const keys = Object.keys(FIRING_FIXTURES);
    expect(keys, "keep FIRING_FIXTURES sorted by its code key").toEqual([...keys].sort());
  });

  // Keeps the LATENT_GATES pins honest.  Without this the pin is prose and its
  // truth decays silently the moment a sixth backend family registers.
  describe("the latent capability gates are still latent", () => {
    it("every entry names a code that is actually pinned", () => {
      const notPinned = LATENT_GATES.filter((g) => !(g.code in UNREACHABLE_PINS)).map(
        (g) => g.code,
      );
      expect(
        notPinned,
        "a LATENT_GATES row whose code is not in UNREACHABLE_PINS checks a claim nobody made",
      ).toEqual([]);
    });

    // The guard against a vacuous pass: the frontend roster is scraped out of the grammar, so
    // a rule rename would empty it and make every `covers-every-frontend` pin
    // pass without checking anything.
    it("the frontend roster is read from the value menu and complete", () => {
      expectReach("frontend frameworks", FRONTEND_FRAMEWORKS.length, 7);
      expect(FRONTEND_FRAMEWORKS).toContain("react");
      expect(FRONTEND_FRAMEWORKS).toContain("phoenixLiveView");
    });

    it.each(LATENT_GATES.map((g) => [g.code, g] as const))("%s", (_code, gate) => {
      if (gate.kind === "empty") {
        expect(
          [...gate.set],
          `${gate.setName} is no longer empty, so ${gate.code} can fire again — it needs a real ` +
            `FIRING_FIXTURES entry, and its UNREACHABLE_PINS entry must go`,
        ).toEqual([]);
        return;
      }
      const missing = FRONTEND_FRAMEWORKS.filter((f) => !gate.set.has(f));
      expect(
        missing,
        `${gate.setName} no longer covers every \`framework:\` the value menu admits (missing ` +
          `${missing.join(", ")}), so ${gate.code} is reachable again — either port the ` +
          `feature on those frontends or replace its pin with a FIRING_FIXTURES entry`,
      ).toEqual([]);
    });
  });

  // The half that makes DRIVEN_ELSEWHERE a claim rather than a note.
  describe("every DRIVEN_ELSEWHERE pointer still points at something", () => {
    it.each(Object.entries(DRIVEN_ELSEWHERE))("%s", (code, relPath) => {
      const abs = join(repoRoot, relPath);
      expect(existsSync(abs), `${code} points at ${relPath}, which does not exist`).toBe(true);
      // A BOUNDED match, not `toContain`.  A plain substring check passes for a
      // RENAMED code — `loom.macro-escapes-host-RENAMED` contains
      // `loom.macro-escapes-host` — so the first version of this assertion was
      // vacuous, and the mutation that should have failed it did not.  The
      // negative lookahead is what makes the pointer check real.
      const named = new RegExp(`${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9-])`);
      expect(
        named.test(readFileSync(abs, "utf8")),
        `${relPath} no longer names ${code} (as a whole code — a longer code that merely ` +
          `starts with it does not count), so the pointer credits coverage that is gone.  ` +
          `Restore the assertion, or move the code back to UNCOVERED.`,
      ).toBe(true);
    });
  });

  describe("every catalogued code is in exactly one bucket", () => {
    const buckets = {
      FIRING_FIXTURES: Object.keys(FIRING_FIXTURES),
      UNREACHABLE_PINS: Object.keys(UNREACHABLE_PINS),
      DRIVEN_ELSEWHERE: Object.keys(DRIVEN_ELSEWHERE),
      UNCOVERED: [...UNCOVERED],
      COVERED_ELSEWHERE: [...COVERED_ELSEWHERE],
    };

    it("no code is claimed by two buckets", () => {
      const seen = new Map<string, string>();
      const collisions: string[] = [];
      for (const [bucket, codes] of Object.entries(buckets)) {
        for (const c of codes) {
          const prev = seen.get(c);
          if (prev) collisions.push(`${c} — in both ${prev} and ${bucket}`);
          else seen.set(c, bucket);
        }
      }
      expect(collisions, collisions.join("\n")).toEqual([]);
    });

    it("no bucket names a code the catalogue does not define", () => {
      const catalogue = new Set(catalogueCodes());
      const orphans: string[] = [];
      for (const [bucket, codes] of Object.entries(buckets)) {
        for (const c of codes) if (!catalogue.has(c)) orphans.push(`${c} (in ${bucket})`);
      }
      expect(
        orphans,
        `These codes are listed here but no longer exist in src/diagnostics/messages.ts.\n` +
          `The check that raised them was deleted or renamed — delete the entry too:\n  ${orphans.join("\n  ")}`,
      ).toEqual([]);
    });

    it("every catalogued code is accounted for", () => {
      const claimed = new Set(Object.values(buckets).flat());
      const unplaced = catalogueCodes()
        .filter((c) => !claimed.has(c))
        .sort();
      expect(
        unplaced,
        `New diagnostic code(s) with no firing proof:\n  ${unplaced.join("\n  ")}\n\n` +
          `Add a minimal .ddd to FIRING_FIXTURES that makes the code come out of\n` +
          `validate() — that is the negative test the code is owed.  If the arm\n` +
          `cannot fire from source, add it to UNREACHABLE_PINS with the reason.\n` +
          `COVERED_ELSEWHERE is frozen at the 2026-08-13 census and takes no new\n` +
          `entries; UNCOVERED is shrink-only.`,
      ).toEqual([]);
    });
  });

  describe("every fixture raises the code it claims", () => {
    for (const [code, source] of Object.entries(FIRING_FIXTURES)) {
      it(`${code} fires`, async () => {
        const raised = (await validate(source, FIXTURE_HOST_OPTIONS[code])).diagnostics.map(
          (d) => d.code,
        );
        expect(
          raised,
          `${code} did not come out of its own fixture.  Either the fixture\n` +
            `stopped expressing the defect (a grammar or default changed under it)\n` +
            `or the check stopped firing — which is exactly what this gate exists\n` +
            `to catch.  Raised instead: ${[...new Set(raised)].join(", ") || "(nothing)"}`,
        ).toContain(code);
      });
    }
  });

  it("UNCOVERED only shrinks", () => {
    expect(
      UNCOVERED.length,
      `UNCOVERED grew.  A code with no firing proof may not be parked here —\n` +
        `write a fixture, or pin it as unreachable with a reason.`,
    ).toBeLessThanOrEqual(UNCOVERED_BASELINE);
    expect(
      UNCOVERED_BASELINE - UNCOVERED.length,
      `UNCOVERED shrank to ${UNCOVERED.length} but UNCOVERED_BASELINE still says\n` +
        `${UNCOVERED_BASELINE}.  Lower the baseline in the same PR — slack in a\n` +
        `ratchet is how it stops ratcheting (allowlist-ratchet.test.ts, same rule).`,
    ).toBeLessThan(1);
  });

  it("every pin states a reason", () => {
    const blank = Object.entries(UNREACHABLE_PINS)
      .filter(([, why]) => why.trim().length < 20)
      .map(([c]) => c);
    expect(
      blank,
      `A pin without a real reason is a TODO wearing a gate's clothes: ${blank}`,
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// `loom.unknown` never reaches a user (M-T9.56).
//
// The buckets above account for every CATALOGUED code.  `loom.unknown` is in no
// bucket because it is in no catalogue: `src/api/report.ts` synthesises it for
// any diagnostic that arrived with no `loom.*` code of its own, so it used to be
// the one string on the wire that meant "129 different conditions, take your
// pick".
//
// `diagnostic-catalog.test.ts` invariant 5 counts those SITES — zero of them
// since wave C4.  This counts their EFFECT, on the only population where a
// defect diagnostic is actually produced: the firing fixtures.  Every one of
// them is a deliberately broken `.ddd`, so if an uncoded condition were
// reachable at all, this is where it would surface.
//
// The two halves are not redundant.  The site census reads the validator
// SOURCES; this one reads what `validate()` actually hands a caller, so it also
// covers a diagnostic built somewhere the site scanner does not look — a future
// phase, a helper the AST shapes do not match — and it is the half that would
// notice if `report.ts` started synthesising the code for a new reason.
//
// The `FIXTURES_RAISING_UNKNOWN` waiver table this used to consult is gone with
// the drain: it shipped empty, and a waiver kept past the debt it waived is
// slack (`allowlist-ratchet.test.ts`, same rule).
// ---------------------------------------------------------------------------

describe("the generic code `loom.unknown` reaches no user", () => {
  it("scans the real fixture population (guard against a vacuous pass)", () => {
    expectReach("firing fixtures", Object.keys(FIRING_FIXTURES).length, 297);
  });

  for (const [code, source] of Object.entries(FIRING_FIXTURES)) {
    it(`${code}'s fixture raises no uncoded diagnostic`, async () => {
      const raised = (await validate(source)).diagnostics.filter((d) => d.code === "loom.unknown");
      expect(
        raised.map((d) => `${d.severity ?? "?"}: ${d.message}`),
        `${code}'s fixture makes an UNCODED diagnostic reach the user.  ` +
          `src/api/report.ts stamps it \`loom.unknown\`, which is not a catalogue key: ` +
          `no wording entry, no docs anchor, no fix hint in the Problems panel.  Give ` +
          `the validator site a \`loom.*\` code — the invariant-5 message in ` +
          `diagnostic-catalog.test.ts lists what the code owes.  There is no waiver ` +
          `table any more: the drain closed in wave C4 and the surface is zero.`,
      ).toEqual([]);
    });
  }
});
