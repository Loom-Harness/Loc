// Stdlib macro bundle.  Imported once at toolchain start to
// register every shipped macro into the global registry.

import { registerMacro } from "../registry.js";
import crudish from "./crudish.macro.js";
import scaffold from "./scaffold/scaffold.macro.js";
import scaffoldAggregate from "./scaffold/scaffoldAggregate.macro.js";
import scaffoldApi from "./scaffold/scaffoldApi.macro.js";
import scaffoldContext from "./scaffold/scaffoldContext.macro.js";
import scaffoldDashboard from "./scaffold/scaffoldDashboard.macro.js";
import scaffoldDisclosures from "./scaffold/scaffoldDisclosures.macro.js";
import scaffoldDisclosuresApi from "./scaffold/scaffoldDisclosuresApi.macro.js";
import scaffoldGet from "./scaffold/scaffoldGet.macro.js";
import scaffoldGetApi from "./scaffold/scaffoldGetApi.macro.js";
import scaffoldHandlers from "./scaffold/scaffoldHandlers.macro.js";
import scaffoldPaged from "./scaffold/scaffoldPaged.macro.js";
import scaffoldPagedApi from "./scaffold/scaffoldPagedApi.macro.js";
import scaffoldSubdomain from "./scaffold/scaffoldSubdomain.macro.js";
import scaffoldWorkflow from "./scaffold/scaffoldWorkflow.macro.js";
import shareable from "./shareable/shareable.js";
import softDelete from "./softDelete/softDelete.macro.js";
import softDeleteByDefault from "./softDelete/softDeleteByDefault.macro.js";
import partnership from "./partnership/partnership.macro.js";
import tenantMembership from "./tenantMembership/tenantMembership.js";

let _loaded = false;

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
  // Audit is now the built-in `capability auditable` (src/macros/prelude.ts) —
  // the former audit/auditable/auditedByDefault macros were removed in the
  // typed-capabilities migration.
  // Soft-delete: state + filter is the built-in `capability softDeletable`
  // (src/macros/prelude.ts); `softDelete` (ops) + `softDeleteByDefault` stay
  // macros.  The former `softDeletable` (state) + `softDelete` (context filter)
  // macros were removed in the typed-capabilities migration.
  registerMacro(softDelete);
  registerMacro(softDeleteByDefault);
  // Other capabilities
  registerMacro(crudish);
  // Scaffold family: leaves + composers + top-level dispatcher.
  // Composability all the way: scaffold → scaffoldSubdomain →
  // scaffoldContext → scaffoldAggregate / Workflow.
  registerMacro(scaffoldAggregate);
  registerMacro(scaffoldWorkflow);
  registerMacro(scaffoldDisclosures);
  registerMacro(scaffoldDisclosuresApi);
  registerMacro(scaffoldContext);
  registerMacro(scaffoldSubdomain);
  registerMacro(scaffold);
  // Explicit application/transport scaffolds (unfoldable-api-derivation.md, A3):
  // `scaffoldHandlers` (context) emits the commandHandlers; `scaffoldApi` (api)
  // emits the routes that bind to them.
  registerMacro(scaffoldHandlers);
  registerMacro(scaffoldApi);
  // Ergonomic paged criterion read (read-path-architecture.md, "The ergonomic
  // default"): `scaffoldPaged` (context) emits the paged queryHandler over the
  // read-only port (`Repo.all(<criterion>)`); `scaffoldPagedApi` (api) emits the
  // `/projections/<criterion>` route that binds to it.
  registerMacro(scaffoldPaged);
  registerMacro(scaffoldPagedApi);
  // The single-row twin: `scaffoldGet` (context) emits a queryHandler answering
  // a criterion's first match or a unique key's row (404 on a miss);
  // `scaffoldGetApi` (api) mounts it where a declared find's route was.
  registerMacro(scaffoldGet);
  registerMacro(scaffoldGetApi);
  // Dashboard read models (M-T1.3): one SINGLETON query-time projection
  // per aggregate, aggregating the whole table in SQL.  The ui-side scaffold
  // renders the matching `Stat` cards from the same derivation
  // (`_dashboard-shared.ts`), so a card can't bind a projection this didn't
  // emit — the `scaffoldPaged`/`scaffoldPagedApi` split, applied again.
  registerMacro(scaffoldDashboard);
  // Row sharing (D-SHARING): emits the share surface as siblings of its host.
  registerMacro(shareable);
  // Tenant membership: the member surface plus the erase-everywhere fan-out.
  registerMacro(tenantMembership);
  // Partnership between orgs: the `partnership using` aggregate, a row in each
  // org, written in pairs.
  registerMacro(partnership);
}

/** Test/harness hook: allow tests that reset the registry to
 * re-register the stdlib without re-importing. */
export function _resetStdlibLoadFlag(): void {
  _loaded = false;
}
