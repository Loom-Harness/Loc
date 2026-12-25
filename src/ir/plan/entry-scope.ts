// Whose rows each entry works on: the kind of scope its entry point makes and
// hands to the code behind it (`kit/node/platform/store.ts`).
//
// The entry decides, never the body: a body that could choose would run a write
// under the weaker kind.  "Runs as the system user" does not decide it either.
// A reactor may `send` a command, whose handler then runs as the system user
// with its own gates enforced, so the handler's entry is a request's.

import type { Entry, EntryKind } from "./entry-surface.js";

/** The kinds of scope the kit makes. */
export type ScopeKind = "principal" | "anonymous" | "reaction" | "tenant" | "system";

/** `request` is a principal's or an anonymous caller's, as the entry's own
 *  principal says; `none` opens no store. */
type EntryScope = "request" | Exclude<ScopeKind, "principal" | "anonymous"> | "none";

const ENTRY_SCOPES = {
  create: "request",
  getById: "request",
  destroy: "request",
  operation: "request",
  gateProbe: "request",
  find: "request",
  history: "request",
  workflowStart: "request",
  workflowInstances: "request",
  workflowInstance: "request",
  projectionList: "request",
  projectionGet: "request",
  queryProjection: "request",
  explicitRoute: "request",
  fileUpload: "request",
  fileDownload: "request",
  realtimeEvents: "request",
  health: "none",
  ready: "none",
  metrics: "none",
  openapi: "none",
  info: "none",
  // Empties every table over the real connection; it exists in test mode only.
  testReset: "none",
  // Test mode only too: they move the clock and drain the queues. What a drain
  // delivers opens its own entry's scope.
  testClock: "none",
  testSettle: "none",
  testFailSend: "none",
  testMember: "none",
  authMe: "none",
  authLogin: "none",
  authCallback: "none",
  authRefresh: "none",
  authLogout: "none",
  uiHost: "none",
  gatewayHealth: "none",
  gatewayApps: "none",
  reactor: "reaction",
  workflowEventStart: "reaction",
  // A fold writes the row of the event's tenant and reads for nobody.
  projectionFold: "tenant",
  // Their own rows are the platform's: timer claims, the inbox, the outbox,
  // the uploads.
  // What a tick or a message starts is a reactor's entry.
  timer: "system",
  brokerConsumer: "system",
  outboxRelay: "system",
  inboxPurge: "system",
  uploadCleanup: "system",
} as const satisfies Record<EntryKind, EntryScope>;

/** The kind of scope `entry` makes, or undefined when it opens no store. */
export function entryScopeKind(entry: Pick<Entry, "kind" | "principal">): ScopeKind | undefined {
  const scope: EntryScope = ENTRY_SCOPES[entry.kind];
  if (scope === "none") return undefined;
  if (scope !== "request") return scope;
  return entry.principal === "caller" ? "principal" : "anonymous";
}
