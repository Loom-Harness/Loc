// The operating-tenant switch gate (`currentTenant`) — the EMITTED half,
// per backend.
//
// The accessor re-roots the tenant write stamp onto a caller-submitted value, so
// it is only safe where every backend emits the fail-closed gate.  This pins, on
// every backend the `current-tenant` fixture generates on (node; the frozen
// backends refuse its access record), that a system reading `currentTenant`:
//
//   - reads the request header in the auth layer, BEFORE any handler;
//   - admits the caller's own home-tenant id by an equality check against the
//     tenancy claim, with no path prefix (D-TENANCY-FLAT) — any other tenant goes
//     to the registry's read scope (proven on a booted app, not here);
//   - refuses anything else with a 403 and logs the catalog event
//     `tenant_context_denied`, with a distinct reason when the caller has no
//     home tenant at all;
//   - stamps / reads the operating tenant through the principal member the
//     lowering targets (`operatingTenant` in each backend's casing);
//
// and that a system without tenancy emits NO trace of the gate — the header is
// never consulted.  (Under `tenancy by`, every `tenantOwned` floor reads the
// operating tenant, so the gate is emitted.)  The runtime proof on a booted app per backend is
// `test/e2e/tenancy-tenant-context*.test.ts`.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LogEvents } from "../../src/generator/_obs/log-events.js";
import { CURRENT_TENANT_HEADER } from "../../src/util/principal.js";
import { generateSystemFilesPyRoles as generateSystemFiles } from "../_helpers/generate.js";
import { PLATFORM_CLAUSE, platformSource } from "../fixtures/corpus/backends.js";
import { corpusFeature } from "../fixtures/corpus/manifest.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name: string): string =>
  fs.readFileSync(path.resolve(here, `../fixtures/corpus/${name}.ddd`), "utf8");
const ORG_CONTEXT = read("org-context");
const NO_TENANCY = read("auth-simple");

const EVENT = LogEvents.tenantContextDenied.event;

/** The platforms the `current-tenant` fixture generates on.  It declares an
 *  `accessRecord`, which the frozen backends refuse (their listed difference,
 *  `frozenRefused` in the sidecar), so their fixture arms do not run. */
const ON_ROW = new Set(
  (corpusFeature("org-context")?.backends ?? []).map((b) => PLATFORM_CLAUSE[b]),
);

interface BackendExpectation {
  platform: string;
  /** The auth-layer file that hosts the gate. */
  gateFile: RegExp;
  /** The principal member the operating tenant is read through. */
  member: string;
  /** Where the stamp reads it. */
  stampFile: RegExp;
  /** The id-equality spelling that admits (or, negated, refuses) a switch. */
  equality: string;
}

const BACKENDS: BackendExpectation[] = [
  {
    platform: "node",
    gateFile: /auth\/middleware\.ts$/,
    member: "currentUser.operatingTenant",
    stampFile: /platform\/audit-stamp\.ts$/,
    equality: "if (requested === homeTenant) return requested;",
  },
  {
    platform: "dotnet",
    gateFile: /Auth\/UserMiddleware\.cs$/,
    member: "OperatingTenant",
    stampFile: /AuditableInterceptor\.cs$/,
    equality: "requestedTenantContext != homeTenant",
  },
  {
    platform: "java",
    gateFile: /\/UserFilter\.java$/,
    member: "currentUser.operatingTenant()",
    stampFile: /\/Account\.java$/,
    equality: "!requestedTenantContext.equals(homeTenant)",
  },
  {
    platform: "python",
    gateFile: /app\/auth\/middleware\.py$/,
    member: "current_user.operating_tenant",
    stampFile: /app\/domain\/account\.py$/,
    equality: "requested_tenant_context != home_org",
  },
  {
    platform: "elixir",
    gateFile: /_web\/platform\/auth\.ex$/,
    member: "current_user.operating_tenant",
    stampFile: /account_repository\.ex$/,
    equality: "requested == home ->",
  },
];

function pick(files: Map<string, string>, re: RegExp): string {
  const hits = [...files.entries()].filter(([k]) => re.test(k));
  expect(
    hits.map(([k]) => k),
    `exactly one file should match ${re}`,
  ).toHaveLength(1);
  return hits[0]![1];
}

describe("currentTenant switch gate — emitted on every backend", () => {
  for (const b of BACKENDS) {
    describe(b.platform, () => {
      it.skipIf(!ON_ROW.has(b.platform))(
        "the auth layer reads the header and admits only the home org, refusing with a logged 403",
        async () => {
          const files = await generateSystemFiles(
            ORG_CONTEXT.replace("__PLATFORM__", platformSource(b.platform)),
          );
          const gate = pick(files, b.gateFile);
          expect(gate).toContain(`"${CURRENT_TENANT_HEADER}"`);
          expect(gate).toContain(b.equality);
          expect(gate).toContain(EVENT);
          expect(gate).toMatch(/403/);
          // Fail-closed on a principal with no home tenant — the `no_principal_scope`
          // arm must exist, not just the foreign-tenant one.
          expect(gate).toContain("no_principal_scope");
          expect(gate).toContain("outside_scope");
          // The gate compares ids: no tenant path is resolved or prefix-matched
          // (visibility is flat: D-TENANCY-FLAT).
          expect(gate).not.toMatch(/org_?path/i);
        },
      );

      it.skipIf(!ON_ROW.has(b.platform))("the tenant stamp reads the operating org", async () => {
        const files = await generateSystemFiles(
          ORG_CONTEXT.replace("__PLATFORM__", platformSource(b.platform)),
        );
        expect(pick(files, b.stampFile)).toContain(b.member);
      });

      it("a system without tenancy emits no gate", async () => {
        const files = await generateSystemFiles(
          NO_TENANCY.replace("__PLATFORM__", platformSource(b.platform)),
        );
        for (const [p, content] of files) {
          expect(content.includes(CURRENT_TENANT_HEADER), `${p} mentions the header`).toBe(false);
          expect(content.includes(EVENT), `${p} logs the deny event`).toBe(false);
        }
      });
    });
  }
});
