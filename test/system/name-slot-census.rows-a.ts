import { fx, type SlotRow } from "./name-slot-census.rows.js";

/** A system whose one context carries `ctx` beside a crudish `Thing`; `members` sit at system scope. */
const sys = (members: string, ctx = ""): string => `
system S {
  subdomain D { context C {
    aggregate Thing with crudish { name: string }
    repository Things for Thing
${ctx}
  } }
${members}
}`;

/** `sys` plus a storage, a state resource and a node deployable, for the checks that read the deployment side. */
const deployed = (members = "", ctx = "", deployableClauses = ""): string =>
  sys(
    `  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] port: 3000 ${deployableClauses} }
${members}`,
    ctx,
  );

const authWith = (clauses: string, provider = "google"): string =>
  sys(`  user { id: string }
  auth { provider: ${provider}, oidc { issuer: env("I") clientId: env("C") } ${clauses} }`);

/** A ui whose members are the defect. */
const uiWith = (members: string): string => `
system S {
  subdomain Sub { context C {
    aggregate Thing with crudish { name: string }
    repository Things for Thing
  } }
  api SubApi from Sub
  ui WebApp {
    framework: react
    ${members}
  }
}`;

/** An aggregate whose operation bodies are the defect. */
const ops = (body: string): string =>
  sys(
    "",
    `    valueobject Tag { label: string }
    event Bumped { by: int  note: string }
    aggregate Order with crudish {
      total: int
      tag: Tag?
      function f(a: int): int = a
      ${body}
    }
    repository Orders for Order`,
  );

const softDeletableSource = (proj: string, tail = ""): string => `
system S {
  capability softDeletable { isDeleted: bool  filter this.isDeleted == false }
  subdomain D { context C {
    aggregate Order with softDeletable { status: string }
    repository Orders for Order { }
    ${proj}
  }}
${tail}
}`;

