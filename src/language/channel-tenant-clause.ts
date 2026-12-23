// ---------------------------------------------------------------------------
// Phase ① parse-error rewrite — a `tenant:` clause written in a `channel`
// block.
//
//     channel Orders { carries: OrderPlaced  tenant: user.tenantId  retention: ephemeral }
//
// A channel is a topic: transport only, never a recipient, and it names no
// tenant.  An event's org is per-message metadata, taken from the frame that
// emits it; raising an event in another org is `with organizationContext.org
// = x { emit … }`.  The grammar has no such clause, so chevrotain reports the
// word against the closing brace ("Expecting token of type '}' but found
// `tenant`"), or the reserved-name rewrite calls `tenant` a keyword to rename.
// Neither says why a channel takes no tenant or what to write instead.
//
// `channelTenantClause` recognises the shape — `tenant` followed by `:` as the
// failing token, directly inside a `channel <Name> { … }` block — and names
// the fix.  Anything else returns `undefined` and the caller keeps the other
// rewrites' text.
//
// Layering: `src/language/` (phase ①), called by `ddd-document-validator.ts`
// beside the rewrites in `parse-errors.ts`.  Node-free.
// ---------------------------------------------------------------------------

import type { IRecognitionException } from "chevrotain";
import { diagMessage } from "../diagnostics/messages.js";
import { openBlocksAt } from "./misplaced-declaration.js";

const CHANNEL_HEADER = /(?:^|\s)channel\s+([A-Za-z_][A-Za-z0-9_]*)$/;

export interface ChannelTenantClause {
  offset: number;
  length: number;
  message: string;
}

/** `tenant: …` written in a `channel` block — say a channel names no tenant
 *  and how an event reaches another org.  `undefined` otherwise. */
export function channelTenantClause(
  err: IRecognitionException,
  text: string,
): ChannelTenantClause | undefined {
  const token = err.token;
  if (!token || Number.isNaN(token.startOffset)) return undefined;
  if (token.image !== "tenant") return undefined;
  if (!/^\s*:(?![:=])/.test(text.slice(token.startOffset + token.image.length))) return undefined;
  const open = openBlocksAt(text, token.startOffset);
  const innermost = open[open.length - 1];
  const m = innermost ? CHANNEL_HEADER.exec(innermost.header) : null;
  if (!m?.[1]) return undefined;
  return {
    offset: token.startOffset,
    length: token.image.length,
    message: diagMessage("loom.parse-error#channel-tenant", { channel: m[1] }),
  };
}
