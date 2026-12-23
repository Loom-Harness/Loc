import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/index.js";

// ---------------------------------------------------------------------------
// `test e2e … as { … }` (#3469): a block's principal travels as the dev-stub
// `x-dev-claims` header of every request it sends, and an `as { … }` body
// line switches it for the requests after it — so a model-level test asserts
// a `requires` 403 and a `mask unless` redaction under a second principal.
// ---------------------------------------------------------------------------

const SRC = `
system H {
  roles { agent admin }
  user { id: guid  role: string  roles: string[] }
  subdomain S {
    context Desk has handlers {
      aggregate Ticket is optimisticallyConcurrent, has crud {
        title: string
        note: string mask unless currentUser.roles.contains(admin)
        status: string immutable
        operation close() requires currentUser.role == agent {
          status := "closed"
        }
      }
    }
  }
  api A has routes(of: S)
  storage pg { type: postgres }
  resource st { for: Desk, kind: state, use: pg }
  deployable d { platform: node  contexts: [Desk]  dataSources: [st]  serves: A  port: 4000  auth: required }

  test e2e "an admin agent reads the note" against d as { role: "agent", roles: ["admin"] } {
    let t = api.tickets.create({ title: "printer", note: "pw", status: "open" })
    let r = api.tickets.getById(t)
    expect(r.note).toBe("pw")
  }

  test e2e "a viewer sees the note redacted and cannot close" against d as { role: "agent", roles: ["admin"] } {
    let t = api.tickets.create({ title: "printer", note: "pw", status: "open" })
    as { role: "viewer", roles: [] }
    let r = api.tickets.getById(t)
    expect(r.note).toBeNull()
    expect(api.tickets.close(t)).toThrow(403)
  }

  test e2e "the env principal" against d {
    let t = api.tickets.create({ title: "printer", note: "pw", status: "open" })
  }
}
language Domain { term Ticket { plural: Tickets } }
`;

const suite = async (src: string): Promise<string> => {
  const files = await generateSystemFiles(src);
  const hit = [...files.entries()].find(([p]) => p.endsWith(".e2e.test.ts"));
  if (!hit) throw new Error("no e2e suite emitted");
  return hit[1];
};

describe("e2e: per-block principal", () => {
  it("each block sets its principal before the reset; a body line switches it", async () => {
    const f = await suite(SRC);
    expect(f).toContain("let principal: Record<string, unknown> | null = null;");
    expect(f).toContain(
      "const claims = principal !== null ? JSON.stringify(principal) : process.env.E2E_DEV_CLAIMS;",
    );
    const viewer = f.slice(f.indexOf("a viewer sees the note redacted"));
    expect(viewer).toContain(
      `principal = { role: "agent", roles: ["admin"] };\n    await resetState(base);`,
    );
    expect(viewer).toContain(`principal = { role: "viewer", roles: [] };`);
    // The switch lands between the create and the read it governs.
    expect(viewer.indexOf("post(`${base}/api/tickets`")).toBeLessThan(
      viewer.indexOf(`principal = { role: "viewer"`),
    );
    expect(viewer.indexOf(`principal = { role: "viewer"`)).toBeLessThan(
      viewer.indexOf("expect(r.note).toBeNull();"),
    );
    expect(viewer).toContain(".rejects.toThrow(/→ 403\\b/);");
    // A block with no clause falls back to the env principal.
    const env = f.slice(f.indexOf(`it("the env principal`));
    expect(env).toContain("principal = null;");
  });

  it("a suite with no principal keeps the env-only header path", async () => {
    const f = await suite(
      SRC.replace(/ as \{ role: "agent", roles: \["admin"\] \}/g, "").replace(
        `    as { role: "viewer", roles: [] }\n`,
        "",
      ),
    );
    expect(f).not.toMatch(/\bprincipal(?:Token)?\s*[=(:]/);
    expect(f).toContain("const claims = process.env.E2E_DEV_CLAIMS;");
  });

  it("under sign-in a block's principal is a minted token, never the dev-stub header", async () => {
    const f = await suite(
      SRC.replace(
        "  deployable d",
        '  auth { enforcement: opt  oidc { issuer: "https://idp.example.com/realms/x"  clientId: "web" } }\n  deployable d',
      ),
    );
    expect(f).toContain("function principalToken(");
    expect(f).toContain(
      "const token = principal !== null ? principalToken(principal) : process.env.E2E_BEARER_TOKEN",
    );
    // The bundled realm's users are tried; `E2E_PRINCIPAL_TOKENS` overrides them.
    expect(f).toContain("no dev-realm user carries those claims");
    expect(f).toContain("E2E_PRINCIPAL_TOKENS");
    expect(f).not.toContain("JSON.stringify(principal) : process.env.E2E_DEV_CLAIMS");
  });
});
