import { fx, type SlotRow } from "./name-slot-census.rows.js";

/** A fixture whose `at` starts at the slot's `name` and runs on for context: the census wants a
 *  locator longer than a bare identifier, and only its start position is compared. */
const slotFx = (source: string, name: string) => {
  const i = source.indexOf(name);
  return fx(source, source.slice(i, i + Math.max(name.length, 12)));
};

/** One stored aggregate on one node deployable, with one clause under test. */
const menuSys = (c: {
  auth?: string;
  kind?: string;
  resource?: string;
  workflow?: string;
  /** The header of a `commandHandler`. */
  handler?: string;
  /** `Thing` as an abstract base with one subtype. */
  base?: boolean;
}): string => `
system S {
  subdomain Sub { context C {
    ${c.base ? "abstract aggregate Thing { name: string }\n    aggregate Sub extends Thing has crud { }" : "aggregate Thing has crud { name: string }"}
    ${c.handler ? `command Go { x: string }\n    commandHandler H(cmd: Go) ${c.handler} { let y = cmd.x }` : ""}
    ${c.workflow ? `workflow W ${c.workflow} { create(x: string) { let y = x } }` : ""}
  } }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg ${c.resource ? `, ${c.resource}` : ""} }
  ${c.kind ? `resource extra { for: C, kind: ${c.kind}, use: pg }` : ""}
  deployable api { platform: node, contexts: [C], dataSources: [st${c.kind ? ", extra" : ""}], port: 3000, serves: none ${c.auth ? `, auth: ${c.auth}` : ""} }
}`;

const agg = (header: string): string =>
  `system S { subdomain D { context C { aggregate Thing ${header} { name: string } } } }`;

const authSys = (clause: string): string => `
system S {
  user { id: string  role: string }
  auth { provider: keycloak  oidc { issuer: "http://kc/realms/x" clientId: "c" } ${clause} }
  subdomain D { context C { aggregate Thing has crud { name: string } } }
}`;

const chanSys = (knobs: string): string => `
system S {
  subdomain D { context C {
    event Placed { at: datetime }
    channel Feed { carries: Placed, ${knobs} }
  } }
}`;

/** A tenant system with one backend deployable whose `tenant:` clause and whose `test e2e` body are the slot under test. */
const tenantSys = (tenant: string, e2e = ""): string => `
system S {
  user { id: string  tenantId: string }
  subdomain D { tenancy using Org context C has handlers {
    aggregate Org has crud { name: string }
    aggregate Note is tenantOwned has crud { text: string }
    seed default raw { Org acme { id: "00000000-0000-4000-8000-0000000000a1", name: "Acme" } }
    policy { write Org requires currentUser.tenantId == "root"  allow on Org when currentUser.tenantId == "root" }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable d { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 auth: required ${tenant || "tenant: user.tenantId"} }
  ${e2e}
}`;

/** One context with one aggregate; the base the migration rows append to. */
const MODEL = `system S { subdomain D { context C { aggregate Thing is optimisticallyConcurrent, has crud { name: string } } } }`;

/** A storage-bearing system; `storage` is the one storage clause under test. */
const storageSys = (clause: string): string => `
system S {
  subdomain Sub { context C {
    aggregate Thing has crud { name: string }
  } }
  storage pg { ${clause} }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node, contexts: [C], dataSources: [st], port: 3000, serves: none }
}`;

/** An api whose one route line is the defect. */
const routeSys = (route: string, command = "command Rename { id: P id  name: string }"): string => `
system S {
  subdomain M { context C has handlers {
    aggregate P has crud { name: string }
    ${command}
    commandHandler RenameHandler(cmd: Rename) { let p = P.get(cmd.id) }
  } }
  api A has routes(of: M) {
    ${route}
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`;

