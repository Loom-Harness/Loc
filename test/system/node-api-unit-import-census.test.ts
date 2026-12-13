// Node api-unit import census (rows 757/758 of the layout ruling): an api
// unit holds the HTTP code of the contexts it exposes, and reaches them only
// through their entry points — the command/query handlers, the dispatch and
// bus, the request/response records and the published ids and events.  A
// repository, an aggregate class, a schema or any other persistence/domain
// internal of a context is out of reach.
//
// Scanned over the GENERATED node tree of every corpus fixture, not over
// emitter source: a context folder is one holding `public.ts`, an api unit is
// any other unit folder beside `host/`.  Each forbidden kind has a CEILING in
// `PINS`: it may only fall, a pin above the measured count fails until it is
// lowered, and the pins share one deferral that expires.

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const CORPUS = path.resolve(__dirname, "../fixtures/corpus");
const SHARED_UNITS = new Set(["host", "platform", "kernel", "migrations"]);

/** What an api unit may not import from a context folder, by file name. */
const FORBIDDEN_CONTEXT_FILE: readonly [kind: string, test: RegExp][] = [
  ["repository", /^[A-Za-z0-9]+\.repository$/],
  ["repository-ports", /^repository-ports$/],
  ["schema", /^schema$/],
  ["entities", /^entities$/],
  ["read-scopes", /^read-scopes$/],
  ["services", /^services$/],
  ["handler-impl", /-handler-impl$/],
  ["aggregate", /^[A-Za-z0-9]+(\.base|\.extern)?$/],
];
/** A context file an api unit may read. */
const ENTRY_POINT =
  /^(public|ids|events|dispatch|bus|value-objects)$|\.(handlers|records|workflow|query)$/;
/** What an api unit may not import from the host. */
const FORBIDDEN_HOST_FILE = new Set(["schema", "entities", "repository-ports", "read-scopes"]);

/** Ceilings of today's violations; they only fall.  Each of `aggregate`,
 *  `repository` and `host-schema` rose by one for the `webhook-binding` corpus
 *  fixture's derived `Delivery` routes (a reviewed raise; they fall with the
 *  rest when derived routes stop running against the aggregate class).  The
 *  `document-update-stamp` fixture's derived `Page` routes raised `aggregate` and `repository`
 *  by one more (a reviewed raise, same cause); the `handler-payload-array-param`
 *  fixture's derived `Note` routes raised `aggregate`, `repository` and `host-schema` by one each. */
const PINS = {
  deferred:
    "derived routes still run their bodies inline against the aggregate class and its repository",
  reviewUntil: "2027-04-30",
  blockedBy: "#5377",
  max: { aggregate: 484, repository: 592, "host-schema": 110, "handler-impl": 5 } as Readonly<
    Record<string, number>
  >,
};

interface Scan {
  readonly counts: Record<string, number>;
  readonly apiFiles: number;
  readonly fixtures: number;
}

async function scanCorpus(): Promise<Scan> {
  const counts: Record<string, number> = {};
  let apiFiles = 0;
  let fixtures = 0;
  for (const f of readdirSync(CORPUS)
    .filter((x) => x.endsWith(".ddd"))
    .sort()) {
    const src = readFileSync(path.join(CORPUS, f), "utf8").replaceAll(
      "__PLATFORM__",
      platformSource("node"),
    );
    let files: Map<string, string>;
    try {
      files = await generateSystemFiles(src);
    } catch {
      continue;
    }
    const contexts = new Set<string>();
    for (const p of files.keys()) {
      const m = /^([^/]+\/[^/]+)\/public\.ts$/.exec(p);
      if (m) contexts.add(m[1]!);
    }
    if (contexts.size === 0) continue;
    fixtures++;
    for (const [p, content] of files) {
      const m = /^([^/]+)\/([^/]+)\/[^/]+\.ts$/.exec(p);
      if (!m || SHARED_UNITS.has(m[2]!) || contexts.has(`${m[1]}/${m[2]}`)) continue;
      apiFiles++;
      for (const im of content.matchAll(/from "\.\.\/([^"]+)"/g)) {
        const [unit, ...rest] = im[1]!.split("/");
        const file = rest.join("/");
        let kind: string | undefined;
        if (contexts.has(`${m[1]}/${unit}`)) {
          if (!ENTRY_POINT.test(file))
            kind = FORBIDDEN_CONTEXT_FILE.find(([, t]) => t.test(file))?.[0] ?? "other";
        } else if (unit === "host" && FORBIDDEN_HOST_FILE.has(file)) {
          kind = `host-${file}`;
        }
        if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
      }
    }
  }
  return { counts, apiFiles, fixtures };
}

describe("node api-unit import census", () => {
  it("api units reach contexts only through entry points (ceilings only fall)", async () => {
    const { counts, apiFiles, fixtures } = await scanCorpus();
    expectReach("corpus fixtures with an api unit", fixtures, 100);
    expectReach("api-unit files", apiFiles, 200);
    const days = (Date.parse(PINS.reviewUntil) - Date.now()) / 86_400_000;
    expect(days, "the api-unit import pins' deferral expired").toBeGreaterThan(0);
    expect(days, "the deferral is parked absurdly far out").toBeLessThan(180);
    for (const [kind, n] of Object.entries(counts)) {
      expect(
        n,
        `api units import ${n} '${kind}' modules, ceiling ${PINS.max[kind] ?? 0}`,
      ).toBeLessThanOrEqual(PINS.max[kind] ?? 0);
    }
    for (const [kind, max] of Object.entries(PINS.max)) {
      expect(counts[kind] ?? 0, `pin '${kind}' is above the measured count — lower it`).toBe(max);
    }
  }, 900_000);
});
