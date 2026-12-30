#!/usr/bin/env node
// Whether a context of namesakes changes what the toolchain says of a model, or the
// code it writes (`test/_helpers/namesake-context.ts`), over every model of the
// directories given: by default the corpus and the example models.
//
//   unhosted   first and last in the system: the same diagnostics, by text, and the
//              same code
//   hosted     first and last in `contexts:`, on both adapters: the same errors, and
//              every generated file parses
//
//   npx tsc -b && node scripts/namesake-sweep.mjs [--diagnostics] [dir…]
//
// `--diagnostics` compares only what is said, for a directory of thousands.
//
// It prints one line per difference and exits 1 when there is one.

import { readdirSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

const ROOT = join(fileURLToPath(import.meta.url), "../..");
/** A model a hosted namesake is refused in, and why that is right. */
const REFUSED = [
  // A timer names its event at system level, where nothing says which of two it is.
  /^error loom\.timer-event-shape: .* each declare an event of that name/,
  // The hosted context reacts to an event no tenant owns, whatever its names are: a
  // delivery parked there has no tenant, and no role to be asked for.
  /^error loom\.tenancy-tenantless-gate: `(read|write) DeadLetter requires [^\n]* a reaction to /,
  // A frozen target holds one declaration of a name.
  /^error loom\.target-frozen-unsupported: .* whose name another one in the same deployable has too/,
  // A page belongs to no context, so a bare name that two hosted ones declare is none.
  /^error loom\.ambiguous-value-object: /,
  /^error loom\.unknown-member: 'currency' is not a member of 'Price'/,
  // A hand-written SQL step belongs to the one module, where there is one.
  /^MigrationSqlScopeError: .* no module affinity in a multi-module system/,
];
const rightly = (said) => said.every((t) => REFUSED.some((known) => known.test(t)));
/** What the unhosted context rightly adds. */
const ADDED = [
  // No resource gives an unhosted context a schema, so two of them share the public one.
  /^error loom\.duplicate-table: /,
];
/** The differences an open issue has, by model and variant. */
const KNOWN = {
  "api-call.ddd unhosted first": "#9040",
  "api-call-auth.ddd unhosted first": "#9040",
  "auth-oidc.ddd unhosted first": "#9040",
  "change-audited.ddd unhosted last": "#9040",
  "exists-cross-context.ddd unhosted first": "#9040",
  "listener-cause.ddd unhosted first": "#9040",
  "scaffold-get-find.ddd unhosted last": "#9040",
  "scaffold-get.ddd unhosted last": "#9040",
  "workflow-entry-gates.ddd unhosted first": "#9040",
};
/** Models whose pages, or whose client of another app, name an aggregate bare: the
 *  same issue. */
const PAGES_FIRST = [
  "01-todo",
  "02-domain",
  "03-projects",
  "04-saas",
  "05-custom",
  "acme",
  "action-showcase",
  "banking-system",
  "cross-deployable-system",
  "dashboard-system",
  "expression-showcase",
  "file-scaffold-system",
  "fulfillment-newest",
  "inheritance-system",
  "inventory-system",
  "mock-system",
  "oidc-auth-system",
  "pokemon-world",
  "provenance-masks-system",
  "provenance-system",
  "quickstart",
  "sales-system",
  "sales-ui",
  "showcase",
  "storefront-dotnet",
  "storefront-system",
  "storybook-shadcn",
  "storybook-shadcn-v4",
  "subform-showcase",
  "svelte-shop",
  "vue-showcase",
];
const PAGES_LAST = [
  "01-todo",
  "02-domain",
  "03-projects",
  "04-saas",
  "05-custom",
  "acme",
  "acme-order-explicit",
  "action-showcase",
  "banking-system",
  "file-scaffold-system",
  "file-upload-system",
  "inheritance-system",
  "inventory-system",
  "mock-system",
  "oidc-auth-system",
  "pokemon-world",
  "provenance-masks-system",
  "provenance-system",
  "quickstart",
  "sales-system",
  "sales-ui",
  "showcase",
  "storefront-dotnet",
  "storefront-system",
  "storybook-shadcn",
  "storybook-shadcn-v4",
  "subform-showcase",
  "vue-showcase",
];
for (const m of PAGES_FIRST) KNOWN[`${m}.ddd unhosted first`] = "#9040";
for (const m of PAGES_LAST) KNOWN[`${m}.ddd unhosted last`] = "#9040";
const DIRS = ["test/fixtures/corpus", "examples", "web/src/examples", "journey"];

if (isMainThread) {
  const flag = "--diagnostics";
  const given = process.argv.slice(2).filter((a) => a !== flag);
  const dirs = given.length > 0 ? given : DIRS.map((d) => join(ROOT, d));
  const options = { onlyDiagnostics: process.argv.includes(flag) };
  const models = dirs.flatMap((d) =>
    readdirSync(d)
      .filter((f) => f.endsWith(".ddd"))
      .map((f) => join(d, f)),
  );
  const counts = {};
  let found = 0;
  const known = new Set();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
      const worker = new Worker(new URL(import.meta.url), { workerData: options });
      await new Promise((resolve, reject) => {
        const more = () => {
          if (next < models.length) worker.postMessage(models[next++]);
          else worker.terminate().then(resolve);
        };
        worker.on("error", reject);
        worker.on("message", (results) => {
          for (const { model, variant, answer, detail } of results) {
            const issue = detail && KNOWN[`${basename(model)} ${variant}`];
            if (issue) known.add(`${basename(model)} ${variant}`);
            const said = `${variant}: ${answer}${issue ? `, ${issue}` : ""}`;
            counts[said] = (counts[said] ?? 0) + 1;
            if (!detail || issue) continue;
            found++;
            console.log(`${basename(model)} [${variant}] ${answer}: ${detail}`);
          }
          more();
        });
        more();
      });
    }),
  );
  const swept = new Set(models.map((m) => basename(m)));
  for (const key of Object.keys(KNOWN)) {
    if (known.has(key) || !swept.has(key.split(" ")[0])) continue;
    found++;
    console.log(`${key}: no difference any more; take it off KNOWN`);
  }
  console.log(models.length, "models", counts);
  process.exit(found > 0 ? 1 : 0);
}

const out = (p) => import(join(ROOT, "out", p));
const { contextNames, plainDiagnostic, withHostedNamesakes, withNamesakeContext } = await import(
  join(ROOT, "test/_helpers/namesake-context.ts")
);
const { EmptyFileSystem, URI } = await import("langium");
const { createDddServices } = await out("language/ddd-module.js");
const { enrichLoomModel } = await out("ir/enrich/enrichments.js");
const { lowerModel } = await out("ir/lower/lower.js");
const { validateLoomModel } = await out("ir/validate/validate.js");
const { generateSystems, withHatchStubs } = await out("system/index.js");
const { scanLanguageVersion } = await out("language/language-version.js");
const { LANGUAGE_VERSION } = await out("util/toolchain-version.js");
const { default: ts } = await import("typescript");

const { shared: services } = createDddServices(EmptyFileSystem);
let documents = 0;
const { onlyDiagnostics } = workerData;

/** What the toolchain says of `source` apart from the context of namesakes, whether
 *  it refuses it, and its code. */
async function read(source, contexts) {
  const text = scanLanguageVersion(source) ? source : `version ${LANGUAGE_VERSION}; ${source}`;
  const uri = URI.parse(`file:///${documents++}.ddd`);
  const doc = services.workspace.LangiumDocumentFactory.fromString(text, uri);
  services.workspace.LangiumDocuments.addDocument(doc);
  await services.workspace.DocumentBuilder.build([doc], { validation: true });
  const from = text.search(/^ *subdomain Zsub/m);
  const to =
    from +
    text
      .slice(from)
      .search(/\n(?= *(subdomain|context|api|ui|storage|test|role|resource|deployable)\b)/);
  const own = (d) => {
    const at = doc.textDocument.offsetAt(d.range.start);
    return at < from || at > to;
  };
  const said = (doc.diagnostics ?? []).filter(own).map((d) => ({
    severity: d.severity === 1 ? "error" : "warning",
    code: d.data?.code ?? d.code,
    message: d.message,
  }));
  const model = doc.parseResult.value;
  if (!said.some((d) => d.severity === "error"))
    said.push(
      ...validateLoomModel(enrichLoomModel(lowerModel(model))).filter(
        (d) => !/^Zaa\b/.test(d.source ?? ""),
      ),
    );
  const refused = said.some((d) => d.severity === "error");
  const files = refused || onlyDiagnostics ? new Map() : withHatchStubs(generateSystems(model));
  await services.workspace.DocumentBuilder.update([], [uri]);
  const texts = (severity) =>
    said
      .filter((d) => severity === undefined || d.severity === severity)
      .map((d) => plainDiagnostic(d, contexts));
  return { said: texts(), errors: texts("error"), refused, code: appCode(files) };
}

/** The code of every deployable, without offsets into the source. */
const appCode = (files) =>
  new Map(
    [...files]
      .filter(
        ([f]) => /\.(ts|tsx|sql|json)$/.test(f) && !/(^|\/)(docs|contracts|migrations)\//.test(f),
      )
      .map(([f, text]) => [f, text.replace(/([A-Za-z.]+:)\d+/g, "$1N")]),
  );

/** What differs between the lists, or undefined. */
function difference(before, after) {
  const gone = before.filter((x) => !after.includes(x));
  const added = after.filter((x) => !before.includes(x) && !ADDED.some((known) => known.test(x)));
  if (gone.length + added.length === 0) return undefined;
  return [...gone.map((x) => `GONE ${x}`), ...added.map((x) => `NEW ${x}`)]
    .map((x) => x.slice(0, 260))
    .join("\n    ");
}

function unparsed(files) {
  for (const [f, text] of files) {
    if (!/\.tsx?$/.test(f)) continue;
    const [bad] = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, false).parseDiagnostics;
    if (bad)
      return `${f}: ${ts.flattenDiagnosticMessageText(bad.messageText, " ")} at ${JSON.stringify(text.slice(bad.start - 30, bad.start + 30))}`;
  }
}