/** A ui whose members are the defect, hosted on a web deployable. */
const uiSys = (member: string, binding = "Sales: api"): string => `
system S {
  subdomain M { context Sales has handlers { aggregate Order has crud { customerId: string } } }
  api SalesApi has routes(of: M)
  ui WebApp {
    api Sales: SalesApi
    ${member}
    page Home { route: "/" body: Heading { "hi" } }
  }
  storage loomDb { type: postgres }
  resource salesState { for: Sales, kind: state, use: loomDb }
  deployable api { platform: node, contexts: [Sales], dataSources: [salesState], serves: SalesApi, port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, ui: WebApp { ${binding} }, port: 3001 }
}`;

/** A system whose only workflow sends `body` from its create. */
const sendSys = (body: string): string => `
system S {
  subdomain M { context Ordering has handlers {
    command Reserve { qty: int }
    commandHandler ReserveHandler(cmd: Reserve) { }
    workflow Place { n: int create(qty: int) { ${body} } }
  } }
  storage pg { type: postgres }
  resource os { for: Ordering, kind: state, use: pg }
  deployable api { platform: node, contexts: [Ordering], dataSources: [os], port: 3000, serves: none
  serves: none
}
}`;

/** A timerSource whose cadence clause is the defect. */
const timerSys = (clause: string): string => `
system S {
  subdomain M { context C has handlers {
    aggregate A { n: string }
    event Tick { at: datetime }
  }}
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  api Api has routes(of: M)
  deployable d { platform: node, contexts: [C], dataSources: [st], serves: Api, port: 4000 }
  timerSource t { for: Tick, ${clause} }
}`;

export const ROWS_C: Record<string, SlotRow> = {
  "Route.path": {
    free: "URL path template string; placeholders are checked only against a send record's fields, the string itself names nothing declared",
  },
  "ReplyBind.field": {
    resolves: "loom.route-reply",
    fixture: slotFx(
      `
system S {
  subdomain M { context C {
    aggregate P is optimisticallyConcurrent { name: string }
    response Out { a: string }
    query Q { a: string }
    queryHandler OnQ(q: Q): Out { return Out { a: q.a } }
  } }
  api A {
    route GET "/q" send C.Q reply { nope: header "X-Nope" }
  }
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 8080 }
}`,
      "nope: header",
    ),
  },
  "ReplyBind.header": {
    free: "HTTP response header name the route writes; an opaque wire string, nothing declared",
  },
  "ReplyBind.mediaType": {
    free: "media type of the raw response body; an opaque wire string, checked for `type/subtype` syntax",
  },
  "RouteBind.field": {
    resolves: "loom.route-send-binding",
    fixture: slotFx(
      routeSys(
        `route POST "/ps/{id}/rename" send C.Rename { nope: header "X-Nope" }`,
        "command Rename { id: P id  payload: string }",
      ),
      "nope: header",
    ),
  },
  "PrimitiveType.argName": {
    resolves: "loom.bytes-max",
    fixture: slotFx(
      routeSys(
        `route POST "/ps/{id}/rename" send C.Rename`,
        "command Rename { id: P id  blob: bytes(size: 8) }",
      ),
      "size: 8)",
    ),
  },
  "RouteBind.wire": {
    free: "wire name of a header, query parameter, path placeholder, form field or part; an opaque wire string, nothing declared (a `path` name is checked against the route's placeholders by loom.route-send-binding)",
  },
  "RouteProp.value": {
    free: "page route path literal, matched by the router at runtime and not a reference to a declaration",
  },
  "SavePrecondition.error": {
    resolves: "loom.save-precondition-unknown-error",
    fixture: slotFx(
      `
system S { subdomain D { context C {
  aggregate Order is optimisticallyConcurrent, has crud { n: int  precondition onDelete persisted.n == n else Nope }
} } }`,
      "Nope",
    ),
  },
  "SecretConnectionSource.secret": {
    resolves: "loom.reserved-not-emitted",
    fixture: slotFx(storageSys("type: postgres, connection: secret(nothing)"), "nothing"),
  },
  "Seed.dataset": {
    declares:
      "the dataset name of a `seed <name> { … }` block; duplicates collide on loom.seed-dataset-name-collision",
  },
  "SendTarget.record": {
    resolves: "loom.workflow-send-record",
    fixture: slotFx(sendSys(`send Nope { }`), "Nope"),
  },
  "ShapeEntry.aggregate": {
    resolves: "loom.resource-layout-unknown-aggregate",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent { name: string } } }  storage pg { type: postgres }  resource cs { for: C, kind: state, use: pg, shape: { ZzzNoSuch: document } } }`,
      "ZzzNoSuch",
    ),
  },
  "SensitivityCatalogue.tags": {
    declares:
      "the sensitivity categories a subdomain declares; `sensitive(<tag>)` is checked against them",
  },
  "ObserveDecl.tags": {
    resolves: "loom.sensitive-tag-unknown",
    fixture: slotFx(
      `
