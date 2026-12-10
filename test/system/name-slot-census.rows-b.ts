import { fx, type SlotRow } from "./name-slot-census.rows.js";

/** One aggregate in a context — the smallest model the fixtures below hang a defect on. */
const thing = (agg = "aggregate Thing with crudish { name: string }", extra = ""): string => `
system S {
  subdomain D { context C {
    ${agg}
    repository Things for Thing
${extra}
  } }
}`;

/** A web ui over one api, so a page body and a menu can be authored. */
const ui = (body: string): string => `
system S {
  subdomain D { context C {
    aggregate Thing with crudish { name: string }
    repository Things for Thing
  } }
  api A from D
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  ui W {
    api D: A
${body}
  }
  deployable web { platform: web design: shadcn targets: api ui: W { D: api } port: 3001 }
}`;

const page = (props: string, body = 'Stack { Text { "hi" } }'): string =>
  `    page Home { route: "/" ${props} body: ${body} }`;

/** The share-aggregate row-rule skeleton the `allow <verb> on …` fixture rides. */
const rowRule = (rule: string): string => `
system S {
  user { id: string  tenantId: string  role: string }
  tenancy by user.tenantId of Org
  subdomain Core {
    context Catalog {
      aggregate Org with crudish { name: string }
      aggregate Category with tenantOwned, crudish { name: string }
      aggregate CategoryShare with tenantOwned, crudish { category: Category id  grantee: string }
      policy GranteeIsMe(s: CategoryShare): bool = s.grantee == currentUser.tenantId
      policy {
        ${rule}
        allow on Category as c where exists CategoryShare as s where s.category == c.id && s.tenantId == c.tenantId && s.grantee == currentUser.tenantId
      }
      policy { write Org requires currentUser.role == "manager" }
    }
  }
}`;

