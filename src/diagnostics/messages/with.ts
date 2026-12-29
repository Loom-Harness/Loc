// The `with` family of the diagnostic-message catalog: the `with currentTenant = …`
// and `with currentUser = …` blocks.
//
// A code lives in the family that owns its first segment (`loom.<segment>-…`),
// listed in `segments` below; `../messages.ts` merges every family into
// `DIAGNOSTIC_MESSAGES`.

import type { MessageEntry } from "./_shared.js";

/** The code first-segments this family owns. */
export const segments = ["with"] as const;

export const messages = {
  "loom.with-provider#current-user": (_p: Record<string, never>) =>
    "`with currentUser = …` takes `cause` (the user whose request raised the event) or a service " +
    "principal the system declares (`user Janitor { role: janitor }`).",
  "loom.with-provider#unknown": (p: { provider: unknown }) =>
    `\`with ${p.provider} = …\`: only \`currentTenant\` and \`currentUser\` can be ` +
    "reconfigured by `with`.",
  "loom.with-placement": (p: { owner: unknown }) =>
    `\`with currentTenant = …\` is written in a workflow or handler body, or around ` +
    `the emits of an aggregate operation; this one is in ${p.owner}.`,
  "loom.with-operation#body": (p: { owner: unknown }) =>
    `\`with currentTenant = …\` in ${p.owner} holds only \`emit\` statements: an ` +
    "operation reads and writes its own row, so raising events in the named tenant is all the block " +
    "does there.  Move the statement out of the block, or do the work in a workflow or handler.",
  "loom.with-operation#event-log": (p: { aggregate: unknown; op: unknown }) =>
    `operation '${p.aggregate}.${p.op}' raises an event in another tenant, but '${p.aggregate}' is ` +
    "event-sourced: its events are its own stream's.  Raise the event from a workflow or handler.",
  "loom.with-operation#persistence": (p: { aggregate: unknown; op: unknown; why: unknown }) =>
    `operation '${p.aggregate}.${p.op}' raises an event in another tenant, which the save of ` +
    `'${p.aggregate}' checks and tags only on the relational drizzle save; ${p.why}.  Raise the ` +
    "event from a workflow or handler.",
  "loom.with-tenant-without-tenancy": (p: { system: unknown }) =>
    `\`with currentTenant = …\` in system '${p.system}', which declares no tenancy: ` +
    "there is no tenant to run in.",
  "loom.with-tenant-value": (p: { got: unknown }) =>
    `\`with currentTenant = …\` takes a tenant id (the registry's id, or the string claim ` +
    `a registry row's \`id\` carries), not ${p.got}.`,
  "loom.with-tenant-override": (p: { body: unknown }) =>
    `\`with currentTenant = …\` in ${p.body}: the frame already has a tenant, and the block ` +
    "replaces it.  An explicit, audited escape hatch (every entry writes a `tenant-override` line " +
    "naming provider, value, site and `causedBy`).",
  "loom.with-tenant-override#from-request": (p: { body: unknown; membership: unknown }) =>
    `\`with currentTenant = …\` in ${p.body} takes its tenant from the request: any caller who ` +
    "reaches the block can name any open tenant, one they do not belong to included.  A gate " +
    "outside the block does not prevent it: it is judged with the caller's role and permissions " +
    "in the tenant the request works in.  " +
    (p.membership
      ? "Write a gate on the role inside the block " +
        "(`with currentTenant = t { requires currentUser.role == …  … }`): there it is judged by " +
        "the caller's membership in the tenant named, and refuses who has none.  A gate on a " +
        "permission does not: a caller with no membership there keeps the permissions of their token."
      : "This system declares no `membership using`, so a gate inside the block sees the same " +
        "role: check the value against the tenants the caller may name before the block.") +
    "  Every entry writes a `tenant-override` audit line.",
} satisfies Record<string, MessageEntry>;
