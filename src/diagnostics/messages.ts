// ---------------------------------------------------------------------------
// The validator diagnostic-message catalog (M-T1.11).
//
// Every `loom.*` diagnostic the AST validators (`src/language/validators/`) and
// the IR check leaves (`src/ir/validate/checks/`) raise has its human-readable
// text HERE, keyed by the stable `loom.*` code the call site already attaches.
// The call sites keep passing `code` + params; the wording lives in one place.
//
// Why one catalog: the codes were always stable, but the strings were inline
// literals across ~50 files, so there was no way to enumerate — let alone
// translate, review, or lint — the diagnostic surface.  This is the same move
// the user-visible UI strings made in M-T1.11 (`contracts/messages.en.json`), for
// the compiler's own output.
//
// KEY SHAPE.  The key is the `loom.*` code.  When one code legitimately carries
// several different messages (e.g. `loom.timer-cadence` reports six distinct
// cadence problems), each gets a `#<slug>` disambiguator — the code attached to
// the diagnostic is still the bare code, so nothing downstream changes.
// `codeOfMessageKey` recovers it.
//
// PARAMS are typed `unknown` deliberately: a message only ever interpolates its
// params into a string, so the catalog does not care whether a hole is a name,
// a count, or a flag, and no call site has to widen or cast to fit.
//
// FAMILIES.  The entries live in `./messages/<family>.ts`, one file per
// code-prefix family; a family owns the first segments of its codes
// (`loom.<segment>-…`) and lists them in its `segments` export.  This module
// only merges them.  `test/system/diagnostic-catalog.test.ts` fails on a key
// filed under a family that does not own its segment, on a segment two
// families claim, and on a family file this module does not merge — so a new
// code goes in the one file its prefix names, and parallel changes to the
// catalog touch different files.
//
// LAYERING.  This module and its family files are pure, import-free leaves
// under `src/diagnostics/` (alongside `contract.ts`) — they import only each
// other — because their consumers span `language/`, `ir/` and `api/` — see
// CLAUDE.md, "a shared helper belongs at the layer its consumers live at".
// Keep them free of other imports so they stay browser-safe for the
// playground and cannot introduce a pipeline back-edge.
// ---------------------------------------------------------------------------

import type { MessageEntry } from "./messages/_shared.js";
import * as action from "./messages/action.js";
import * as appendOnly from "./messages/append-only.js";
import * as auth from "./messages/auth.js";
import * as backends from "./messages/backends.js";
import * as behavior from "./messages/behavior.js";
import * as bytes from "./messages/bytes.js";
import * as core from "./messages/core.js";
import * as decimal from "./messages/decimal.js";
import * as defaults from "./messages/default.js";
import * as e2e from "./messages/e2e.js";
import * as eventing from "./messages/eventing.js";
import * as frame from "./messages/frame.js";
import * as frontends from "./messages/frontends.js";
import * as gateway from "./messages/gateway.js";
import * as handwritten from "./messages/handwritten.js";
import * as hosted from "./messages/hosted.js";
import * as intrinsics from "./messages/intrinsics.js";
import * as lifecycle from "./messages/lifecycle.js";
import * as mask from "./messages/mask.js";
import * as match from "./messages/match.js";
import * as migration from "./messages/migration.js";
import * as model from "./messages/model.js";
import * as names from "./messages/names.js";
import * as nullable from "./messages/nullable.js";
import * as observe from "./messages/observe.js";
import * as page from "./messages/page.js";
import * as parts from "./messages/parts.js";
import * as persistence from "./messages/persistence.js";
import * as port from "./messages/port.js";
import * as projection from "./messages/projection.js";
import * as removed from "./messages/removed.js";
import * as requirements from "./messages/requirements.js";
import * as roles from "./messages/roles.js";
import * as routes from "./messages/routes.js";
import * as scaffold from "./messages/scaffold.js";
import * as sensitivity from "./messages/sensitivity.js";
import * as sharing from "./messages/sharing.js";
import * as snapshot from "./messages/snapshot.js";
import * as stamp from "./messages/stamp.js";
import * as state from "./messages/state.js";
import * as store from "./messages/store.js";
import * as system from "./messages/system.js";
import * as tenancy from "./messages/tenancy.js";
import * as testing from "./messages/testing.js";
import * as timer from "./messages/timer.js";
import * as transaction from "./messages/transaction.js";
import * as types from "./messages/types.js";
import * as ui from "./messages/ui.js";
import * as withBlock from "./messages/with.js";
import * as workflow from "./messages/workflow.js";

