// Node api-unit import census (rows 757/758 of the layout ruling): an api
// unit holds the HTTP code of the contexts it exposes, and reaches them only
// through their entry points — the command/query handlers, the dispatch and
// bus, the request/response records and the published ids and events.  A
// repository, an aggregate class, a schema or any other persistence/domain
// internal of a context is out of reach.
//
// Scanned over the GENERATED node tree of every corpus fixture, not over
// emitter source: a context folder is one holding `public.ts`, an api unit is
// any other unit folder beside `host/`.  Each violation is one line of its
// fixture's allowlist file: a new one must be listed, a stale line fails, and
// the lines share one deferral that expires.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";
import { generateSystemFiles } from "../_helpers/generate.js";
import { withPlurals } from "../_helpers/plurals.js";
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
/** A context file an api unit may read.  A `-handler-contract` holds only the
 *  types of a hand-written handler's arguments, which the wrapper in the route
 *  hands it.  A `.wire`, and `record-wires`, hold a context's serializers: the
 *  form in which it lets a value out, and a route that could not import one
 *  would have to reach inside instead.  What a `.wire` itself may import is
 *  the generator's restricted-imports table. */
const ENTRY_POINT =
  /^(public|ids|events|dispatch|bus|value-objects|record-wires)$|\.(handlers|records|workflow|query|wire)$|-handler-contract$/;
/** What an api unit may not import from the host. */
const FORBIDDEN_HOST_FILE = new Set(["schema", "entities", "repository-ports", "read-scopes"]);

/** Today's violations are listed one per line
 *  (`<fixture> <file> <kind> <imported module>`, sorted), in one file per
 *  fixture, `ALLOWLIST_DIR/<fixture>.txt`, so two new fixtures never edit the
 *  same file.  A new violation must be listed, and a listed one that no longer
 *  occurs fails until its line is deleted (and its file, when that was the
 *  last).  `LOOM_UPDATE_ALLOWLIST=1` rewrites the files from the measured set.
 *  The list shares one deferral that expires. */
const PINS = {
  deferred:
    "derived routes still run their bodies inline against the aggregate class and its repository",
  reviewUntil: "2027-04-30",
  blockedBy: "#5377",
};
const ALLOWLIST_DIR = path.resolve(__dirname, "node-api-unit-import-census.allowlist");

const fixtureOf = (line: string): string => line.slice(0, line.indexOf(" "));

/** Every listed line, and the lines filed under another fixture's name. */
function readAllowlist(): { listed: string[]; misfiled: string[] } {
  const listed: string[] = [];
  const misfiled: string[] = [];
  for (const file of readdirSync(ALLOWLIST_DIR).sort()) {
    for (const line of readFileSync(path.join(ALLOWLIST_DIR, file), "utf8").split("\n")) {
      if (!line) continue;
      listed.push(line);
      if (`${fixtureOf(line)}.txt` !== file) misfiled.push(`${file}: ${line}`);
    }
  }
  return { listed, misfiled };
}

function writeAllowlist(violations: readonly string[]): void {
  rmSync(ALLOWLIST_DIR, { recursive: true, force: true });
  mkdirSync(ALLOWLIST_DIR);
  for (const fixture of new Set(violations.map(fixtureOf))) {
    const lines = violations.filter((v) => fixtureOf(v) === fixture);
    writeFileSync(path.join(ALLOWLIST_DIR, `${fixture}.txt`), `${lines.join("\n")}\n`);
  }
}

interface Scan {
  readonly violations: string[];
  readonly apiFiles: number;
  readonly fixtures: number;
}

async function scanCorpus(): Promise<Scan> {
  const violations: string[] = [];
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
      files = await generateSystemFiles(withPlurals(src));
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
        if (kind) violations.push(`${f} ${p} ${kind} ${im[1]}`);
      }
    }
  }
  return { violations: violations.sort(), apiFiles, fixtures };
}

describe("node api-unit import census", () => {
  it("api units reach contexts only through entry points (the allowlist only shrinks)", async () => {
    const { violations, apiFiles, fixtures } = await scanCorpus();
    expectReach("corpus fixtures with an api unit", fixtures, 100);
    expectReach("api-unit files", apiFiles, 200);
    const days = (Date.parse(PINS.reviewUntil) - Date.now()) / 86_400_000;
    expect(days, "the api-unit import allowlist's deferral expired").toBeGreaterThan(0);
    expect(days, "the deferral is parked absurdly far out").toBeLessThan(180);
    if (process.env.LOOM_UPDATE_ALLOWLIST === "1") {
      writeAllowlist(violations);
    }
    const { listed, misfiled } = readAllowlist();
    expect(misfiled, "allowlist lines filed under another fixture's name").toEqual([]);
    const count = (xs: string[]) => {
      const m = new Map<string, number>();
      for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
      return m;
    };
    const have = count(violations);
    const want = count(listed);
    const unlisted = [...have].filter(([k, n]) => n > (want.get(k) ?? 0)).map(([k]) => k);
    const stale = [...want].filter(([k, n]) => n > (have.get(k) ?? 0)).map(([k]) => k);
    expect(
      unlisted,
      "api-unit imports of context internals not in the allowlist — route them through an entry point, or list them",
    ).toEqual([]);
    expect(stale, "allowlist lines that no longer occur — delete them").toEqual([]);
  }, 900_000);
});
