// M-T3.1 on the node leg, end to end through the real CLI: under the new
// language default an UNGATED route is never generated at all.
//
// `denyByDefault` is a compile-time posture, not a runtime filter — so the
// strongest statement about an ungated route under the default is not "it
// answers 403" but "no generated app serves it": `ddd generate system` refuses
// the model and writes nothing.  The same source with an explicit
// `enforcement: opt` generates, and serves the route ungated; with a `requires` gate it generates under the default and
// the node route throws `ForbiddenError`, which the generated error handler
// maps to 403.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { asRoot } from "../_helpers/versioned.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.resolve(here, "..", "..", "bin", "cli.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "loom-enforcement-default-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** `reads`: declare the two compiler-derived reads (list + by-id) publicly —
 *  under the default each is otherwise an error of its own (M-T3.19). */
function model(gate: string, reads = true, enforcement = ""): string {
  return `system Helpdesk {
  roles { agent }
  user { id: string role: string }
  auth {
    ${enforcement}oidc { issuer: env("OIDC_ISSUER") clientId: env("OIDC_CLIENT_ID") }
  }
  subdomain S {
    context Tickets has handlers {
      aggregate Ticket {
        open: bool
        operation close() ${gate}{ open := false }
      }
      ${reads ? "policy { read Ticket requires true }" : ""}
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SupportApi has routes(of: S)
  deployable api { platform: node contexts: [Tickets] serves: SupportApi dataSources: [st] port: 8080 auth: required }
}

language Domain { term Ticket { plural: Tickets } }
`;
}

function generate(name: string, source: string): { status: number; out: string; dir: string } {
  const file = path.join(tmp, `${name}.ddd`);
  const dir = path.join(tmp, `${name}-out`);
  fs.writeFileSync(file, asRoot(source));
  try {
    const out = execFileSync("node", [cli, "generate", "system", file, "-o", dir], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out, dir };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}`, dir };
  }
}

/** The scaffolded api routes: the route table and its error mapping. */
const routes = (dir: string): string =>
  fs.readFileSync(path.join(dir, "api", "support-api", "routes.ts"), "utf8");

/** What the routers answer an error with. */
const errorAnswers = (dir: string): string =>
  fs.readFileSync(path.join(dir, "api", "platform", "error-answers.ts"), "utf8");

/** The gated functions the scaffolded command handlers act through. */
const gates = (dir: string): string =>
  fs.readFileSync(path.join(dir, "api", "tickets", "ticket.gates.ts"), "utf8");

describe("the enforcement default on the node leg (`ddd generate system`)", () => {
  it("refuses an ungated route under the DEFAULT and writes no app", () => {
    const r = generate("ungated-default", model(""));
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("loom.default-deny-ungated");
    expect(r.out).toContain("Ticket.close");
    expect(fs.existsSync(path.join(r.dir, "api"))).toBe(false);
  });

  it("generates the same model under an explicit `enforcement: opt` — route ungated", () => {
    const r = generate("ungated-opt", model("", false, "enforcement: opt\n    "));
    expect(r.status, r.out).toBe(0);
    expect(routes(r.dir)).toContain(`path: "/tickets/{id}/close"`);
    const src = gates(r.dir);
    expect(src).toContain("() => writable(ticket).close());");
    expect(src).not.toContain("throw new ForbiddenError");
  });

  it("generates a GATED route under the default, and the node route denies with 403", () => {
    const r = generate("gated-default", model("requires currentUser.role == agent "));
    expect(r.status, r.out).toBe(0);
    expect(gates(r.dir)).toContain(
      'if (!(((!work.caller.user.isSystem) && (work.caller.user.role === "agent")) as boolean)) throw new ForbiddenError(',
    );
    // …and the generated handler maps that error to a 403 problem response.
    expect(errorAnswers(r.dir)).toContain(
      'return problem(403, "Forbidden", err.detail, "problem.forbidden");',
    );
  });
});
