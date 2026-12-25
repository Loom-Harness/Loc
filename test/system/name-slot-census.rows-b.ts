import { bindUiApis } from "../_helpers/bind-ui-apis.js";
import { fx, type SlotRow } from "./name-slot-census.rows.js";

/** One aggregate in a context — the smallest model the fixtures below hang a defect on. */
const thing = (agg = "aggregate Thing has crud { name: string }", extra = ""): string =>
  bindUiApis(`
system S {
  subdomain D { context C has handlers {
    ${agg}
${extra}
  } }
}`);

/** A web ui over one api, so a page body and a menu can be authored. */
const ui = (body: string): string =>
  bindUiApis(`
system S {
  subdomain D { context C has handlers {
    aggregate Thing has crud { name: string }
  } }
  api A has routes(of: D)
  storage pg { type: postgres }
  resource st { for: C, kind: state, use: pg }
  deployable api { platform: node contexts: [C] dataSources: [st] serves: A port: 3000 }
  ui W {
${body}
  }
  deployable web { platform: web design: shadcn targets: api ui: W port: 3001 }
}`);

const page = (props: string, body = 'Stack { Text { "hi" } }'): string =>
  `    page Home { route: "/" ${props} body: ${body} }`;

/** The share-aggregate row-rule skeleton the `allow <verb> on …` fixture rides. */
const rowRule = (rule: string): string =>
  bindUiApis(`
system S {
  roles { manager }
  user { id: string  tenantId: string  role: string }
  subdomain Core {
    tenancy using Org
    context Catalog {
      aggregate Org has crud { name: string }
      aggregate Category is tenantOwned has crud { name: string }
      aggregate CategoryShare is tenantOwned has crud { category: Category id  grantee: string }
      policy GranteeIsMe(s: CategoryShare): bool = s.grantee == currentUser.tenantId
      policy {
        ${rule}
        allow on Category as c where exists CategoryShare as s where s.category == c.id && s.tenantId == c.tenantId && s.grantee == currentUser.tenantId
      }
      policy { write Org requires currentUser.role == manager }
    }
  }
}`);

export const ROWS_B: Record<string, SlotRow> = {
  "LiteralConnectionSource.literal": {
    free: "a literal connection string for a storage, an opaque value handed to the driver",
  },
  "MenuLink.externalLabel": { free: "the visible text of an external sidebar link" },
  "MenuLink.externalUrl": { free: "the href of an external sidebar link, an opaque URL" },
  "MenuSection.label": { free: "the visible heading of a sidebar section" },
  "NotFoundStmt.detail": { free: "the human-readable detail text of the 404 a handler answers" },
  "LayoutEntry.aggregate": {
    resolves: "loom.resource-layout-unknown-aggregate",
    fixture: fx(
      `system S { subdomain D { context C has handlers { aggregate T is optimisticallyConcurrent { name: string } } }  storage pg { type: postgres }  resource cs { for: C, kind: state, use: pg, inheritanceUsing: { ZzzNoSuch: ownTable } } }`,
      "ZzzNoSuch",
    ),
  },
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
    fixture: fx(thing("aggregate Thing has nopeMacro { name: string }"), "nopeMacro"),
  },
  "MacroCall.registry": {
    resolves: "loom.tenancy-join-unknown",
    fixture: fx(
      `system S { user { id: string  tenantId: string } subdomain D { tenancy using Org context R { aggregate Org is optimisticallyConcurrent { name: string } } context C has multitenancy(Missing) { aggregate T is optimisticallyConcurrent { name: string } } } }`,
      "Missing",
    ),
  },
  "MacroArg.name": {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(thing("aggregate Thing has crud(nope: 1) { name: string }"), "nope"),
  },
  "MacroArgRef.ref": {
    resolves: "loom.macro-arg-unresolved-ref",
    fixture: fx(thing("aggregate Thing has crud(requires: Nope) { name: string }"), "Nope"),
  },
  "MacroArgRefList.refs": {
    resolves: "loom.macro-arg-unresolved-ref",
    fixture: fx(
      `${thing()}
`.replace(/\}\s*$/, "  ui W has scaffold(aggregates: [Nope]) { }\n}"),
      "Nope",
    ),
  },
  "MacroArgString.string": {
    resolves: "loom.macro-threw",
    fixture: fx(
      `
system Shop {
  subdomain Sales {
    context Sales has getHandler(of: Item, key: "nope") {
      aggregate Item is optimisticallyConcurrent { sku: string  unique (sku) }
    }
  }
}`,
      "getHandler",
    ),
  },

  "MenuMetaEntry.name": {
    free: "a menu-metadata key the scaffold macros set; the written `menu { }` spelling is refused whole by loom.removed-menu",
  },
  "MenuLinkProp.name": {
    free: "a removed spelling: `menu { }` is refused whole by loom.removed-menu, its link properties are never resolved",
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
  subdomain D { context C has handlers {
    aggregate Thing is optimisticallyConcurrent, has crud { name: string }
  } }
  api A has routes(of: D) { route GET "/x" send C.Nope }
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
    context C has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string }
    }
  }
}`,
      "nope",
    ),
  },
  "PrincipalSetting.key": {
    resolves: "loom.role-service-principal",
    fixture: fx(
      `
