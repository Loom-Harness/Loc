// Platform-path census: every address the generated runtime answers itself is in
// the one table (`src/util/platform-paths.ts`).
//
// `entry-surface-census.test.ts` proves every route a backend mounts is an entry
// of the plan.  This one ties the plan to the table, so a platform route added
// to a backend cannot stay out of the check that keeps modelled routes off it,
// and ties each frozen backend's emitted sign-in-free list to the table too.

import { describe, expect, it } from "vitest";
import { entrySurface } from "../../src/ir/plan/entry-surface.js";
import { deployableView } from "../../src/ir/util/tenancy-view.js";
import { API_BASE_PATH } from "../../src/util/api-base.js";
import {
  HANDSHAKE_PATHS,
  isNamedBesideApi,
  OPERATIONS_PATHS,
  RESERVED_API_SEGMENTS,
  reservedAddressOf,
  SIGN_IN_FREE_PATHS,
} from "../../src/util/platform-paths.js";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { buildLoomModel } from "../_helpers/ir.js";
import { corpusSourceFor } from "../fixtures/corpus/harness.js";

/** Fixtures that between them serve every kind of platform route. */
const WITNESSES = ["auth-oidc", "file-download", "acronym-names"];

const infrastructure = async (): Promise<{ kind: string; method: string; path: string }[]> => {
  const out: { kind: string; method: string; path: string }[] = [];
  for (const name of WITNESSES) {
    const model = await buildLoomModel(corpusSourceFor(name, "node"));
    for (const declared of model.systems) {
      for (const deployable of declared.deployables) {
        const sys = deployableView(declared, deployable);
        const all = sys.subdomains.flatMap((s) => s.contexts);
        const contexts = all.filter((c) => deployable.contextNames.includes(c.name));
        for (const e of entrySurface({ deployable, contexts, sys }).entries)
          if (e.role === "infrastructure" && e.trigger.via === "http" && !e.trigger.subtree)
            out.push({ kind: e.kind, method: e.trigger.method, path: e.trigger.path });
      }
    }
  }
  return out;
};

describe("platform-path census", () => {
  it("the table holds every platform route the plan lists", async () => {
    const entries = await infrastructure();
    const atRoot = new Set<string>(Object.values(OPERATIONS_PATHS));
    expectReach("platform routes", entries.length, 20);
    const missing = entries.filter(({ path }) =>
      path.startsWith(`${API_BASE_PATH}/`)
        ? !RESERVED_API_SEGMENTS.includes(path.split("/")[2]!)
        : !atRoot.has(path) && !path.startsWith("/__test/"),
    );
    expect(missing).toEqual([]);
    // …and each one beside the api's base is a name no modelled route takes.
    for (const { method, path } of entries.filter((e) => !e.path.startsWith(`${API_BASE_PATH}/`)))
      expect(isNamedBesideApi({ method, path }), `${method} ${path}`).toBe(true);
    // The witnesses reach each family the table reserves.
    const reached = new Set(
      entries
        .filter((e) => e.path.startsWith(`${API_BASE_PATH}/`))
        .map((e) => e.path.split("/")[2]),
    );
    expect([...reached].sort()).toEqual(["auth", "files", "realtime"]);
  });

  // The backends match their list by string prefix, the check by whole segment.
  // The two agree on every address a modelled route can have.
  it.each([
    ...SIGN_IN_FREE_PATHS,
    ...Object.values(HANDSHAKE_PATHS),
  ])("no modelled route extends %s", (listed) => {
    for (const address of [listed, `${listed}x`, `${listed}-x`, `${listed}/x`]) {
      if (address.startsWith(`${API_BASE_PATH}/`))
        expect(reservedAddressOf(address.slice(API_BASE_PATH.length)), address).toBeDefined();
      // Every modelled route is served under the api base, so an entry outside
      // it is out of reach unless it is a prefix of the base itself.
      else expect(`${API_BASE_PATH}/`.startsWith(listed), address).toBe(false);
    }
  });

  // Absence is the claim (the list holds nothing the table does not), which no
  // booted leg can observe.
  it.each([
    ["dotnet", "dotnet", /BypassPrefixes = new\[\]\s*\{([\s\S]*?)\};/],
    ["java", "java", /BYPASS_PREFIXES = \{([\s\S]*?)\};/],
    ["python", "python", /BYPASS_PREFIXES = \(([\s\S]*?)\)\n/],
  ] as const)("%s's sign-in-free list is the table", async (_, backend, list) => {
    const files = await generateSystemFiles(corpusSourceFor("auth-oidc", backend));
    const found = [...files.values()].map((t) => list.exec(t)?.[1]).filter((t) => t !== undefined);
    expect(found).toHaveLength(1);
    const paths = [...found[0]!.replace(/^\s*\/\/.*$/gm, "").matchAll(/"([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(paths).toEqual([...SIGN_IN_FREE_PATHS, ...Object.values(HANDSHAKE_PATHS)]);
  });

  it("elixir's sign-in-free paths are the table's", async () => {
    const files = await generateSystemFiles(corpusSourceFor("auth-oidc", "vanilla"));
    const paths = [...files.values()].flatMap((t) =>
      [...t.matchAll(/defp bypass_path\?\("([^"]+)"\), do: true/g)].map((m) => m[1]!),
    );
    expect(paths.sort()).toEqual(
      [
        OPERATIONS_PATHS.health,
        OPERATIONS_PATHS.ready,
        OPERATIONS_PATHS.openapi,
        ...Object.values(HANDSHAKE_PATHS),
      ].sort(),
    );
  });
});
