// Cross-backend emission of the `requires <expr>` authorization gate
// (authorization.md §11.3) on an aggregate `operation` and a workflow `create`
// starter. The header gate lowers to a front-of-body `requires` statement, so
// every backend emits its existing 403 pre-check (ForbiddenError /
// ForbiddenException / :forbidden) before the domain body runs — no new emitter.
//
// (Workflow `handle` gates lower identically but are inert at emit today: no
// backend surfaces `handle` command handlers as HTTP routes yet — a pre-existing
// gap covered structurally by test/ir/operation-workflow-gate-lower.test.ts.)

import { describe, expect, it } from "vitest";
import { calledText } from "../_helpers/called-files.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const src = (plat: string) => `
  system Sys {
    roles { agent admin }
    user { id: string role: string }
    auth { provider: keycloak  enforcement: opt }
    subdomain S {
      context Tickets has handlers {
        aggregate Ticket {
          subject: string  open: bool = true
          create(subject: string) { subject := subject  open := true }
          operation close() requires currentUser.role == agent { open := false }
        }
        workflow Triage {
          create open(subject: string) requires currentUser.role == admin {
            precondition subject.length > 0
            send CreateTicket { subject: subject }
          }
        }
      }
    }
    storage primary { type: postgres }
    resource st { for: Tickets, kind: state, use: primary }
    api Api has routes(of: S)
    deployable api { platform: ${platformSource(plat)}  contexts: [Tickets]  serves: Api  dataSources: [st]  port: 3000  auth: required }
  }`;

async function generate(plat: string): Promise<string> {
  // Concatenate every emitted file; the assertions are backend-specific
  // substrings, so pooling avoids per-backend path bookkeeping.
  return calledText(await generateSystemFiles(src(plat)));
}

describe("operation + workflow-create requires gate — cross-backend 403 emission", () => {
  it("node/Hono: ForbiddenError guard before the operation + workflow body", async () => {
    const out = await generate("node");
    expect(out).toContain(
      'if (!(((!work.caller.user.isSystem) && (work.caller.user.role === "agent")) as boolean)) throw new ForbiddenError("Forbidden: currentUser.role == \\"agent\\"");',
    );
    expect(out).toContain(
      'if (!((!currentUser.isSystem) && (currentUser.role === "admin"))) throw new ForbiddenError("Forbidden: currentUser.role == \\"admin\\"");',
    );
  });
});
