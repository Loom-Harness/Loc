// ---------------------------------------------------------------------------
// The capability table's completeness gate.
//
// `src/util/target-capabilities.ts` gives every target a verdict per construct
// × position, and there is no third state.  This file holds each verdict to
// account on a WITNESS — a minimal model that uses the construct on that
// target:
//
//   supported — the witness validates clean and `generate system` renders it
//               with no `codegen:unrendered` give-up (and no throw).  Where a
//               check over the whole ui refuses the witness first, the cell
//               asserts that refusal instead (`refusedFirst`): a page's api call
//               on a frozen frontend, and an aggregate named on a page.
//   refused   — the witness draws `loom.target-unsupported` with the row's own
//               `loom.target-unsupported#<slug>` message.
//   owned     — the witness draws the owning check's code.
//
// So a row cannot claim "supported" for a target that degrades it, and a
// refusal cannot exist without the diagnostic that raises it.  Two more legs
// keep the check itself honest: every detector finds its witness (refuse every
// cell and each construct must fire), and every `#<slug>` message in the
// catalog is used by some row.
// ---------------------------------------------------------------------------

import { describe, expect, it } from "vitest";
import { DIAGNOSTIC_MESSAGES } from "../../src/diagnostics/messages.js";
import { GIVE_UP_SENTINEL } from "../../src/generator/_walker/give-up.js";
import { enrichLoomModel } from "../../src/ir/enrich/enrichments.js";
import { lowerModel } from "../../src/ir/lower/lower.js";
import {
  BACKEND_DETECTORS,
  UI_DETECTORS,
  validateTargetCapabilities,
} from "../../src/ir/validate/checks/target-capability-checks.js";
import { validateLoomModel } from "../../src/ir/validate/validate.js";
import {
  ADAPTER_REFUSALS,
  ALL_UI_CONSTRUCTS,
  BACKEND_CONSTRUCTS,
  type BackendConstruct,
  type CapabilityVerdict,
  OWNED_UI_CONSTRUCTS,
  type OwnedUiConstruct,
  type RefusableUiConstruct,
  TARGET_CAPABILITIES,
  UI_CONSTRUCT_REFUSAL,
  UI_CONSTRUCTS,
  type UiConstruct,
  uiTables,
} from "../../src/util/target-capabilities.js";
import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { generateSystemFiles, parseString, parseValid } from "../_helpers/index.js";
import { theSystem } from "../_helpers/system-view.js";
import { designClauseFor, platformSource } from "../fixtures/corpus/backends.js";

// --- witnesses ---------------------------------------------------------------

/** The deployables a ui framework implies: a JS frontend is its own bundle
 *  deployable over a node backend; Feliz and Flutter self-host; a
 *  phoenixLiveView ui is served BY its elixir backend. */
function uiTopology(framework: string, uiName: string): string {
  if (framework === "phoenixLiveView") {
    return `deployable app { platform: elixir design: coreComponents, contexts: [Orders], resources: [st], serves: SalesApi, ui: ${uiName} { SalesApi: app }, port: 4000 }`;
  }
  const host = framework === "feliz" || framework === "flutter" ? framework : "web";
  return `deployable api { platform: node, contexts: [Orders], resources: [st], serves: SalesApi, port: 3000 }
  deployable web { platform: ${host}${designClauseFor(framework)}, targets: api, port: 3001, ui: ${uiName} { SalesApi: api } }`;
}

/** A system whose one ui page body is `body`, rendered by `framework`. */
const uiWitness = (framework: string, body: string, contextExtra = "", aggMods = ""): string =>
  bindUiApis(`
system W {
  subdomain Sales {
    context Orders has handlers {
      enum Tier { Basic Gold }
      aggregate Customer ${aggMods}{ name: string  tier: Tier  spend: money }
      ${contextExtra}
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ui WebApp {
    framework: ${framework}
    page X(id: Customer id) { route: "/x/:id"  title: "X"  body: ${body} }
  }
  ${uiTopology(framework, "WebApp")}
}
`);

const UI_WITNESSES: Readonly<Record<RefusableUiConstruct, (framework: string) => string>> = {
  "primitive:DataGrid@body": (fw) =>
    uiWitness(
      fw,
      `QueryView { of: SalesApi.listCustomer(), data: rows => DataGrid { Column { "Name", o => o.name, sortable: true }, rows: rows } }`,
    ),
  "primitive:Chart@body": (fw) =>
    uiWitness(
      fw,
      `Stack { Chart { kind: "bar", of: SalesApi.listSpendByTier(), x: r => r.tier, y: r => r.spend } }`,
      `projection SpendByTier {
        tier: Tier  spend: money
        from Customer as c
        group by c.tier
        select tier = c.tier, spend = sum(c.spend)
      }`,
    ),
  "primitive:Dropdown@body": (fw) =>
    uiWitness(
      fw,
      `Stack { Dropdown { trigger: Avatar { decorative: true }, label: "Account", Text { "Profile" } } }`,
    ),
  "primitive:Money-locale-format@body": (fw) =>
    uiWitness(
      fw,
      `QueryView { of: SalesApi.getCustomerById(id: id), data: c => Money { c.spend, currency: "EUR", format: "locale" } }`,
    ),
  "read:entity-history@body": (fw) =>
    uiWitness(
      fw,
      `QueryView { of: SalesApi.Customer.history(id), data: entries => Timeline { entries } }`,
      "",
      "is changeAudited, has crud ",
    ),
  "form:payload-array-param@workflow-form": (fw) =>
    ownedWitness(fw, {
      contextExtra: `payload Line { sku: string  qty: int }
      workflow Place { create(lines: Line[]) { send NewCustomer { name: "x" } } }
      command NewCustomer { name: string }
      commandHandler NewCustomer(cmd: NewCustomer) { let c = Customer.create(name: cmd.name) }`,
      body: `WorkflowForm { SalesApi.startPlace }`,
    }),
  "stmt:match-await-standard-op@action": (fw) =>
    ownedWitness(fw, {
      contextExtra: `error Rejected { reason: string }`,
      aggBody: `operation confirm(): Customer or Rejected { name := "c" }
        destroy { }`,
      pageExtra: `state { message: string = "" }
      action go() {
        match await SalesApi.Customer.delete() {
          Customer o => { message := o.name }
          Rejected r => { message := r.reason }
        }
      }`,
      body: `Button { "go", onClick: go }`,
    }),
  "return:payload-or-error@api-client": (fw) =>
    ownedWitness(fw, {
      contextExtra: `response Snap { note: string }
      error Bad { resource: string }`,
      aggBody: `operation snap(): Snap or Bad { return Snap { note: "a" } }`,
      body: `Text { SalesApi.listCustomer().isLoading }`,
    }),
};