export const ROWS_A: Record<string, SlotRow> = {
  "ApiStatus.error": {
    resolves: "loom.api-status-unknown",
    fixture: fx(
      deployed(`  api A from D { httpStatus Nothing -> 418 }`).replace(
        "port: 3000",
        "serves: A port: 3000",
      ),
      "Nothing",
    ),
  },
  "Apply.param": { binds: "the event binder of an `apply(e: Event)` handler, scoped to its body" },
  "AuthBlock.provider": {
    resolves: "loom.auth-unknown-provider",
    fixture: fx(authWith("", "ghost"), "ghost"),
  },
  "BuilderCall.type": {
    resolves: "loom.unknown-builder-type",
    fixture: fx(ops(`operation o() { tag := Ghost { label: "x" } }`), "Ghost"),
  },
  "BuilderEntry.name": {
    gap: "#7158",
    fixture: fx(
      uiWith(`component Foo(a: string) { body: Text { a } }
    page P { route: "/a" body: Foo { ghost: "x" } }`),
      "ghost",
    ),
    deferred:
      'an unknown named entry in a user-component call `Foo { ghost: "x" }` is accepted with no error; the same slot on a value object (loom.unknown-construction-field), an event (loom.emit-unknown-field) and a walker primitive (loom.page-primitive-unknown-arg) is refused',
    reviewUntil: "2027-03-31",
  },
  "CallArg.name": {
    gap: "#7151",
    fixture: fx(ops(`operation o() { let x = f(ghost: 1) }`), "ghost"),
    deferred:
      "a named call argument that matches no parameter (`f(ghost: 1)`) is bound by position, no error",
    reviewUntil: "2027-03-31",
  },
  "CanExpr.op": {
    resolves: "loom.can-operation",
    fixture: fx(
      sys(
        "",
        `    aggregate Order with crudish { total: int  operation close(n: int) { total := n } }
    repository Orders for Order
    domainService S { operation f(o: Order): bool { return can o.open(1) } }`,
      ),
      "open",
    ),
  },
  "CanonicalProp.value": {
    free: "the canonical URL of a page, emitted verbatim into a <link rel=canonical> tag",
  },
  "Channel.key": {
    resolves: "loom.channel-key-missing-field",
    fixture: fx(
      sys(
        "",
        `    event E { thing: Thing id }
    channel Ch { carries: E  delivery: queue  retention: work  key: ghost }`,
      ),
      "ghost",
    ),
  },
  "ChannelSource.channel": {
    gap: "#7152",
    fixture: fx(
      sys(
        `  storage pg { type: postgres }
  channelSource cs { for: Ghost, use: pg }`,
        `    event E { thing: Thing id }
    channel Ch { carries: E  delivery: queue  retention: work }`,
      ),
      "Ghost",
    ),
    deferred: "`for: Ghost` names no channel and is accepted with no error",
    reviewUntil: "2027-03-31",
  },
  "ClaimEntry.field": {
    resolves: "loom.auth-unknown-claim-field",
    fixture: fx(authWith(`claims: { ghost: "sub" }`), "ghost"),
  },
  "ClaimEntry.path": {
    free: "an IdP claim path such as realm_access.roles, read from a token at runtime",
  },
  "ColumnStep.field": {
    free: "the OLD column of a rename step is absent from the model by design (the backfill form `Thing.x = expr` is checked by loom.backfill-unknown-field)",
  },
  "ColumnStep.renamedTo": {
    gap: "#7154",
    fixture: fx(`${sys("")}\nmigration "m" { Thing.old -> ghost }`, "ghost"),
    deferred: "`Thing.old -> ghost` renames onto a field the aggregate does not declare, no error",
    reviewUntil: "2027-03-31",
  },
  "Component.externPath": {
    free: "the path of a hand-written module the user owns; a missing file fails the generated project's compile, not a name check",
  },
  "FrameClause.externPath": {
    free: "the path of a hand-written layout module the user owns; a missing file fails the generated project's compile, not a name check",
  },
  "ConfigEntry.key": {
    gap: "#7159",
    fixture: fx(deployed().replace("use: pg", `use: pg config: { ghost: "x" }`), "ghost"),
    deferred:
      "an unrecognised vendor config key is only a warning (loom.config-key-unknown, 'will be ignored'), never an error",
    reviewUntil: "2027-03-31",
  },
  "Deployable.design": {
    gap: "#7160",
    fixture: fx(deployed().replace("platform: node", "platform: node design: ghost"), "ghost"),
    deferred:
      "`design: ghost` on a backend deployable is accepted with no error; on a frontend deployable it raises loom.design-pack-unknown",
    reviewUntil: "2027-03-31",
  },
  "Deployable.favicon": {
    free: "a path to an image beside the .ddd, copied at generate time; a path is not a declared name",
  },
  "Deployable.persistence": {
    resolves: "loom.platform-knob-out-of-menu",
    fixture: fx(
      deployed().replace("platform: node", "platform: node { persistence: ghost }"),
      "ghost",
    ),
  },
  "Deployable.platform": {
    resolves: "loom.platform-version-unknown",
    fixture: fx(deployed().replace("platform: node", 'platform: "node@99"'), "node@99"),
  },
  "DescriptionProp.value": {
    free: "page meta description, emitted verbatim into the index.html shell",
  },
  "EmitField.name": {
    resolves: "loom.emit-unknown-field",
    fixture: fx(ops(`operation o() { emit Bumped { by: 1, note: "x", ghost: 2 } }`), "ghost"),
  },
  "EnvAuthValue.env": {
    free: "the name of an environment variable read at runtime; its presence is a deployment fact",
  },
  "EnvConnectionSource.env": {
    free: "the name of an environment variable read at runtime; its presence is a deployment fact",
  },
  "GatewayApp.label": {
    free: "the display label of a gathered app in the gateway's launcher page",
  },
  "GatheredPart.path": { free: "the URL mount path a gateway serves a web deployable under" },
  "HandlerRef.handler": {
    resolves: "loom.route-handler-unresolved",
    fixture: fx(deployed(`  api A from D { route POST "/x" -> C.Ghost }`), "Ghost"),
  },
  "I18nBlock.source": {
    resolves: "loom.i18n-source-invalid",
    fixture: fx(sys(`  i18n { source: "not a tag!" }`), "not a tag!"),
  },
  "IgnoringClause.bypass": {
    gap: "#7136",
    fixture: fx(
      softDeletableSource(
        `projection P { status: string  from Order as o ignoring ghost select status = o.status }`,
      ),
      "ghost",
    ),
    deferred:
      "`ignoring ghost` on a query-time projection of a system with no deployable is accepted with no error; the same clause on a workflow read raises loom.filter-bypass-unknown-capability",
    reviewUntil: "2027-03-31",
  },
  "ImplementsDecl.cap": {
    resolves: "loom.unknown-capability",
    fixture: fx(
      `system S { subdomain D { context C { aggregate Thing with crudish { name: string  implements Ghost }  repository Things for Thing } } }`,
      "Ghost",
    ),
  },
  "ImportStmt.path": {
    gap: "#7155",
    fixture: fx(`import "./nope.ddd"\n${sys("")}`, "./nope.ddd"),
    deferred:
      "an import of a file that does not exist is accepted by `validate`; `ddd parse` crashes with a raw stack trace",
    reviewUntil: "2027-03-31",
  },
  "IndexSpec.columns": {
    resolves: "loom.resource-index-unknown-column",
    fixture: fx(deployed().replace("use: pg", "use: pg index: [Thing.ghost]"), "ghost"),
  },
  "IndexSpec.entity": {
    resolves: "loom.resource-index-unknown-entity",
    fixture: fx(deployed().replace("use: pg", "use: pg index: [Ghost.name]"), "Ghost"),
  },
  "LayoutProp.value": {
    resolves: "loom.page-layout-unknown",
    fixture: fx(
      uiWith(`page P { route: "/a" layout: ghost body: Stack { Text { "x" } } }`),
      "ghost",
    ),
  },
  "LiteralAuthValue.value": {
    free: "a literal issuer URL or client id; compared with the IdP at runtime, not a declared name",
  },
};