system S {
  roles { janitor }
  user { id: string  role: string }
  user Janitor { shift: janitor }
  subdomain D {
    context C has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string }
    }
  }
}`,
      "shift",
    ),
  },
  "PrincipalSetting.value": {
    resolves: "loom.role-unknown",
    fixture: fx(
      `
system S {
  roles { janitor }
  user { id: string  role: string }
  user Janitor { role: nope }
  subdomain D {
    context C has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string }
    }
  }
}`,
      "nope",
    ),
  },
  "RoleDecl.grants": {
    resolves: "loom.role-grant-unknown",
    fixture: fx(
      `
system S {
  roles { admin grants [nope] }
  subdomain D {
    permissions { edit }
    context C has handlers {
      aggregate Thing is optimisticallyConcurrent, has crud { name: string }
    }
  }
}`,
      "nope",
    ),
  },
  "PortOperation.kind": {
    resolves: "loom.port-op-kind",
    fixture: fx(thing(undefined, "    port Gateway { fetch quote(amount: int): int }"), "fetch"),
  },
  "PolicyReadRule.effect": {
    resolves: "loom.policy-unknown-rule",
    fixture: fx(
      `
system S {
  roles { manager }
  user { id: guid  role: string }
  subdomain D { context Vault has handlers {
    aggregate Secret is optimisticallyConcurrent { body: string }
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
      thing("aggregate Thing has crud { name: string  operation go() { name := nope } }"),
      "nope",
    ),
  },
  "MemberSuffix.member": {
    resolves: "loom.unknown-primitive-member",
    fixture: fx(
      thing("aggregate Thing has crud { name: string  operation go() { name := name.nope } }"),
      "nope",
    ),
  },
  "LValue.head": {
    resolves: "loom.unresolved-lvalue-head",
    fixture: fx(
      thing('aggregate Thing has crud { name: string  operation go() { nope := "x" } }'),
      "nope",
    ),
  },
  "LValue.tail": {
    resolves: "loom.unresolved-member",
    fixture: fx(
      thing('aggregate Thing has crud { name: string  operation go() { name.nope := "x" } }'),
      "nope",
    ),
  },

  "LoadSegment.name": {
    resolves: "loom.retrieval-sort-unknown-field",
    fixture: fx(
      thing(
        "aggregate Thing has crud { name: string  contains lines: Line[]  entity Line { qty: int } }",
        "    retrieval R of Thing { where true sort: [lines.nope asc] }",
      ),
      "lines.nope",
    ),
  },
  "ProjectionSelect.field": {
    resolves: "loom.projection-select-unknown-field",
    fixture: fx(
      thing(
        undefined,
        "    projection P(code: string) { label: string  from Thing as t  select nope = t.name }",
      ),
      "nope",
    ),
  },
  "ObjectFieldInit.name": {
    resolves: "loom.seed-unknown-field",
    fixture: fx(thing(undefined, '    seed { Thing { name: "n", nope: "a" } }'), "nope"),
  },
};
