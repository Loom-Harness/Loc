// A generated node app holds only the helpers something in it reads, so a script that calls
// one itself needs the app with each of them (`test/behavioral/whole-helpers.mjs`).  Many of
// these scripts run nightly or behind a label; this names the one that would fail there.

import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { expectReach } from "../_helpers/census-reach.js";

const DIR = new URL("../behavioral/", import.meta.url);

/** What the app itself calls to start, which a script that starts it calls as well. */
const STARTS_THE_APP = new Set([
  "migrate",
  "DATABASES",
  "registerDatabase",
  "registerOidcVerifier",
  "registerUserVerifier",
  "baseLogger",
]);

/** An import from the app, in the source a script bundles:
 *  `import { a } from ${J(join(dir, "platform/store.ts"))};`.  Metrics are never left out. */
const FROM_PLATFORM =
  /^(?:import|export) (type )?(\{[^}]*\}|\* as \w+) from [^;\n]*["/]platform\/(?!obs\/metrics)[\w./-]+"/gm;

/** The helpers `source` imports from an app and does not start it with. */
function helpersOf(source: string): string[] {
  const named = [...source.matchAll(FROM_PLATFORM)].flatMap(([, type, names]) =>
    type
      ? []
      : names!
          .replace(/[{}]/g, "")
          .split(",")
          .map((n) => n.trim())
          .filter((n) => n && !n.startsWith("type ") && !STARTS_THE_APP.has(n.split(" as ")[0]!)),
  );
  return source.includes("${importRepositories(") ? [...named, "importRepositories"] : named;
}

it("a script that calls an app's helpers generates it with every helper", () => {
  const scripts = readdirSync(DIR)
    .filter((f) => f.endsWith(".mjs") && f !== "repositories.mjs")
    .map((name) => ({ name, source: readFileSync(new URL(name, DIR), "utf8") }));
  const calling = scripts.filter(({ source }) => helpersOf(source).length > 0);
  expectReach("scripts that call a helper", calling.length, 9);
  const pruned = calling
    .filter(({ source }) => !/\bawait generateWithHelpers\(/.test(source))
    .map(({ name, source }) => `${name}: ${helpersOf(source).join(", ")}`);
  expect(pruned).toEqual([]);
  // The other way round: a script that only starts the app tests what a user gets.  One
  // that generates both ways starts the CLI's.
  const whole = scripts
    .filter(({ source }) => /\bawait generateWithHelpers\(/.test(source))
    .filter(({ source }) => helpersOf(source).length === 0 && !source.includes("bin/cli.js"))
    .map(({ name }) => name);
  expect(whole).toEqual([]);
});
