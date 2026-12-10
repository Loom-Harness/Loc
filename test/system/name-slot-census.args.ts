import { type ArgRow, fx } from "./name-slot-census.rows.js";

/** A macro rejects an argument its definition does not declare (`loom.macro-arg-unknown`); a capability silently drops one. */
export const ARG_ROWS: Readonly<Record<string, ArgRow>> = {
  crudish: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffold: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish { name: string } } } ui U with scaffold(aggregates: [T], zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldAggregate: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish { name: string } } } ui U with scaffoldAggregate(of: T, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish { name: string } } } api A with scaffoldApi(of: D, zzzNotAParam: 1) }`,
      "zzzNotAParam",
    ),
  },
  scaffoldContext: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish { name: string } } } ui U with scaffoldContext(of: C, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldDashboard: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldDashboard(zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldGet: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with scaffoldGet(of: T, zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  scaffoldGetApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish { name: string } } } api A with scaffoldGetApi(of: T, zzzNotAParam: 1) }`,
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
      `system S { subdomain D { context C with scaffoldPaged(of: InRegion, zzzNotAParam: 1) { aggregate T { region: string } repository Ts for T { } criterion InRegion(rgn: string) of T = region == rgn } } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldPagedApi: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T { region: string } repository Ts for T { } criterion InRegion(rgn: string) of T = region == rgn } } api A with scaffoldPagedApi(of: InRegion, zzzNotAParam: 1) from D { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldSubdomain: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish { name: string } } } ui U with scaffoldSubdomain(of: D, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  scaffoldWorkflow: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with crudish { name: string } workflow w { x: string } } } ui U with scaffoldWorkflow(of: w, zzzNotAParam: 1) { } }`,
      "zzzNotAParam",
    ),
  },
  shareable: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with shareable(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDelete: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with softDelete(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  softDeleteByDefault: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C with softDeleteByDefault(zzzNotAParam: 1) { aggregate T with crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  tenantMembership: {
    resolves: "loom.macro-arg-unknown",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with tenantMembership(zzzNotAParam: 1) { name: string } } }  }`,
      "zzzNotAParam",
    ),
  },
  auditable: {
    gap: "#7137",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with auditable(zzzNotAParam: 1), crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
    deferred:
      "a built-in capability takes no arguments and drops one silently; `with auditable(zzzNotAParam: 1)` parses clean",
    reviewUntil: "2027-03-31",
  },
  softDeletable: {
    gap: "#7137",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with softDeletable(zzzNotAParam: 1), crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
    deferred:
      "a built-in capability takes no arguments and drops one silently; `with softDeletable(zzzNotAParam: 1)` parses clean",
    reviewUntil: "2027-03-31",
  },
  versioned: {
    gap: "#7137",
    fixture: fx(
      `system S { subdomain D { context C { aggregate T with versioned(zzzNotAParam: 1), crudish { name: string } } }  }`,
      "zzzNotAParam",
    ),
    deferred:
      "a built-in capability takes no arguments and drops one silently; `with versioned(zzzNotAParam: 1)` parses clean",
    reviewUntil: "2027-03-31",
  },
  tenantOwned: {
    gap: "#7137",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crudish { name: string  implements tenantRegistry } aggregate Note with tenantOwned(zzzNotAParam: 1), crudish { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
    deferred: "a built-in capability takes no arguments and drops one silently",
    reviewUntil: "2027-03-31",
  },
  tenantRegistry: {
    gap: "#7137",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crudish, tenantRegistry(zzzNotAParam: 1) { name: string } aggregate Note with tenantOwned, crudish { text: string } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
    deferred: "a built-in capability takes no arguments and drops one silently",
    reviewUntil: "2027-03-31",
  },
  accessRecord: {
    gap: "#7137",
    fixture: fx(
      `system S { user { id: guid  tenantId: string  role: string } tenancy by user.tenantId of Org subdomain M { context C { aggregate Org with crudish { name: string  implements tenantRegistry } aggregate Note with tenantOwned, crudish { text: string } aggregate AccessLog with tenantOwned, accessRecord(zzzNotAParam: 1) { } policy { write Org requires currentUser.tenantId == "root" } } } }`,
      "zzzNotAParam",
    ),
    deferred: "a built-in capability takes no arguments and drops one silently",
    reviewUntil: "2027-03-31",
  },
};
