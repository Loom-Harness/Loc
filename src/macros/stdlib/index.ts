// Stdlib macro bundle.  Imported once at toolchain start to
// register every shipped macro into the global registry.

import type { MacroDefinition } from "../api/define.js";
import { registerMacro } from "../registry.js";
import crud from "./crud.macro.js";
import multitenancy from "./multitenancy.macro.js";
import partnership from "./partnership/partnership.macro.js";
import dashboard from "./scaffold/dashboard.macro.js";
import disclosuresHandler from "./scaffold/disclosuresHandler.macro.js";
import disclosuresRoute from "./scaffold/disclosuresRoute.macro.js";
import getHandler from "./scaffold/getHandler.macro.js";
import getRoute from "./scaffold/getRoute.macro.js";
import handlers from "./scaffold/handlers.macro.js";
import home from "./scaffold/home.macro.js";
import pagedHandler from "./scaffold/pagedHandler.macro.js";
import pagedRoute from "./scaffold/pagedRoute.macro.js";
import pages from "./scaffold/pages.macro.js";
import routes from "./scaffold/routes.macro.js";
import scaffold from "./scaffold/scaffold.macro.js";
import scaffoldAggregate from "./scaffold/scaffoldAggregate.macro.js";
import scaffoldContext from "./scaffold/scaffoldContext.macro.js";
import scaffoldSubdomain from "./scaffold/scaffoldSubdomain.macro.js";
import scaffoldWorkflow from "./scaffold/scaffoldWorkflow.macro.js";
import sharing from "./sharing/sharing.js";
import softDelete from "./softDelete/softDelete.macro.js";
import softDeleteContext from "./softDelete/softDeleteContext.macro.js";
import tenantMembership from "./tenantMembership/tenantMembership.js";

let _loaded = false;

/** Every shipped macro, in registration order (the expander's order). */
const SHIPPED: readonly MacroDefinition[] = [
  // Audit is now the built-in `capability auditable` (src/macros/prelude.ts) —
  // the former audit/auditable/auditedByDefault macros were removed in the
  // typed-capabilities migration.
  // Soft-delete: state + filter is the built-in `capability softDeletable`
  // (src/macros/prelude.ts); `softDelete` (ops, on an aggregate or a context) stays
  // a macro.  The former `softDeletable` (state) + `softDelete` (context filter)
  // macros were removed in the typed-capabilities migration.
  softDelete,
  softDeleteContext,
  // Other capabilities
  crud,
  // Tenancy: `has multitenancy` applies `tenantOwned` to a context.
  multitenancy,
  // Scaffold family: leaves + composers + top-level dispatcher.
  // Composability all the way: scaffold → scaffoldSubdomain →
  // scaffoldContext → scaffoldAggregate / Workflow.
  scaffoldAggregate,
  scaffoldWorkflow,
  disclosuresHandler,
  disclosuresRoute,
  scaffoldContext,
  scaffoldSubdomain,
  scaffold,
  // The live target's pages, built from the apis a ui calls.
  pages,
  home,
  // Explicit application/transport scaffolds (unfoldable-api-derivation.md, A3):
  // `handlers` (context) emits the commandHandlers; `routes` (api)
  // emits the routes that bind to them.
  handlers,
  routes,
  // Ergonomic paged criterion read (read-path-architecture.md, "The ergonomic
  // default"): `pagedHandler` (context) emits the paged queryHandler over the
  // read-only port (`Repo.all(<criterion>)`); `pagedRoute` (api) emits the
  // `/projections/<criterion>` route that binds to it.
  pagedHandler,
  pagedRoute,
  // The single-row twin: `getHandler` (context) emits a queryHandler answering
  // a criterion's first match or a unique key's row (404 on a miss);
  // `getRoute` (api) mounts it where a declared find's route was.
  getHandler,
  getRoute,
  // Dashboard read models (M-T1.3): one SINGLETON query-time projection
  // per aggregate, aggregating the whole table in SQL.  The ui-side scaffold
  // renders the matching `Stat` cards from the same derivation
  // (`_dashboard-shared.ts`), so a card can't bind a projection this didn't
  // emit — the `pagedHandler`/`pagedRoute` split, applied again.
  dashboard,
  // Row sharing (D-SHARING): emits the share surface as siblings of its host.
  sharing,
  // Tenant membership: the member surface plus the erase-everywhere fan-out.
  tenantMembership,
  // Partnership between tenants: the `partnership using` aggregate, a row in each
  // tenant, written in pairs.
  partnership,
];

/** The macros the toolchain ships, registering them first.  A census over "our
 *  macros" reads this rather than the process-global registry, which holds
 *  whatever a project or a test added. */
export function shippedMacros(): readonly MacroDefinition[] {
  loadStdlibMacros();
  return SHIPPED;
}

/** Idempotently register all stdlib macros.  Safe to call from
 * multiple entry points (CLI, LSP, web playground, test harnesses)
 * — only the first call has effect.
 *
 * Stdlib organisation: each capability ships as a trio of macros at
 * three levels.  The aggregate-level macro adds storage state; the
 * context-level macro declares the capability behavior (filter or
 * stamps); the `*ByDefault` context macro composes both via
 * `invokeMacro` for the "every aggregate in the context participates"
 * case.  Users pick the level they want — pure sugar over the
 * source-writable `filter` / `stamp` / `implements` surface. */
export function loadStdlibMacros(): void {
  if (_loaded) return;
  _loaded = true;
  for (const macro of SHIPPED) registerMacro(macro);
}

/** Test/harness hook: allow tests that reset the registry to
 * re-register the stdlib without re-importing. */
export function _resetStdlibLoadFlag(): void {
  _loaded = false;
}