system S {
  subdomain M {
    sensitivity { phi }
    context C has handlers {
      event Seen { what: string }
      aggregate Person is optimisticallyConcurrent, has crud {
        name: string
        observe onDisclose(pii) { emit Seen { what: served.shape } }
      }
    }
  }
}`,
      "pii",
    ),
  },
  "SensitivityClause.subject": {
    resolves: "loom.disclosure-subject-field",
    fixture: slotFx(
      `
system S {
  subdomain M {
    sensitivity { phi }
    context C has handlers { aggregate Person is optimisticallyConcurrent, has crud { ssn: string sensitive(phi) of nobody internal } }
  }
}`,
      "nobody",
    ),
  },
  "SensitivityClause.tags": {
    resolves: "loom.sensitive-tag-unknown",
    fixture: slotFx(
      `
system S {
  subdomain M {
    sensitivity { phi }
    context C has handlers { aggregate Person is optimisticallyConcurrent, has crud { ssn: string sensitive(pii) of this internal } }
  }
}`,
      "pii",
    ),
  },
  "ProjectionFill.emptyWord": {
    resolves: "loom.projection-fill-invalid",
    fixture: slotFx(`${MODEL}\nmigration "m" { Thing later }`, "later"),
  },
  "ProjectionFill.projection": {
    resolves: "loom.projection-fill-invalid",
    fixture: slotFx(`${MODEL}\nmigration "m" { Missing empty }`, "Missing"),
  },
  "ProjectionFill.sourceAlias": {
    binds: "the alias the fill's where and select read the source row through",
  },
  "ServiceConnectionSource.service": {
    resolves: "loom.reserved-not-emitted",
    fixture: slotFx(storageSys("type: postgres, connection: service(nothing)"), "nothing"),
  },
  "Solution.title": {
    free: "human-readable title of a traceability solution; display text only",
  },
  "SqlStep.placement": {
    resolves: "loom.migration-sql-placement",
    fixture: slotFx(`${MODEL}\nmigration "m" { sql after "UPDATE x SET a = 1" }`, "after"),
  },
  "SqlStep.sql": {
    free: "raw SQL text handed to the database verbatim; opaque to the compiler by design",
  },
  "Storage.instance": {
    resolves: "loom.reserved-not-emitted",
    fixture: slotFx(storageSys("type: postgres, instance: whateverNothing"), "whateverNothing"),
  },
  "Storage.type": {
    resolves: "loom.storage-type-unknown",
    fixture: slotFx(storageSys("type: postgress"), "postgress"),
  },
  "Store.lifetime": {
    resolves: "loom.store-lifetime-invalid",
    fixture: slotFx(uiSys(`store S persist: bogus { state { q: string = "" } }`), "bogus"),
  },
  "StringConfigValue.value": {
    free: "vendor parameter value passed through as an opaque string; only the key is checked against the sourceType schema",
  },
  "StringLit.value": {
    free: "string literal expression value; the literal is the data, not a name",
  },
  "TableRename.fromContext": {
    free: "the OLD context qualifier of a table rename; names a context the current model may no longer declare, so no declaration can resolve it",
  },
  "TableRename.fromTable": {
    free: "the OLD table name of a rename; the model no longer declares it (that is the point of the step), so there is nothing to resolve it against",
  },
  "TableRename.to": {
    resolves: "loom.migration-step-target-missing",
    fixture: slotFx(`${MODEL}\nmigration "m" { Gone -> Missing }`, "Missing"),
  },
  "TableRename.toContext": {
    resolves: "loom.migration-step-unknown-context",
    fixture: slotFx(`${MODEL}\nmigration "m" { C.Thing -> Nowhere.Thing }`, "Nowhere"),
  },
  "TemplateHole.format": {
    resolves: "loom.interp-format-unknown",
    fixture: slotFx(
      uiSys('page P { route: "/p" body: Heading { `x {1, spellout}` } }'),
      "spellout",
    ),
  },
  "TemplateStr.strings": {
    free: "literal text segments of a template string; text, not a name",
  },
  "TenancyEntry.kind": {
    resolves: "loom.tenancy-entry-kind",
    fixture: fx(
      `system S { user { id: string  tenantId: string } subdomain D { tenancy using Org { friendship using T() } context C { aggregate Org is optimisticallyConcurrent { name: string } aggregate T is tenantOwned, optimisticallyConcurrent { name: string } } } }`,
      "friendship",
    ),
  },
  "TestCase.title": {
    free: "human-readable title of a traceability test case; display text only",
  },
  "SeedRow.label": {
    declares: "the label a `test e2e` names a seeded row by (`in { tenant: acme }`)",
  },
  "TenantSource.name": {
    free: "the header name or path parameter a `tenant:` source reads; an opaque request-side name, not a reference",
  },
  "TenantSource.via": {
    resolves: "loom.tenancy-source-unknown",
    fixture: slotFx(tenantSys('tenant: foo "x"'), "foo"),
  },
  "TestInEntry.key": {
    resolves: "loom.tenancy-test-tenant-key-unknown",
    fixture: slotFx(
      tenantSys("", 'test e2e "t" against d { in { tenant: acme, orgs: acme } }'),
      "orgs",
    ),
  },
  "TestInEntry.orgName": {
    resolves: "loom.tenancy-test-tenant-unknown",
    fixture: slotFx(tenantSys("", 'test e2e "t" against d { in { tenant: nope } }'), "nope"),
  },
  "TestInEntry.text": {
    free: 'the access reason an `in { reason: "…" }` line sends; free text',
  },
  "TestPrincipalClaim.name": {
    resolves: "loom.test-principal-unknown-claim",
    fixture: slotFx(
      `
