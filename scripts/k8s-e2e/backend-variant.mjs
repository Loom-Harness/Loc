// The k8s-e2e matrix names its backend by workload (`hono-api`, `dotnet-api`,
// `python-api`, `java-api`, `phoenix-api`).  A context belongs to exactly one
// deployable, so a smoke model carries ONE backend deployable, `api`; this
// writes the model re-targeted at the cell's backend, its deployable renamed so
// the generated workload carries the name the matrix asks for.
//
//   node scripts/k8s-e2e/backend-variant.mjs <in.ddd> <workload> <out.ddd>
//
// A workload the model already declares (any other smoke model) is copied
// unchanged.

import { readFileSync, writeFileSync } from "node:fs";

const PLATFORMS = {
  hono: "node",
  dotnet: "dotnet",
  python: "python",
  java: "java",
  phoenix: "elixir design: coreComponents",
};

const [input, workload, output] = process.argv.slice(2);
if (!input || !workload || !output) {
  console.error("usage: backend-variant.mjs <in.ddd> <workload> <out.ddd>");
  process.exit(2);
}
const source = readFileSync(input, "utf8");
const camel = workload.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const family = /^([a-z]+)-api$/.exec(workload)?.[1];
const head = /(\bdeployable\s+)api(\s*\{[^}]*?\bplatform:\s*)\w+/;
let out = source;
if (!new RegExp(`\\bdeployable\\s+${camel}\\b`).test(source) && family in PLATFORMS) {
  if (!head.test(source)) {
    console.error(`backend-variant: ${input} declares neither '${camel}' nor a 'deployable api'`);
    process.exit(1);
  }
  out = source.replace(head, `$1${camel}$2${PLATFORMS[family]}`);
}
writeFileSync(output, out);