/** `read`, or what it threw. */
const tried = (source, contexts) =>
  read(source, contexts).catch((e) => ({ threw: String(e?.stack ?? e).slice(0, 400) }));

async function sweep(file) {
  const raw = readFileSync(file, "utf8");
  const plain = raw.replaceAll("__PLATFORM__", "node");
  if (!/^ *subdomain \w+ *\{/m.test(plain)) return [];
  const results = [];
  const say = (variant, answer, detail) => results.push({ model: file, variant, answer, detail });
  const contexts = [...contextNames(plain), "Zaa"];
  const app = await read(plain, contexts);
  for (const at of ["first", "last"]) {
    const variant = `unhosted ${at}`;
    const beside = await tried(withNamesakeContext(plain, at), contexts);
    if (beside.threw) {
      say(variant, "threw", beside.threw);
      continue;
    }
    const other = difference(app.said, beside.said);
    say(variant, other ? "other diagnostics" : "same diagnostics", other);
    if (onlyDiagnostics || app.refused || beside.refused) continue;
    const files = [...app.code].filter(([f, t]) => beside.code.get(f) !== t).map(([f]) => f);
    say(
      variant,
      files.length ? "other code" : "same code",
      files.slice(0, 5).join(" ") || undefined,
    );
  }
  if (onlyDiagnostics || app.refused || !/platform:\s*(node|__PLATFORM__)/.test(raw))
    return results;
  for (const persistence of ["drizzle", "mikroorm"]) {
    const on = plain.replace(
      /platform:\s*node\b(?!\s*\{|@)/g,
      `platform: node { persistence: ${persistence} }`,
    );
    if ((await read(on, contexts)).refused) continue;
    for (const at of ["first", "last"]) {
      const model = withHostedNamesakes(on, at);
      if (model === undefined) continue;
      const variant = `hosted ${at} ${persistence}`;
      const beside = await tried(model, contexts);
      if (beside.threw) {
        if (rightly([beside.threw])) say(variant, "refused, rightly");
        else say(variant, "threw", beside.threw);
        continue;
      }
      if (beside.refused) {
        if (rightly(beside.errors)) {
          say(variant, "refused, rightly");
          continue;
        }
        say(variant, "refused", beside.errors.map((t) => t.slice(0, 200)).join("\n    "));
        continue;
      }
      const bad = unparsed(beside.code);
      say(variant, bad ? "does not parse" : "parses", bad);
    }
  }
  return results;
}

parentPort.on("message", async (file) => {
  try {
    parentPort.postMessage(await sweep(file));
  } catch (e) {
    const detail = String(e?.stack ?? e).slice(0, 400);
    parentPort.postMessage([{ model: file, variant: "sweep", answer: "threw", detail }]);
  }
});