system S {
  user { id: string role: string }
  subdomain D { context C {
    aggregate Note is optimisticallyConcurrent, has crud { text: string }
    test "t" as { nope: "a" } { let n = Note.create(text: "a") }
  } }
}`,
      "nope",
    ),
  },
  "ThemeProp.name": {
    resolves: "loom.theme-property-unknown",
    fixture: slotFx(
      `system S { theme { bogus: "#fff" } subdomain D { context C { aggregate Thing is optimisticallyConcurrent, has crud { name: string } } } }`,
      "bogus",
    ),
  },
  "ThemeProp.value": {
    resolves: "loom.theme-color-invalid",
    fixture: slotFx(
      `system S { theme { primary: "notacolor" } subdomain D { context C { aggregate Thing is optimisticallyConcurrent, has crud { name: string } } } }`,
      "notacolor",
    ),
  },
  "TimerSource.cron": {
    resolves: "loom.timer-cadence",
    fixture: slotFx(timerSys(`cron: "bogus"`), "bogus"),
  },
  "TimerSource.timezone": {
    resolves: "loom.reserved-not-emitted",
    fixture: slotFx(timerSys(`cron: "*/5 * * * *", in: "Mars/Olympus"`), "Mars/Olympus"),
  },
  "UiFunction.externPath": {
    free: "module path of the author's implementation file; a missing file is refused at generate time, the string names no declaration",
  },
  "UiParamBinding.name": {
    resolves: "loom.ui-binding-unknown-param",
    fixture: slotFx(
      `
