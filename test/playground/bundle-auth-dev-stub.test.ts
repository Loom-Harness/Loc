import { describe, expect, it } from "vitest";
import {
  bootEntryFor,
  devStubEntryFor,
  makeEntryStdin,
  schemaEntryFor,
  schemaPathFor,
} from "../../web/src/bundle/plugin.js";
import { postProcessNpmBundle } from "../../web/src/engine/npm/postprocess.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { mockSystem } from "../_helpers/mock-system.js";

// ---------------------------------------------------------------------------
// The playground's synthesised bundle entry registers the emitted DEV-STUB
// verifier (#2571).
//
// The preview boots a generated backend through `createApp` (host/app.ts),
// NOT through the generated `host/index.ts` — that is what keeps one drizzle
// instance in play. But `createApp` calls `assertUserVerifierRegistered()` on
// an `auth: required` deployable, and only `host/index.ts` registers one. So every
// `auth: required` system died at boot with
//
//   createApp failed: No user verifier is registered.
//
// while the Auth panel advertised the opposite by sending `x-dev-claims`
// on every request. Nothing caught it because the one playground example with
// `auth: required` targets `platform: dotnet` — files-only, never booted.
//
// The registration rides the entry (module-evaluation order puts it before the
// worker's `createApp` call), keyed off the emitted `platform/auth/dev-stub.ts` that
// #2561 split out for exactly this reason.
// ---------------------------------------------------------------------------

const HONO_ENTRY = "d/host/app.ts";
/** A `mock` deployable keeps the flat layout: its app factory is `http/index.ts`. */
const MOCK_ENTRY = "d/http/index.ts";

/** The emitted file map as the engine builds it: keys are ABSOLUTE
 *  (`"/" + path`), which is the half that makes the lookup subtle. */
function vfs(paths: string[]): Map<string, string> {
  return new Map(paths.map((p) => [`/${p}`, ""]));
}

const AUTH_FILES = [
  "d/host/app.ts",
  "d/host/schema.ts",
  "d/platform/auth/verifier.ts",
  "d/platform/auth/middleware.ts",
  "d/platform/auth/dev-stub.ts",
];

describe("devStubEntryFor", () => {
  it("finds the dev stub beside the deployable's http entry", () => {
    expect(devStubEntryFor(vfs(AUTH_FILES), HONO_ENTRY)).toBe("d/platform/auth/dev-stub.ts");
  });

  // The bug this helper exists to prevent: the virtual fs is keyed by absolute
  // path while the entry path is relative, so a lookup that forgets the `/`
  // answers "absent" for a file that is present — and the registration silently
  // never happens, which looks exactly like the fix working.
  it("resolves against the ABSOLUTE vfs keys, not the relative entry path", () => {
    const relativeKeyed = new Map(AUTH_FILES.map((p) => [p, ""]));
    expect(devStubEntryFor(vfs(AUTH_FILES), HONO_ENTRY)).toBeDefined();
    expect(devStubEntryFor(relativeKeyed, HONO_ENTRY)).toBeUndefined();
  });

  it("is undefined for an auth-less deployable", () => {
    expect(devStubEntryFor(vfs(["d/host/app.ts", "d/host/schema.ts"]), HONO_ENTRY)).toBeUndefined();
  });

  // An `auth { oidc }` deployable emits the dev stub beside `auth/oidc.ts`: its
  // verifier validates against the IdP's JWKS, and no IdP is reachable from the
  // preview worker, so the preview registers the stub instead.
  it("finds the dev stub of an OIDC deployable too", () => {
    const oidc = vfs([
      "d/host/app.ts",
      "d/host/schema.ts",
      "d/platform/auth/verifier.ts",
      "d/platform/auth/oidc.ts",
      "d/platform/auth/dev-stub.ts",
    ]);
    expect(devStubEntryFor(oidc, HONO_ENTRY)).toBe("d/platform/auth/dev-stub.ts");
  });
});

describe("makeEntryStdin", () => {
  it("registers the dev stub BEFORE createApp can be reached", () => {
    const entry = makeEntryStdin(
      HONO_ENTRY,
      schemaPathFor(HONO_ENTRY),
      "d/platform/auth/dev-stub.ts",
    );
    expect(entry).toContain(
      'import { registerDevStubVerifier } from "./d/platform/auth/dev-stub.ts";',
    );
    expect(entry).toContain("registerDevStubVerifier(true);");
    // Order is the whole point: the call is top-level, so it runs at module
    // evaluation — before the worker calls the exported `createApp`.
    expect(entry.indexOf("registerDevStubVerifier(true);")).toBeLessThan(
      entry.indexOf("export { createApp }"),
    );
  });

  it("is byte-identical to the pre-auth entry when there is no dev stub", () => {
    expect(makeEntryStdin(HONO_ENTRY, schemaPathFor(HONO_ENTRY), undefined)).toBe(
      [
        'export { createApp } from "./d/host/app.ts";',
        'export * as schema from "./d/host/schema.ts";',
        'export { drizzle } from "drizzle-orm/pglite";',
        'export { PGlite } from "@electric-sql/pglite";',
        'export { is, Table } from "drizzle-orm";',
        'export { getTableConfig } from "drizzle-orm/pg-core";',
        "",
      ].join("\n"),
    );
  });
});