// --- owned-construct witnesses -------------------------------------------------

interface OwnedSpec {
  readonly body?: string;
  readonly aggBody?: string;
  readonly contextExtra?: string;
  readonly uiExtra?: string;
  readonly pageExtra?: string;
  /** Needs a signed-in user: `auth: ui` on a frontend, `auth: required` on a
   *  LiveView host. */
  readonly auth?: boolean;
}

/** A system exercising one owned construct on `framework`.  The auth topology
 *  mirrors what each framework family can state: a frontend deployable guards
 *  itself (`auth: ui`) over an `auth: required` node backend; a LiveView host
 *  is fullstack, so `auth: required` sits on the host itself. */
function ownedWitness(framework: string, spec: OwnedSpec): string {
  const lv = framework === "phoenixLiveView";
  const host = framework === "feliz" || framework === "flutter" ? framework : "web";
  const deployables = lv
    ? `deployable app { platform: elixir design: coreComponents, contexts: [Orders], resources: [st], serves: SalesApi, ui: WebApp { SalesApi: app }, port: 4000${spec.auth ? ", auth: required" : ""} }`
    : `deployable api { platform: node, contexts: [Orders], resources: [st], serves: SalesApi, port: 3000${spec.auth ? ", auth: required" : ""} }
  deployable web { platform: ${host}${designClauseFor(framework)}, targets: api, port: 3001, ui: WebApp { SalesApi: api }${spec.auth ? ", auth: ui" : ""} }`;
  return bindUiApis(`
system W {
  roles { hr agent manager admin }
  ${spec.auth ? "user { id: string  role: string }  auth { provider: keycloak  enforcement: opt }" : ""}
  subdomain Sales {
    context Orders has handlers {
      aggregate Customer { name: string  ${spec.aggBody ?? ""} }
      ${spec.contextExtra ?? ""}
    }
  }
  api SalesApi has routes(of: Sales)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg }
  ui WebApp {
    framework: ${framework}
    ${spec.uiExtra ?? ""}
    page X(id: Customer id) {
      route: "/x/:id"
      title: "X"
      ${spec.pageExtra ?? ""}
      body: ${spec.body ?? `Heading { "x" }`}
    }
  }
  ${deployables}
}
`);
}