system S {
  subdomain M { context Sales has handlers { aggregate Order is optimisticallyConcurrent, has crud { customerId: string } } }
  api SalesApi has routes(of: M)
  ui WebApp { page Home { route: "/" body: Heading { "hi" } } }
  storage loomDb { type: postgres }
  resource salesState { for: Sales, kind: state, use: loomDb }
  deployable api { platform: node, contexts: [Sales], dataSources: [salesState], serves: SalesApi, port: 3000 }
  deployable web { platform: web design: shadcn, targets: api, ui: WebApp { Nope: api }, port: 3001 }
}`,
      "Nope",
    ),
  },
  "Unique.columns": {
    resolves: "loom.unique-unknown-field",
    fixture: slotFx(
      `system S { subdomain D { context C { aggregate Customer is optimisticallyConcurrent { email: string  unique (emial) } } } }`,
      "emial",
    ),
  },
  "Unique.ignoring": {
    resolves: "loom.unique-ignoring-invalid",
    fixture: slotFx(
      `system S { subdomain D { context C { aggregate Customer is optimisticallyConcurrent { email: string  unique (email) ignoring tenantOwnd } } } }`,
      "tenantOwnd",
    ),
  },
  "Aggregate.legacyInheritanceUsing": {
    resolves: "loom.removed-aggregate-layout-header",
    fixture: slotFx(agg("inheritanceUsing: notALayout"), "notALayout"),
  },
  "Aggregate.legacyShape": {
    resolves: "loom.removed-aggregate-layout-header",
    fixture: slotFx(agg("shape: notAShape"), "notAShape"),
  },
  "Aggregate.persistedAs": {
    resolves: "loom.value-unknown",
    fixture: slotFx(agg("persistedAs: eventLgo"), "eventLgo"),
  },
  "AuthBlock.enforcement": {
    resolves: "loom.value-unknown",
    fixture: slotFx(authSys("enforcement: opit"), "opit"),
  },
  "AuthBlock.sessions": {
    resolves: "loom.value-unknown",
    fixture: slotFx(authSys("sessions: cookei"), "cookei"),
  },
  "CommandHandler.isolation": {
    resolves: "loom.value-unknown",
    fixture: slotFx(menuSys({ handler: "isolation(serialisable)" }), "serialisable"),
  },
  "Channel.delivery": {
    resolves: "loom.value-unknown",
    fixture: slotFx(chanSys("delivery: broadcats, retention: ephemeral"), "broadcats"),
  },
  "Channel.retention": {
    resolves: "loom.value-unknown",
    fixture: slotFx(chanSys("delivery: queue, retention: wrok"), "wrok"),
  },
  "Deployable.auth": {
    resolves: "loom.value-unknown",
    fixture: slotFx(menuSys({ auth: "requird" }), "requird"),
  },
  "LayoutEntry.layout": {
    resolves: "loom.value-unknown",
    fixture: slotFx(
      menuSys({ resource: "inheritanceUsing: { Thing: ownTabel }", base: true }),
      "ownTabel",
    ),
  },
  "LayoutNamedSlot.name": {
    free: "the slot name of the removed `layout` declaration, which is refused whole (loom.removed-layout); nothing reads it",
  },
  "Resource.isolationLevel": {
    resolves: "loom.value-unknown",
    fixture: slotFx(menuSys({ resource: "isolationLevel: serialisable" }), "serialisable"),
  },
  "Resource.kind": {
    resolves: "loom.value-unknown",
    fixture: slotFx(menuSys({ kind: "stat" }), "stat,"),
  },
  "Resource.legacyShape": {
    resolves: "loom.removed-binding-shape-scalar",
    fixture: slotFx(menuSys({ resource: "shape: notAShape" }), "notAShape"),
  },
  "ShapeEntry.shape": {
    resolves: "loom.value-unknown",
    fixture: slotFx(menuSys({ resource: "shape: { Thing: documnet }" }), "documnet"),
  },
  "Ui.framework": {
    resolves: "loom.value-unknown",
    fixture: slotFx(
      uiSys("", "Sales: api").replace("ui WebApp {", "ui WebApp {\n    framework: raect"),
      "raect",
    ),
  },
  "Workflow.isolation": {
    resolves: "loom.value-unknown",
    fixture: slotFx(menuSys({ workflow: "transactional(serialisable)" }), "serialisable"),
  },
};