// A backend with no database layer (a `mock` deployable): no `db/schema.ts`,
// so its entry re-exports neither the schema nor drizzle/PGlite, which its
// project does not install.
describe("the entry of a backend with no database layer", () => {
  it("omits the schema and the drizzle/PGlite re-exports", () => {
    expect(makeEntryStdin(MOCK_ENTRY, undefined, undefined, "d/boot.ts")).toBe(
      [
        'export { bootApp } from "./d/boot.ts";',
        'export { createApp } from "./d/http/index.ts";',
        "",
      ].join("\n"),
    );
  });

  it("is what a generated mock deployable gets", async () => {
    const files = await generateSystemFiles(mockSystem("mock"));
    const vfs = new Map([...files].map(([p, c]) => [`/${p}`, c]));
    expect(schemaEntryFor(vfs, "api/http/index.ts")).toBeUndefined();
    const node = await generateSystemFiles(mockSystem("node"));
    const nodeVfs = new Map([...node].map(([p, c]) => [`/${p}`, c]));
    expect(schemaEntryFor(nodeVfs, "api/host/app.ts")).toBe("api/host/schema.ts");
  });
});

describe("postProcessNpmBundle", () => {
  it("prepares a bundle with no PGlite: the shims, and no PGlite assertion", () => {
    const out = postProcessNpmBundle("export const x = 1;", { pglite: false });
    expect(out.endsWith("export const x = 1;")).toBe(true);
    expect(out).toContain("globalThis.setImmediate");
  });

  it("still refuses a database bundle whose PGlite shape it does not know", () => {
    expect(() => postProcessNpmBundle("export const x = 1;")).toThrow(/import\.meta\.url/);
  });
});

// The chain end to end on a real generated tree: an `auth { oidc }` system's
// Hono deployable carries a dev stub the preview entry finds and registers.
// Without it the preview cannot boot such a system at all (`createApp` asserts
// a verifier is registered), and the user is told to stand up a real IdP.
describe("an auth { oidc } system in the preview", () => {
  const OIDC_SYSTEM = `
system Helpdesk {
  user { id: string role: string }
  auth { enforcement: opt  provider: auth0  oidc { issuer: "https://helpdesk.eu.auth0.com/"  clientId: env("OIDC_CLIENT_ID") } }
  subdomain Support {
    context Tickets with scaffoldHandlers {
      aggregate Ticket with crudish { subject: string }
      repository Tickets for Ticket { }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SApi with scaffoldApi(of: Support)
  deployable d { platform: node contexts: [Tickets] serves: SApi dataSources: [st] port: 4000 auth: required }
}`;

  // The generated `host/boot.ts` owns the registration: the preview boots through
  // `bootApp(db, { verifier: "dev-stub", … })`, so the entry exports it and
  // registers nothing itself (a second registration would race the first).
  it("boots through bootApp, which takes the dev stub on request", async () => {
    const files = await generateSystemFiles(OIDC_SYSTEM);
    expect(files.has("d/platform/auth/oidc.ts"), "the generated app still verifies OIDC").toBe(
      true,
    );
    const vfsFiles = new Map([...files].map(([p, c]) => [`/${p}`, c]));
    const stub = devStubEntryFor(vfsFiles, HONO_ENTRY);
    const boot = bootEntryFor(vfsFiles, HONO_ENTRY);
    expect(stub).toBe("d/platform/auth/dev-stub.ts");
    expect(boot).toBe("d/host/boot.ts");
    const entry = makeEntryStdin(HONO_ENTRY, schemaPathFor(HONO_ENTRY), stub, boot);
    expect(entry).toContain('export { bootApp } from "./d/host/boot.ts";');
    expect(entry).not.toContain("registerDevStubVerifier(true);");
    const bootTs = files.get("d/host/boot.ts") ?? "";
    expect(bootTs).toMatch(
      /if \(opts\.verifier === "dev-stub"\) \{\n\s+registerDevStubVerifier\(true\);[\s\S]*\} else \{\n\s+registerOidcVerifier\(\);/,
    );
  });
});
