import { describe, expect, it } from "vitest";
import {
  bootEntryFor,
  makeEntryStdin,
  schemaEntryFor,
  schemaPathFor,
} from "../../web/src/bundle/plugin.js";
import { postProcessNpmBundle } from "../../web/src/engine/npm/postprocess.js";
import { generateSystemFiles } from "../_helpers/index.js";
import { mockSystem } from "../_helpers/mock-system.js";

// The playground's synthesised bundle entry and its npm post-processing.

const HONO_ENTRY = "d/host/app.ts";
/** A `mock` deployable keeps the flat layout: its app factory is `http/index.ts`. */
const MOCK_ENTRY = "d/http/index.ts";

describe("makeEntryStdin", () => {
  it("exports the app factory, the schema and the database driver", () => {
    expect(makeEntryStdin(HONO_ENTRY, schemaPathFor(HONO_ENTRY))).toBe(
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
    expect(makeEntryStdin(MOCK_ENTRY, undefined, "d/boot.ts")).toBe(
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

describe("a system that signs its callers in", () => {
  const SYSTEM = `
system Helpdesk {
  user { id: string role: string }
  auth { provider: keycloak  enforcement: opt }
  subdomain Support {
    context Tickets has handlers {
      aggregate Ticket is optimisticallyConcurrent, has crud { subject: string }
    }
  }
  storage primary { type: postgres }
  resource st { for: Tickets, kind: state, use: primary }
  api SApi has routes(of: Support)
  deployable d { platform: node contexts: [Tickets] serves: SApi dataSources: [st] port: 4000 auth: required }
}`;

  it("boots through the start-up sequence that registers its verifier", async () => {
    const files = await generateSystemFiles(SYSTEM);
    const vfs = new Map([...files].map(([p, c]) => [`/${p}`, c]));
    const boot = bootEntryFor(vfs, HONO_ENTRY);
    expect(boot).toBe("d/host/boot.ts");
    expect(makeEntryStdin(HONO_ENTRY, schemaPathFor(HONO_ENTRY), boot)).toContain(
      'export { bootApp } from "./d/host/boot.ts";',
    );
    expect(files.get("d/host/boot.ts")).toMatch(/\n\s+registerOidcVerifier\(\);/);
  });
});
