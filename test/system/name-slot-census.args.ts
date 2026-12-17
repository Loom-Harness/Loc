import { type ArgRow, fx } from "./name-slot-census.rows.js";

/** A macro rejects an argument its definition does not declare (`loom.macro-arg-unknown`); a capability silently drops one. */
export const ARG_ROWS: Readonly<Record<string, ArgRow>> = {
  crudish: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffold: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } } } ui U has scaffold(aggregates: [T], zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldAggregate: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } } } ui U has scaffoldAggregate(of: T, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } } } api A has scaffoldApi(of: D, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldContext: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } } } ui U has scaffoldContext(of: C, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDashboard: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers, scaffoldDashboard(zzzNotAParam: 1) { aggregate T has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDisclosures: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers, scaffoldDisclosures(of: T, zzzNotAParam: 1) { aggregate T has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDisclosuresApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } } } api A has scaffoldDisclosuresApi(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldGet: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers, scaffoldGet(of: T, zzzNotAParam: 1) { aggregate T has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldGetApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } } } api A has scaffoldGetApi(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldHandlers: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers(zzzNotAParam: 1) { aggregate T has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldPaged: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers, scaffoldPaged(of: InRegion, zzzNotAParam: 1) { aggregate T { region: string } criterion InRegion(rgn: string) of T = region == rgn } } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldPagedApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T { region: string } criterion InRegion(rgn: string) of T = region == rgn } } api A has scaffoldApi(of: D), scaffoldPagedApi(of: InRegion, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldSubdomain: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } } } ui U has scaffoldSubdomain(of: D, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldWorkflow: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has crudish { name: string } workflow w { x: string } } } ui U has scaffoldWorkflow(of: w, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  shareable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has shareable(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDelete: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has softDelete(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeleteByDefault: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers, softDeleteByDefault(zzzNotAParam: 1) { aggregate T has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  partnership: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: string  tenantId: string } tenancy by user.tenantId of Org subdomain D { tenancy using Org { partnership using T(manage: m, zzzNotAParam: 1) } context C with scaffoldHandlers { aggregate Org { name: string } aggregate T with tenantOwned { name: string } } permissions { m } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantMembership: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T has tenantMembership(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  auditable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T is auditable(zzzNotAParam: 1) has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeletable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T is softDeletable(zzzNotAParam: 1) has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  appendOnly: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T is appendOnly(zzzNotAParam: 1) { name: string } }  } }`,
      "zzzNotAParam",
    ),
  },
  changeAudited: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T is changeAudited(zzzNotAParam: 1) has crudish { name: string } response TResponse { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  versioned: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C has scaffoldHandlers { aggregate T is versioned(zzzNotAParam: 1) has crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantOwned: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org is tenantRegistry has crudish { name: string } aggregate Note is tenantOwned(zzzNotAParam: 1) has crudish { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  tenantRegistry: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org is tenantRegistry(zzzNotAParam: 1) has crudish { name: string } aggregate Note is tenantOwned has crudish { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  accessRecord: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org is tenantRegistry has crudish { name: string } aggregate Note is tenantOwned has crudish { text: string } aggregate AccessLog is tenantOwned, accessRecord(zzzNotAParam: 1) { } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
};
