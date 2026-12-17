import { type ArgRow, fx } from "./name-slot-census.rows.js";

/** A macro rejects an argument its definition does not declare (`loom.macro-arg-unknown`); a capability silently drops one. */
export const ARG_ROWS: Readonly<Record<string, ArgRow>> = {
  crudish: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffold: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } } } ui U with scaffold(aggregates: [T], zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldAggregate: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } } } ui U with scaffoldAggregate(of: T, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } } } api A with scaffoldApi(of: D, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldContext: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } } } ui U with scaffoldContext(of: C, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDashboard: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers, scaffoldDashboard(zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDisclosures: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers, scaffoldDisclosures(of: T, zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDisclosuresApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } } } api A with scaffoldDisclosuresApi(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldGet: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers, scaffoldGet(of: T, zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldGetApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } } } api A with scaffoldGetApi(of: T, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldHandlers: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers(zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldPaged: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers, scaffoldPaged(of: InRegion, zzzNotAParam: 1) { aggregate T { region: string } repository Ts for T { } criterion InRegion(rgn: string) of T = region == rgn } } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldPagedApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T { region: string } repository Ts for T { } criterion InRegion(rgn: string) of T = region == rgn } } api A with scaffoldApi(of: D), scaffoldPagedApi(of: InRegion, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldSubdomain: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } } } ui U with scaffoldSubdomain(of: D, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldWorkflow: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with crudish { name: string } workflow w { x: string } } } ui U with scaffoldWorkflow(of: w, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  shareable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with shareable(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDelete: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with softDelete(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeleteByDefault: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers, softDeleteByDefault(zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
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
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with tenantMembership(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  auditable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with auditable(zzzNotAParam: 1), crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeletable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with softDeletable(zzzNotAParam: 1), crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  appendOnly: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with appendOnly(zzzNotAParam: 1) { name: string } }  } }`,
      "zzzNotAParam",
    ),
  },
  changeAudited: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with changeAudited(zzzNotAParam: 1), crudish { name: string } response TResponse { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  versioned: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldHandlers { aggregate T with versioned(zzzNotAParam: 1), crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantOwned: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crudish { name: string  implements tenantRegistry } aggregate Note with tenantOwned(zzzNotAParam: 1), crudish { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  tenantRegistry: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crudish, tenantRegistry(zzzNotAParam: 1) { name: string } aggregate Note with tenantOwned, crudish { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
  accessRecord: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crudish { name: string  implements tenantRegistry } aggregate Note with tenantOwned, crudish { text: string } aggregate AccessLog with tenantOwned, accessRecord(zzzNotAParam: 1) { } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
  },
};