/** Every family file, by name — the merge below and the family-placement check
 *  in `test/system/diagnostic-catalog.test.ts` both read this list. */
export const MESSAGE_FAMILIES = {
  core,
  default: defaults,
  e2e,
  behavior,
  match,
  types,
  bytes,
  decimal,
  port,
  handwritten,
  hosted,
  model,
  parts,
  names,
  workflow,
  with: withBlock,
  transaction,
  lifecycle,
  "append-only": appendOnly,
  nullable,
  observe,
  timer,
  eventing,
  auth,
  tenancy,
  persistence,
  projection,
  removed,
  roles,
  mask,
  migration,
  scaffold,
  sensitivity,
  sharing,
  snapshot,
  stamp,
  state,
  store,
  routes,
  system,
  backends,
  frontends,
  intrinsics,
  ui,
  frame,
  gateway,
  action,
  page,
  requirements,
  testing,
};

export const DIAGNOSTIC_MESSAGES = {
  ...core.messages,
  ...defaults.messages,
  ...e2e.messages,
  ...behavior.messages,
  ...match.messages,
  ...types.messages,
  ...bytes.messages,
  ...decimal.messages,
  ...port.messages,
  ...handwritten.messages,
  ...hosted.messages,
  ...model.messages,
  ...parts.messages,
  ...names.messages,
  ...workflow.messages,
  ...withBlock.messages,
  ...transaction.messages,
  ...lifecycle.messages,
  ...nullable.messages,
  ...observe.messages,
  ...appendOnly.messages,
  ...timer.messages,
  ...eventing.messages,
  ...auth.messages,
  ...tenancy.messages,
  ...persistence.messages,
  ...projection.messages,
  ...removed.messages,
  ...roles.messages,
  ...mask.messages,
  ...migration.messages,
  ...scaffold.messages,
  ...sensitivity.messages,
  ...sharing.messages,
  ...snapshot.messages,
  ...stamp.messages,
  ...state.messages,
  ...store.messages,
  ...routes.messages,
  ...system.messages,
  ...backends.messages,
  ...frontends.messages,
  ...intrinsics.messages,
  ...ui.messages,
  ...frame.messages,
  ...gateway.messages,
  ...action.messages,
  ...page.messages,
  ...requirements.messages,
  ...testing.messages,
};

type Catalog = typeof DIAGNOSTIC_MESSAGES;

/** Every key in the catalog — a `loom.*` code, optionally `#<slug>`-qualified. */
export type DiagnosticMessageKey = keyof Catalog;

/** The params a given key needs — none for a fixed-string entry. */
type ParamsOf<K extends DiagnosticMessageKey> = Catalog[K] extends (params: infer P) => string
  ? [params: P]
  : [];

/** Render the catalogued message for `key`. */
export function diagMessage<K extends DiagnosticMessageKey>(key: K, ...args: ParamsOf<K>): string {
  const entry = DIAGNOSTIC_MESSAGES[key] as MessageEntry;
  return typeof entry === "string" ? entry : (entry as (params: unknown) => string)(args[0]);
}

/** The bare `loom.*` code behind a (possibly `#<slug>`-qualified) catalog key —
 *  the value the call site attaches as the diagnostic's `code`. */
export function codeOfMessageKey(key: DiagnosticMessageKey): string {
  const hash = (key as string).indexOf("#");
  return hash === -1 ? (key as string) : (key as string).slice(0, hash);
}