export const ROWS_B: Record<string, SlotRow> = {
  "LiteralConnectionSource.literal": {
    free: "a literal connection string for a storage, an opaque value handed to the driver",
  },
  "MenuLink.externalLabel": { free: "the visible text of an external sidebar link" },
  "MenuLink.externalUrl": { free: "the href of an external sidebar link, an opaque URL" },
  "MenuSection.label": { free: "the visible heading of a sidebar section" },
  "NotFoundStmt.detail": { free: "the human-readable detail text of the 404 a handler answers" },
  "OgImageProp.value": { free: "the og:image URL a page publishes in its meta tags" },
  "OidcConfig.scopes": {
    free: "OAuth scope strings the identity provider defines, opaque to the model",
  },
  "Resource.keyPrefix": {
    free: "a key prefix string a cache or objectStore resource prepends to its keys",
  },
  "Resource.schema": {
    free: "the database schema name a resource lives in, a literal for the driver",
  },
  "Resource.tablePrefix": { free: "a table-name prefix string a resource prepends to its tables" },

  "OnDecl.param": { binds: "the reactor's event parameter, a local name for the body" },
  "ProjectionOn.param": { binds: "the fold's event parameter, a local name for the body" },
  "PropertyTail.checkName": {
    declares: "the field check's rule name; a repeat is refused by loom.rule-name-duplicate",
  },

  "MacroCall.name": {
    resolves: "loom.unknown-macro",
    fixture: fx(thing("aggregate Thing with nopeMacro { name: string }"), "nopeMacro"),
  },
  "MacroArg.name": {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(thing("aggregate Thing with crudish(nope: 1) { name: string }"), "nope"),
  },
  "MacroArgRef.ref": {
    resolves: "loom.macro-arg-unresolved-ref",
    fixture: fx(thing("aggregate Thing with crudish(requires: Nope) { name: string }"), "Nope"),
  },
  "MacroArgRefList.refs": {
    resolves: "loom.macro-arg-unresolved-ref",
    fixture: fx(
      `${thing()}
`.replace(/\}\s*$/, "  ui W with scaffold(aggregates: [Nope]) { }\n}"),
      "Nope",
    ),
  },
  "MacroArgString.string": {
    resolves: "loom.macro-threw",
    fixture: fx(
      `
system Shop {
  subdomain Sales {
    context Sales with scaffoldGet(of: Item, key: "nope") {
      aggregate Item { sku: string  unique (sku) }
      repository Items for Item { }
    }
  }
}`,
      "scaffoldGet",
    ),
  },

  "MenuMetaEntry.name": {
    resolves: "loom.page-menu-key-unknown",
    fixture: fx(ui(page("menu { bogus: 1 }")), "bogus"),
  },
  "MenuLinkProp.name": {
    resolves: "loom.menu-link-property-unknown",
    fixture: fx(ui(`${page("")}\n    menu { section "S" { link Home { bogus: 1 } } }`), "bogus"),
  },
  "RequirementProp.name": {
    resolves: "loom.requirement-property-unknown",
    fixture: fx(
      `requirement R1 { type: UserStory title: "x" bogus: "y" }
${thing()}`,
      "bogus",
    ),
  },
  "ModelText.path": {
    resolves: "loom.model-text-unresolved",
    fixture: fx(ui(page("", "Stack { Text { label(Nope) } }")), "Nope"),
  },
  "RecordRef.record": {
    resolves: "loom.route-send-record",
    fixture: fx(
      `
system S {
  subdomain D { context C {
    aggregate Thing with crudish { name: string }
    repository Things for Thing
  } }
  api A from D { route GET "/x" send C.Nope }
}`,
      "Nope",
    ),
  },

  "PermissionDecl.implies": {
    resolves: "loom.permission-implies-unknown",
    fixture: fx(
      `
system S {
  subdomain D {
    permissions { edit implies nope }
    context C {
      aggregate Thing with crudish { name: string }
      repository Things for Thing
    }
  }
}`,
      "nope",
    ),
  },
  "PolicyReadRule.effect": {
    resolves: "loom.policy-unknown-rule",
    fixture: fx(
      `
system S {
  user { id: guid  role: string }
  subdomain D { context Vault {
    aggregate Secret { body: string }
    repository Secrets for Secret
    policy { view Secret requires true }
  } }
}`,
      "view",
    ),
  },
  "PolicyReadRule.verb": {
    resolves: "loom.policy-unknown-rule",
    fixture: fx(rowRule("allow bogus on CategoryShare as s where GranteeIsMe(s)"), "bogus"),
  },
  "PolicyReadRule.target": {
    resolves: "loom.policy-unknown-aggregate",
    fixture: fx(thing(undefined, "    policy { read Nope requires true }"), "Nope"),
  },

  "Projection.key": {
    resolves: "loom.projection-key-unknown",
    fixture: fx(thing(undefined, "    projection P keyed by nope { label: string? }"), "nope"),
  },

  "NameRef.name": {
    resolves: "loom.unknown-name",
    fixture: fx(
      thing("aggregate Thing with crudish { name: string  operation go() { name := nope } }"),
      "nope",
    ),
  },
  "MemberSuffix.member": {
    resolves: "loom.unknown-primitive-member",
    fixture: fx(
      thing("aggregate Thing with crudish { name: string  operation go() { name := name.nope } }"),
      "nope",
    ),
  },
  "LValue.head": {
    resolves: "loom.unresolved-lvalue-head",
    fixture: fx(
      thing('aggregate Thing with crudish { name: string  operation go() { nope := "x" } }'),
      "nope",
    ),
  },
  "LValue.tail": {
    resolves: "loom.unresolved-member",
    fixture: fx(
      thing('aggregate Thing with crudish { name: string  operation go() { name.nope := "x" } }'),
      "nope",
    ),
  },

  "LoadSegment.name": {
    gap: "#7161",
    fixture: fx(
      thing(
        "aggregate Thing with crudish { name: string  contains lines: Line[]  entity Line { qty: int } }",
        "    retrieval R of Thing { where: true sort: [lines.nope asc] }",
      ),
      "lines.nope",
    ),
    deferred:
      "a retrieval `sort:` path is checked only at its first segment (`sort: [nope]` raises loom.retrieval-sort-unknown-field); a later segment (`lines.nope`) is accepted with 0 errors, expected an unknown-field error",
    reviewUntil: "2027-03-31",
  },
  "ProjectionSelect.field": {
    gap: "#7153",
    fixture: fx(
      thing(
        undefined,
        "    projection P(code: string) { label: string  from Thing as t  select nope = t.name }",
      ),
      "nope",
    ),
    deferred:
      "a query-time projection `select nope = t.name` whose target is not a declared row field is accepted with 0 errors; expected an unknown-field error",
    reviewUntil: "2027-03-31",
  },
  "ObjectFieldInit.name": {
    gap: "#7162",
    fixture: fx(thing(undefined, '    seed { Thing { nope: "a" } }'), "nope"),
    deferred:
      'a `seed { Thing { nope: "a" } }` row naming a field the aggregate does not declare is accepted with 0 errors; the e2e body and `let` object-literal sites do raise (loom.e2e-unknown-body-key, loom.unresolved-type)',
    reviewUntil: "2027-03-31",
  },
};