const OWNED_WITNESSES: Readonly<Record<OwnedUiConstruct, (framework: string) => string>> = {
  "stmt:match-await@component-action": (fw) =>
    ownedWitness(fw, {
      aggBody: `operation reserve(): Customer { return this }`,
      uiExtra: `component Confirmer(customer: Customer id) {
      state { note: string = "" }
      action go() {
        match await SalesApi.reserveCustomer(id: customer) {
          Customer o => { note := o.name }
          else => { note := "x" }
        }
      }
      body: Button { "Go", onClick: go }
    }`,
      body: `Confirmer(customer: id)`,
    }),
  "read:projection@body": (fw) =>
    ownedWitness(fw, {
      contextExtra: `projection Totals { n: int  from Customer as c  select n = count }`,
      body: `QueryView { of: SalesApi.getTotals(), data: t => Stat { "N", t.n } }`,
    }),
  "primitive:Table-filter@body": (fw) =>
    ownedWitness(fw, {
      pageExtra: `state { q: string = ""  pageNum: int = 1 }`,
      body: `QueryView { of: SalesApi.listCustomer(page: pageNum, pageSize: 20), paged: true, data: rows => Table { rows: rows.items, page: pageNum, totalPages: rows.totalPages, filter: q, Column { "Name", o => Text { o.name } } } }`,
    }),
  "primitive:Modal-open-op-form@body": (fw) =>
    ownedWitness(fw, {
      aggBody: `operation activate() { }`,
      pageExtra: `state { showModal: bool = false }`,
      body: `Tabs { Tab { "Ops", Modal { open: showModal, title: "Activate", OperationForm { SalesApi.activateCustomer(id: id) } } } }`,
    }),
  "decl:extern-component@ui": (fw) =>
    ownedWitness(fw, {
      uiExtra: `component P(head: slot) extern from "widgets/p"`,
      body: `Stack { P(head: Text { "hi" }) }`,
    }),
  "gate:page-requires-full-expr@page": (fw) =>
    // The closed gate tables have no form for a conversion; the HEEx general
    // expression renderer takes the `null` that the frozen tables refuse.
    ownedWitness(fw, {
      auth: true,
      pageExtra:
        fw === "phoenixLiveView"
          ? `requires currentUser.role != null`
          : `requires string(currentUser.role) == "admin"`,
    }),
  "stmt:backend-body@ui-body": (fw) =>
    ownedWitness(fw, {
      pageExtra: `state { n: int = 0 }
      action bump() { return 1 }`,
      body: `Button { "bump", onClick: bump }`,
    }),
  "handler:live-event@ui": (fw) =>
    ownedWitness(fw, {
      contextExtra: `published event Placed is tenantOwned { customer: Customer id, at: datetime }
      channel Lifecycle { carries: Placed  delivery: broadcast  retention: ephemeral }`,
      uiExtra: `on Orders.Placed(e) { toast("placed") }`,
    }),
  "auth:ui-guard@deployable": (fw) => {
    // A LiveView ui reaches the `auth: ui` gate only as a bundle served by a
    // separate deployable, so the witness hosts it the same way.
    if (fw !== "phoenixLiveView") return ownedWitness(fw, { auth: true });
    return ownedWitness("phoenixLiveView", { auth: true }).replace(
      /deployable app \{[^\n]*\n?/,
      `deployable api { platform: node, contexts: [Orders], resources: [st], serves: SalesApi, port: 3000, auth: required }
  deployable web { platform: elixir design: coreComponents, targets: api, ui: WebApp { SalesApi: api }, port: 3001, auth: ui }
`,
    );
  },
};

/** A context with one plain aggregate, its resources and a deployable hosting
 *  it on `platform`.  `storages` / `resources` are the lines under test. */
const resourceWitness = (
  platform: string,
  storages: string,
  resources: string,
  listed = "st",
): string =>
  bindUiApis(`
system W {
  subdomain Core {
    context Main has handlers {
      aggregate Thing has crud { label: string }
    }
  }
  api MainApi has routes(of: Core) { }
  ${storages}
  ${resources}
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [${listed}], serves: MainApi, port: 3000 }
}
`);

/** `state` on a storage of `type`: the persistence-kind cell for a storage
 *  type. */
const storageTypeWitness = (platform: string, type: string): string =>
  resourceWitness(
    platform,
    `storage pg { type: ${type} }`,
    "resource st { for: Main, kind: state, use: pg }",
  );

/** A `state` resource plus one extra resource of `kind` carrying `knob`, both
 *  listed by the deployable: a detector reads only what a deployable wires. */
const knobWitness = (platform: string, kind: string, knob: string): string =>
  resourceWitness(
    platform,
    kind === "cache"
      ? "storage pg { type: postgres }\n  storage rd { type: redis }"
      : "storage pg { type: postgres }",
    `resource st { for: Main, kind: state, use: pg${kind === "state" ? `, ${knob}` : ""} }` +
      (kind === "state"
        ? ""
        : `\n  resource kn { for: Main, kind: ${kind}, use: ${kind === "cache" ? "rd" : "pg"}, ${knob} }`),
    kind === "state" ? "st" : "st, kn",
  );

/** An aggregate with a masked field and one sink of it (`aggBody` / `ctxExtra`). */
const maskSinkWitness = (platform: string, aggBody: string, ctxExtra = ""): string =>
  bindUiApis(`
system S {
  roles { hr }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain M { context C has handlers {
    aggregate P has crud {
      name: string
      ssn: string mask unless currentUser.role == hr
      ${aggBody}
    }
    ${ctxExtra}
  } }
  storage db { type: postgres }
  resource st { for: C, kind: state, use: db }
  deployable api { platform: ${platformSource(platform)}  contexts: [C]  resources: [st]  serves: none port: 8080  auth: required }
}
`);

/** A ledger context whose `Account.withdraw` answers `int or Insufficient`,
 *  plus `members`, hosted on `platform`. */
const ledgerWitness = (platform: string, members: string, layout = ""): string =>
  bindUiApis(`
system Bank {
  subdomain D {
    context Ledger has handlers {
      error Insufficient { needed: int }
      aggregate Account has crud {
        balance: int
        operation withdraw(amt: int): int or Insufficient {
          balance := balance - amt
          return balance
        }
      }
      ${members}
    }
  }
  storage pg { type: postgres }
  resource st { for: Ledger, kind: state, use: pg${layout} }
  deployable d { platform: ${platformSource(platform)}, contexts: [Ledger], resources: [st], serves: none port: 4000 }
}
`);

/** A `Note` aggregate carrying `ops`, served on `platform`. */
const noteWitness = (platform: string, ops: string, auth = false): string =>
  bindUiApis(`
system W {
  roles { hr agent manager admin }
  ${auth ? "user { id: guid  role: string }  auth { provider: keycloak  enforcement: opt }" : ""}
  subdomain D { context Sales has handlers {
    aggregate Note has crud {
      text: string
      ${ops}
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Sales, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Sales], resources: [st], serves: A, port: 4000${auth ? ", auth: required" : ""} }
}
`);

/** One witness per backend construct, hosted on `platform`. */
const BACKEND_WITNESSES: Readonly<Record<BackendConstruct, (platform: string) => string>> = {
  // An event-sourced aggregate whose create carries a `requires`.
  "stmt:requires@event-sourced-create": (platform) =>
    bindUiApis(`
system W {
  roles { agent }
  subdomain Core {
    context Main has handlers {
      event Opened is tenantOwned { thing: Thing id, label: string }
      aggregate Thing persistedAs: eventLog {
        label: string
        create open(label: string) requires currentUser.role == agent {
          emit Opened { thing: id, label: label }
        }
        apply(e: Opened) { label := e.label }
      }
    }
  }
  api MainApi has routes(of: Core) { }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource es { for: Main, kind: eventLog, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st, es], serves: MainApi, port: 3000, auth: required }
}
`),
  // The issue-#3969 shape: a bulk read feeding a mutation under `deny write`.
  "effect:mutate-held-row@command-body": (platform) =>
    bindUiApis(`
system W {
  roles { hr agent manager admin }
  user { id: guid  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Ledger is tenantOwned has crud {
        label: string
        hits: int = 0
        operation touch() { hits := hits + 1 }
      }
      aggregate Org has crud { name: string }
      criterion AnyLedger of Ledger = hits >= 0
      workflow touchLedgers transactional: default {
        create() {
          let rows = Ledger.all(AnyLedger, page: { offset: 0, limit: 50 })
          for l in rows { send TouchLedger { id: l.id } }
        }
      }
      policy { deny write on Ledger }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st], serves: MainApi, port: 3000, auth: required, tenant: user.tenantId }
}
`),
  // A shareable state aggregate: its share aggregate, grantee rules and gate.
  "capability:shareable@aggregate": (platform) =>
    bindUiApis(`
system W {
  roles { manager admin }
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has sharing, crud { title: string }
      policy { allow share on Doc when currentUser.role == manager }
      policy { write Org requires currentUser.role == admin }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st], serves: MainApi, port: 3000, auth: required, tenant: user.tenantId }
}
`),
  // An event-sourced aggregate whose stream carries its tenant.
  // A criterion read that keeps the tenant floor over a tenant event stream.
  "retrieval:tenant-scoped@event-sourced": (platform) =>
    bindUiApis(`
system W {
  roles { hr agent manager admin }
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      event Opened is tenantOwned { ledger: Ledger id, code: string }
      aggregate Ledger persistedAs: eventLog is tenantOwned {
        code: string
        create open(code: string) { emit Opened { ledger: id, code: code } }
        apply(e: Opened) { code := e.code }
      }
      criterion ByCode(c: string) of Ledger = this.code == c
      query Coded { c: string }
      queryHandler Coded(q: Coded): Ledger[] {
        let xs = Ledger.all(ByCode(q.c))
        return xs
      }
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api MainApi has routes(of: Core) { route GET "/coded" send Main.Coded }
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource es { for: Main, kind: eventLog, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st, es], serves: MainApi, port: 3000, auth: required, tenant: user.tenantId }
}
`),
  "capability:tenantOwned@event-sourced": (platform) =>
    bindUiApis(`
system W {
  roles { hr agent manager admin }
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      event Opened is tenantOwned { ledger: Ledger id }
      aggregate Ledger persistedAs: eventLog is tenantOwned {
        opened: bool
        create open() { emit Opened { ledger: id } }
        apply(e: Opened) { opened := true }
      }
      aggregate Org has crud { name: string }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api MainApi has routes(of: Core) { }
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource es { for: Main, kind: eventLog, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st, es], serves: MainApi, port: 3000, auth: required, tenant: user.tenantId }
}
`),
  // The deployable wires the cache, so its by-id read is cached.
  "resource:cache@resource": (platform) =>
    resourceWitness(
      platform,
      "storage pg { type: postgres }\n  storage rd { type: redis }",
      "resource st { for: Main, kind: state, use: pg }\n  resource ca { for: Main, kind: cache, use: rd, ttl: 30s }",
    ).replace("resources: [st]", "resources: [st, ca]"),
  "knob:readonly@resource": (platform) => knobWitness(platform, "state", "readonly: true"),
  "resource:eventLog-on-kafka@resource": (platform) =>
    resourceWitness(
      platform,
      "storage pg { type: postgres }\n  storage kf { type: kafka }",
      "resource st { for: Main, kind: state, use: pg }\n  resource ev { for: Main, kind: eventLog, use: kf }",
      "st, ev",
    ),
  "storage:mysql@resource": (platform) => storageTypeWitness(platform, "mysql"),
  "storage:sqlite@resource": (platform) => storageTypeWitness(platform, "sqlite"),
  "storage:inMemory@resource": (platform) => storageTypeWitness(platform, "inMemory"),
  "publish:event-sourced@broker-channel": (platform) =>
    bindUiApis(`
system Bk {
  subdomain Core {
    context Bookings has handlers {
      event Booked is tenantOwned { booking: Booking id, who: string }
      aggregate Booking persistedAs: eventLog {
        who: string
        create book(who: string) { emit Booked { booking: id, who: who } }
        apply(e: Booked) { who := e.who }
      }
      channel Lifecycle { carries: Booked  delivery: queue  retention: work }
    }
  }
  api BApi has routes(of: Core)
  storage pg { type: postgres }
  storage bus { type: rabbitmq }
  resource log { for: Bookings, kind: eventLog, use: pg }
  channelSource lifecycleBus { for: Lifecycle, use: bus }
  deployable d { platform: ${platformSource(platform)} contexts: [Bookings] resources: [log] channels: [lifecycleBus] serves: BApi port: 4000 }
}
`),
  // A projection on another deployable reading a shareable aggregate's table.
  "read:shareable-off-host@deployable": (platform) =>
    bindUiApis(`
system W {
  roles { admin }
  user { id: string  tenantId: Org id  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context A has handlers {
      aggregate Org has crud { name: string }
      aggregate Doc is tenantOwned has sharing, crud { title: string }
      policy { write Org requires currentUser.role == admin }
    }
    context B has handlers {
      projection DocCount {
        n: int
        from A.Doc as d
        select n = count()
      }
    }
  }
  storage pg { type: postgres }
  resource a { for: A, kind: state, use: pg }
  deployable da { platform: ${platformSource(platform)}, contexts: [A], resources: [a], serves: none port: 3000, auth: required, tenant: user.tenantId }
  deployable d { platform: ${platformSource(platform)}, contexts: [B], serves: none port: 3001, auth: required, tenant: user.tenantId }
}
`),
  "call:auth-required-api@resource": (platform) =>
    bindUiApis(`
system S {
  roles { hr agent manager admin }
  user { id: string  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Net { context Orgs has handlers { aggregate Org has crud { name: string }  } }
  subdomain Shop { context Sales has handlers {
    aggregate Sale has crud { label: string }
    workflow record { create(org: Orgs.Org id, label: string) {
      let o = orgs.getOrgById(org)
      send CreateSale { label: o.name + ":" + label } } } } }
  api NetApi has routes(of: Net)
  api ShopApi has routes(of: Shop)
  storage pg { type: postgres }
  resource orgState { for: Orgs, kind: state, use: pg }
  resource saleState { for: Sales, kind: state, use: pg }
  resource orgs { for: Sales, kind: api, use: NetApi }
  deployable netSvc { platform: ${platformSource(platform)} contexts: [Orgs] resources: [orgState] serves: NetApi auth: required port: 3000 }
  deployable shopSvc { platform: ${platformSource(platform)} contexts: [Sales] resources: [saleState, orgs] serves: ShopApi port: 3001 auth: required }
}
`),
  "timer:broker-channel@deployable": (platform) =>
    bindUiApis(`
system T {
  subdomain Up { context Clock has handlers {
    aggregate Run has crud { label: string }
    published event Tick is tenantOwned { at: datetime }
    channel Ticks { carries: Tick  delivery: queue  retention: work } } }
  subdomain Down { context Billing has handlers {
    aggregate Cut has crud { at: datetime }
    workflow OnTick {
      on(t: Clock.Tick) { send CreateCut { at: t.at } } } } }
  api ClockApi has routes(of: Up)
  api BillApi has routes(of: Down)
  storage pg { type: postgres }
  storage bus { type: kafka }
  resource clockState { for: Clock, kind: state, use: pg }
  resource billState { for: Billing, kind: state, use: pg }
  channelSource tb { for: Ticks, use: bus }
  timerSource t { for: Tick, every: 30s }
  deployable up { platform: ${platformSource(platform)} contexts: [Clock] resources: [clockState] serves: ClockApi port: 4000 channels: [tb] }
  deployable down { platform: ${platformSource(platform)} contexts: [Billing] resources: [billState] serves: BillApi port: 4001 channels: [tb] }
}
`),
  // A relational aggregate persisting a reference to a tenantOwned target.
  "reference:tenant-owned@state": (platform) =>
    bindUiApis(`
system R {
  roles { hr agent manager admin }
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org has crud { name: string }
      aggregate Invoice is tenantOwned has crud { number: string }
      aggregate Payment is tenantOwned has crud { invoice: Invoice id  amount: int }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st], serves: MainApi, port: 3000, auth: required, tenant: user.tenantId }
}
`),
  // The same reference held in a jsonb document.
  "reference:tenant-owned@non-relational": (platform) =>
    bindUiApis(`
system R {
  roles { hr agent manager admin }
  user { id: string  tenantId: Org id }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    tenancy using Org
    context Main has handlers {
      aggregate Org has crud { name: string }
      aggregate Invoice is tenantOwned has crud { number: string }
      aggregate Payment is tenantOwned has crud { invoice: Invoice id  amount: int }
      policy { write Org requires currentUser.isSystem }
    }
  }
  api MainApi has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg, shape: { Payment: document } }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st], serves: MainApi, port: 3000, auth: required, tenant: user.tenantId }
}
`),
  "derived:reads-masked-field@aggregate": (platform) =>
    bindUiApis(`
system F5 {
  roles { hr agent manager admin }
  user { id: guid  permissions: string[] }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core {
    permissions { pii }
    context Books has handlers {
      aggregate Driver has crud {
        name: string
        ssn: string mask unless currentUser.permissions.contains(permissions.pii)
        derived display: string = name + " / " + ssn
      }
    }
  }
  api BooksApi has routes(of: Core)
  storage primary { type: postgres }
  resource booksState { for: Books, kind: state, use: primary }
  deployable d { platform: ${platformSource(platform)}  contexts: [Books]  resources: [booksState]  serves: BooksApi  port: 4000  auth: required }
}
`),
  "criterion:reads-masked-field@context": (platform) =>
    bindUiApis(`
system M {
  roles { hr }
  user { id: guid  role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Core { context C has handlers {
    aggregate Driver has crud { name: string  ssn: string mask unless currentUser.role == hr }
    criterion BySsn(s: string) of Driver = this.ssn == s
    query GetDriverBySsn { s: string }
    queryHandler GetDriverBySsn(q: GetDriverBySsn): Driver {
      if let d = Driver.find(BySsn(q.s)) { return d } else { notFound }
    }
  } }
  api A has routes(of: Core)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)} contexts: [C] resources: [st] serves: A port: 4000 auth: required }
}
`),
  "field:valueobject-collection@entity-part": (platform) =>
    resourceWitness(
      platform,
      "storage pg { type: postgres }",
      "resource st { for: Main, kind: state, use: pg }",
    ).replace(
      "aggregate Thing has crud { label: string }",
      `valueObject Tag { v: string }
      aggregate Thing has crud {
        label: string
        contains lines: Line[]
        entity Line { qty: int  tags: Tag[] }
      }`,
    ),
  "emit:masked-value@channel-event": (platform) =>
    maskSinkWitness(
      platform,
      "operation ping() { emit Pinged { p: id, ssn: ssn } }",
      "event Pinged is tenantOwned { p: P id  ssn: string }\n    channel Out { carries: Pinged  retention: ephemeral }",
    ),
  "unique:masked-field@aggregate": (platform) => maskSinkWitness(platform, "unique (ssn)"),
  "invariant:nested-valueobject@valueobject": (platform) =>
    resourceWitness(
      platform,
      "storage pg { type: postgres }",
      "resource st { for: Main, kind: state, use: pg }",
    ).replace(
      "aggregate Thing has crud { label: string }",
      `valueObject Amount { value: int  invariant value >= 0 }
      valueObject Discount { cap: Amount }
      aggregate Thing has crud { label: string  discount: Discount }`,
    ),
  // A transactional workflow that sends a command (D-WORKFLOW-STEPS).
  "stmt:send@workflow-body": (platform) =>
    ledgerWitness(
      platform,
      `command Credit { amount: int }
      commandHandler CreditHandler(cmd: Credit) { }
      workflow Topup transactional: default {
        create(amount: int) {
          send Credit { amount: amount }
        }
      }`,
    ),
  // A context-level save-time precondition, guarding every aggregate's update.
  "member:precondition@save": (platform) =>
    ledgerWitness(platform, `precondition onUpdate persisted.balance == balance`),
  // A save-time precondition on a document-shaped aggregate, whose one JSON
  // column no adapter guards.
  "member:precondition@unrendered-shape": (platform) =>
    ledgerWitness(
      platform,
      `aggregate Blob {
        n: int
        precondition onUpdate persisted.n == n
      }
     `,
      ", shape: { Blob: document }",
    ),
  // A routed workflow `create` answering `T or E`.
  "return:expected-failure@entry-point": (platform) =>
    ledgerWitness(
      platform,
      `workflow W transactional: default { create(n: int): int or Insufficient { return n } }`,
    ),
  // A guard inside an operation's `match` arm.
  "stmt:match-arm-shape@body": (platform) =>
    noteWitness(
      platform,
      `operation set(n: string?) {
          match n {
            string s => { precondition s.length > 0  text := s }
            else => { }
          }
        }`,
    ),
  // A reference collection read by an invariant.
  "invariant:unvalidated-shape@aggregate": (platform) =>
    bindUiApis(`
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
  deployable api { platform: ${platformSource(platform)} contexts: [Shop] resources: [st] serves: none port: 4000 }
}`),
  // A sibling-operation call bound with `let` rather than returned whole.
  "call:op-self-non-tail@operation": (platform) =>
    noteWitness(
      platform,
      `operation reserve(): string { return text }
        operation summarize(): string {
          let x = reserve()
          return x
        }`,
    ),
  // A bare call to a private operation whose body reads `currentUser`.
  "call:private-op-reads-principal@operation": (platform) =>
    noteWitness(
      platform,
      `operation bump() {
          text := "b"
          recompute()
        }
        private operation recompute() requires currentUser.role == admin {
          text := "r"
        }`,
      true,
    ),
  // A document operation guarded on a derived that calls a value-object
  // function.
  "op:document-residue@aggregate": (platform) =>
    bindUiApis(`
system Shop {
  subdomain Sales {
    context Shop has handlers {
      valueObject Price {
        amount: int
        currency: string
        function caption(): string = currency
      }
      aggregate Cart has crud {
        qty: int
        price: Price
        derived tag: string = price.caption()
        operation bump() {
          precondition tag != ""
          qty := qty + 1
        }
      }
    }
  }
  storage pg { type: postgres }
  resource shopState { for: Shop, kind: state, use: pg, shape: { Cart: document } }
  deployable api { platform: ${platformSource(platform)}, contexts: [Shop], resources: [shopState], serves: none port: 4000 }
}`),
  // A document aggregate's stamp computed from its own fields.
  "stamp:reads-aggregate@document": (platform) =>
    bindUiApis(`
system P {
  subdomain D { context Orders has handlers {
    aggregate Order has crud {
      qty: int
      stamped total: int
      function doubled(): int = qty * 2
      stamp onCreate { total := doubled() }
    }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: Orders, kind: state, use: pg, shape: { Order: document } }
  deployable d { platform: ${platformSource(platform)}, contexts: [Orders], resources: [st], serves: A, port: 4000 }
}`),
  // A value object whose wire-model name is another value object's name.
  "names:python-wire-model@valueobject": (platform) =>
    bindUiApis(`
system P {
  subdomain D { context C has handlers {
    valueObject Base { a: int }
    valueObject BaseModel { b: int }
    aggregate Holder has crud { x: Base, y: BaseModel }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [C], resources: [st], serves: A, port: 4000 }
}`),
  // An aggregate named like a library type the java units import.
  "names:java-library-type@aggregate": (platform) =>
    bindUiApis(`
system P {
  subdomain D { context C has handlers {
    aggregate UUID has crud { n: int }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [C], resources: [st], serves: A, port: 4000 }
}`),
  // An event-sourced command that calls a sibling command.
  "stmt:non-event@event-sourced-command": (platform) =>
    bindUiApis(`
system Bank {
  subdomain Core {
    context Main has handlers {
      event Credited is tenantOwned { account: Account id, n: int }
      event Opened is tenantOwned { account: Account id }
      aggregate Account persistedAs: eventLog {
        balance: int
        create open() { emit Opened { account: id } }
        operation credit(n: int) { emit Credited { account: id, n: n } }
        operation topUp(n: int) { credit(n) }
        apply(e: Opened) { balance := 0 }
        apply(e: Credited) { balance := balance + e.n }
      }
    }
  }
  api MainApi has routes(of: Core) { }
  storage pg { type: postgres }
  resource st { for: Main, kind: state, use: pg }
  resource es { for: Main, kind: eventLog, use: pg }
  deployable d { platform: ${platformSource(platform)}, contexts: [Main], resources: [st, es], serves: MainApi, port: 3000 }
}
`),
};

// --- the cells ---------------------------------------------------------------

interface Cell {
  readonly id: string;
  /** Parse without the phase-④ validators.  Only for a cell whose owning IR
   *  check sits behind an earlier grammar-level refusal (see its use). */
  readonly lenient?: boolean;
  readonly verdict: CapabilityVerdict;
  readonly source: string;
}

const isOwnedConstruct = (c: UiConstruct): c is OwnedUiConstruct =>
  (OWNED_UI_CONSTRUCTS as readonly string[]).includes(c);

function cells(): Cell[] {
  const out: Cell[] = [];
  for (const ui of uiTables()) {
    for (const fw of ui.frameworks) {
      for (const c of ALL_UI_CONSTRUCTS) {
        out.push({
          id: `${fw}|${c}`,
          verdict: ui.constructs[c],
          source: isOwnedConstruct(c) ? OWNED_WITNESSES[c](fw) : UI_WITNESSES[c](fw),
          // `auth: ui` on a LiveView deployable is already a phase-④ error; the
          // IR check is the backstop behind it, reached only without that tier.
          lenient: c === "auth:ui-guard@deployable" && fw === "phoenixLiveView",
        });
      }
    }
  }
  for (const [platform, table] of Object.entries(TARGET_CAPABILITIES)) {
    for (const c of table.backend ? BACKEND_CONSTRUCTS : []) {
      out.push({
        id: `${platform}|${c}`,
        verdict: table.backend![c],
        source: BACKEND_WITNESSES[c](platform),
      });
    }
  }
  return out;
}

async function validateSource(src: string, lenient = false) {
  const model = lenient
    ? (await parseString(src, { validate: false })).model
    : await parseValid(src);
  return validateLoomModel(enrichLoomModel(lowerModel(model)));
}

/** Constructs a page can only spell by naming an aggregate, with the code every
 *  ui refuses that spelling with. */
const AGGREGATE_SPELLED: Partial<Record<UiConstruct, string>> = {
  "read:entity-history@body": "loom.ui-read-api-shaped",
  "stmt:match-await-standard-op@action": "loom.ui-call-api-shaped",
};

/** The refusal of the whole ui that a `supported` cell's witness meets first. */
function refusedFirst(cell: Cell): string | undefined {
  const [framework, construct] = cell.id.split("|") as [string, UiConstruct];
  if (!(ALL_UI_CONSTRUCTS as readonly string[]).includes(construct)) return undefined;
  const callsApi = /\bSalesApi\.[a-z]\w*/.test(cell.source);
  return (
    AGGREGATE_SPELLED[construct] ??
    (callsApi && framework !== "react" ? "loom.target-frozen-unsupported" : undefined)
  );
}

const OWNED_CODES = (): string[] =>
  cells().flatMap((c) => (c.verdict.verdict === "owned" ? [c.verdict.code] : []));

/** The generated file that proves a `supported` resource-kind row is realized
 *  rather than silently degraded to the Postgres default, per platform. */
const REALIZATION_WITNESSES: Partial<
  Record<BackendConstruct, Partial<Record<string, (paths: readonly string[]) => boolean>>>
> = {
  // The by-id read cache module (`src/ir/plan/cache.ts` rendered).
  "resource:cache@resource": {
    node: (paths) => paths.some((p) => p.endsWith("cache/by-id-cache.ts")),
    java: (paths) => paths.some((p) => p.endsWith("/ByIdCaches.java")),
    dotnet: (paths) => paths.some((p) => p.endsWith("Caching/ByIdCache.cs")),
    python: (paths) => paths.some((p) => p.endsWith("app/host/by_id_cache.py")),
    elixir: (paths) => paths.some((p) => p.endsWith("by_id_cache.ex")),
  },
};

describe("capability table — every cell is implemented (with a witness) or refused (with a code)", () => {
  it("covers every UI framework and every backend", () => {
    // A vacuous pass would be a table nobody iterates.
    const ids = cells().map((c) => c.id.split("|")[0]);
    expect(new Set(ids)).toEqual(
      new Set([
        "react",
        "vue",
        "svelte",
        "angular",
        "feliz",
        "flutter",
        "phoenixLiveView",
        "node",
        "dotnet",
        "python",
        "java",
        "elixir",
      ]),
    );
  });

  // The `supported` leg below cannot tell a realized storage type from one that
  // silently falls back to Postgres: the witness validates clean and generates
  // with no give-up either way.  So a resource-kind / storage-type row may not
  // be `supported` until a witness proves the generated output differs from the
  // Postgres default (the migrations, the ORM mapping, the compose service).
  it("a resource-kind or storage-type row is never `supported` without a realization witness", async () => {
    const unproven: string[] = [];
    for (const [platform, table] of Object.entries(TARGET_CAPABILITIES)) {
      for (const c of BACKEND_CONSTRUCTS) {
        if (!/^(resource|storage|knob):/.test(c)) continue;
        if (table.backend?.[c].verdict !== "supported") continue;
        const realized = REALIZATION_WITNESSES[c]?.[platform];
        const witness = BACKEND_WITNESSES[c];
        if (!realized || !witness) {
          unproven.push(`${platform}|${c}`);
          continue;
        }
        const files = await generateSystemFiles(witness(platform));
        if (!realized([...files.keys()])) unproven.push(`${platform}|${c} (witness not realized)`);
      }
    }
    expect(unproven).toEqual([]);
  });

  for (const cell of cells()) {
    const v = cell.verdict;
    const first = refusedFirst(cell);
    if (v.verdict === "supported" && first) {
      it(`${cell.id}: supported — the ui is refused first, with ${first}`, async () => {
        const codes = (await validateSource(cell.source)).map((d) => d.code);
        expect(codes).toContain(first);
        expect(codes).not.toContain("loom.target-unsupported");
      });
    } else if (v.verdict === "supported") {
      it(`${cell.id}: supported — validates clean and renders with no give-up`, async () => {
        const diags = await validateSource(cell.source);
        expect(diags.filter((d) => d.code === "loom.target-unsupported")).toEqual([]);
        expect(diags.filter((d) => OWNED_CODES().includes(d.code ?? ""))).toEqual([]);
        const files = await generateSystemFiles(cell.source);
        const gaveUp = [...files]
          .filter(([, text]) => text.includes(GIVE_UP_SENTINEL))
          .map(([path]) => path);
        expect(gaveUp, `${cell.id} is marked supported but renders a give-up`).toEqual([]);
      });
    } else if (v.verdict === "refused") {
      it(`${cell.id}: refused — raises loom.target-unsupported#${v.slug}`, async () => {
        const diags = await validateSource(cell.source);
        const hit = diags.find((d) => d.code === "loom.target-unsupported");
        expect(hit, `${cell.id} is marked refused but nothing refuses it`).toBeDefined();
        expect(hit?.severity).toBe("error");
        const want = (DIAGNOSTIC_MESSAGES as Record<string, unknown>)[
          `loom.target-unsupported#${v.slug}`
        ];
        expect(want, `no catalog message for loom.target-unsupported#${v.slug}`).toBeDefined();
      });
    } else {
      it(`${cell.id}: owned — raises ${v.code}`, async () => {
        const diags = await validateSource(cell.source, cell.lenient);
        expect(diags.map((d) => d.code)).toContain(v.code);
      });
    }
  }
});

describe("loom.target-unsupported — the check reads the table, and every detector bites", () => {
  const refuseAll = {
    ui: (): CapabilityVerdict => ({ verdict: "refused", slug: "datagrid" }),
    backend: (): CapabilityVerdict => ({ verdict: "refused", slug: "datagrid" }),
  };

  for (const c of UI_CONSTRUCTS) {
    it(`${c}: refusing it on react makes its witness fire`, async () => {
      const model = enrichLoomModel(lowerModel(await parseValid(UI_WITNESSES[c]("react"))));
      const sys = theSystem(model);
      expect(UI_DETECTORS[c](sys.uis[0]!, sys).length, `${c}'s detector misses its witness`).toBe(
        1,
      );
      const diags: Parameters<typeof validateTargetCapabilities>[1] = [];
      validateTargetCapabilities(sys, diags, {
        ui: (_fw, k) => (k === c ? refuseAll.ui() : { verdict: "supported" }),
        backend: () => undefined,
      });
      expect(diags.map((d) => d.code)).toEqual(["loom.target-unsupported"]);
    });
  }

  for (const c of BACKEND_CONSTRUCTS) {
    it(`${c}: refusing it on node makes its witness fire`, async () => {
      const model = enrichLoomModel(lowerModel(await parseValid(BACKEND_WITNESSES[c]("node"))));
      const sys = theSystem(model);
      const contexts = sys.subdomains.flatMap((sd) => sd.contexts);
      const uses = sys.deployables.flatMap((d) =>
        contexts
          .filter((ctx) => d.contextNames.includes(ctx.name))
          .flatMap((ctx) => BACKEND_DETECTORS[c](ctx, sys, d)),
      );
      // The witness's own use; for a held row, each scaffolded command handler
      // of the aggregate (touch, update, destroy) loads one and changes it
      // under the witness's `deny write`.
      const expected =
        c === "effect:mutate-held-row@command-body"
          ? 3
          : // The scaffolded handler of `Account.withdraw` answers the union too.
            c === "return:expected-failure@entry-point"
            ? 2
            : 1;
      expect(uses.length, `${c}'s detector misses its witness`).toBe(expected);
      const diags: Parameters<typeof validateTargetCapabilities>[1] = [];
      validateTargetCapabilities(sys, diags, {
        ui: () => ({ verdict: "supported" }),
        backend: (_p, k) => (k === c ? refuseAll.backend() : undefined),
      });
      expect(diags.map((d) => d.code)).toEqual(Array(expected).fill("loom.target-unsupported"));
    });
  }

  it("every `loom.target-unsupported#<slug>` message is some row's reason", () => {
    const used = new Set<string>();
    for (const table of Object.values(TARGET_CAPABILITIES)) {
      const verdicts = [
        ...Object.values(table.ui?.constructs ?? {}),
        ...Object.values(table.backend ?? {}),
        ...Object.values(table.compositions ?? {}),
      ];
      for (const v of verdicts) if (v.verdict === "refused") used.add(v.slug);
    }
    // The adapter axis's refusals are rows too.
    for (const r of ADAPTER_REFUSALS) used.add(r.verdict.slug);
    // The fail-closed reasons count: an unknown framework is refused with them.
    for (const slug of Object.values(UI_CONSTRUCT_REFUSAL)) used.add(slug);
    const catalog = Object.keys(DIAGNOSTIC_MESSAGES)
      .filter((k) => k.startsWith("loom.target-unsupported#"))
      .map((k) => k.slice("loom.target-unsupported#".length));
    expect(catalog.sort()).toEqual([...used].sort());
  });
});
