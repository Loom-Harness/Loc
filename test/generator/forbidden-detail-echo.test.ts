// D-FORBIDDEN-DETAIL-DEV-ECHO: a 403's `detail` is the constant `Forbidden`: a failed gate's source is the
// model's internals, so it stays in the server's `forbidden` log line.
//
// Each backend is pinned on BOTH halves: the response arm carries the constant,
// and the log call still records the gate text.  A redacted body with a redacted
// log would lose the predicate entirely.

import { describe, expect, it } from "vitest";
import { calledText } from "../_helpers/called-files.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const system = (platform: string) => `
system Helpdesk {
  roles { agent }
  user { id: string  role: string }
  auth { provider: keycloak }
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket {
        subject: string
        open: bool
        create(subject: string, open: bool) requires currentUser.role == agent {
        }
        operation close() requires currentUser.role == agent {
          open := false
        }
      }
      policy { read Ticket requires true }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi has routes(of: Support)
  deployable d {
    platform: ${platformSource(platform)}
    contexts: [Tickets]
    serves: SupportApi
    dataSources: [st]
    port: 4000
    auth: required
  }
}`;

async function all(platform: string): Promise<string> {
  const files = await generateSystemFiles(system(platform));
  return calledText(files);
}

/** Per backend: the 403 response arm, and the log call that keeps the gate text. */
const ARMS: Record<string, { real: string[]; log: string }> = {
  node: {
    real: [
      'this.detail = "Forbidden";',
      'return problem(403, "Forbidden", err.detail, "problem.forbidden");',
    ],
    log: 'event: "forbidden", aggregate: "Ticket", message: err.message, status: 403',
  },
  dotnet: {
    real: ['Problem(context, 403, "Forbidden", "Forbidden", traceId, "problem.forbidden");'],
    log: '"forbidden", forbidden.Message, 403',
  },
  java: {
    real: ['problem(403, "Forbidden", "Forbidden", "problem.forbidden", request), 403'],
    log: '"message", e.getMessage(), "status", 403',
  },
  python: {
    real: ['return problem(request, 403, "Forbidden", "Forbidden", code="problem.forbidden")'],
    log: 'log("warn", "forbidden", message=str(err), status=403)',
  },
  elixir: {
    real: ['detail = if code == "problem.forbidden", do: "Forbidden", else: detail'],
    log: 'Logger.warning("forbidden", event: "forbidden", message: detail, status: status)',
  },
};

describe("403 detail never names the gate", () => {
  for (const [platform, arm] of Object.entries(ARMS)) {
    it(`${platform}: answers the constant, and logs the gate`, async () => {
      const text = await all(platform);
      for (const s of arm.real) expect(text, `${platform} lacks: ${s}`).toContain(s);
      expect(text).toContain(arm.log);
      expect(text).toContain('Forbidden: currentUser.role == \\"agent\\"');
    });
  }

  it("elixir: the redaction keys on the forbidden code, not the status", async () => {
    // A `httpStatus Forbidden -> …` override moves
    // the status, never the code.
    expect(await all("elixir")).not.toContain("detail = if status == 403");
  });

  it("node: no forbidden arm anywhere still answers err.message", async () => {
    const real = await all("node");
    expect(real).not.toMatch(
      /instanceof ForbiddenError\)[^\n]*problem\(403, "Forbidden", err\.message\)/,
    );
    expect(real).not.toMatch(
      /problem\(\w*[Ff]orbiddenStatus|problem\(403, "Forbidden", err\.message\)/,
    );
  });
});
