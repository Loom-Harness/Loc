// Helm values for a throwaway install: every secret the chart asks one
// deployable for, with the dev value docker-compose.yml gives its service.
//
//   node dev-values.mjs <generated dir> <values key> <compose service>
import { readFileSync } from "node:fs";

const [out, key, service] = process.argv.slice(2);
if (!service) {
  console.error("usage: dev-values.mjs <generated dir> <values key> <compose service>");
  process.exit(2);
}

/** The lines indented under `name:` at the given depth. */
function block(lines, depth, name) {
  const pad = " ".repeat(depth);
  const start = lines.indexOf(`${pad}${name}:`);
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.trim() !== "" && !l.startsWith(`${pad} `));
  return end < 0 ? rest : rest.slice(0, end);
}
const read = (file) => readFileSync(`${out}/${file}`, "utf8").split("\n");
const names = (lines) => lines.flatMap((l) => /^ {4}([A-Za-z_]\w*):/.exec(l)?.[1] ?? []);

const compose = new Map(
  block(block(read("docker-compose.yml"), 2, service), 4, "environment").flatMap((l) => {
    const m = /^ {6}([A-Za-z_]\w*): (.+)$/.exec(l);
    return m ? [[m[1], m[2]]] : [];
  }),
);
const workload = block(read("helm/values.yaml"), 0, key);
const databases = [...compose].filter(([, v]) => /db:5432|Host=db\b/i.test(v));
const owner = databases.find(([n]) => n === "MIGRATOR_DATABASE_URL")?.[1];
const runtime = databases.find(([n]) => n !== "MIGRATOR_DATABASE_URL")?.[1];

const lines = [`${key}:`];
for (const [group, value] of [
  ["database", (name) => (name === "migratorUrl" ? owner : runtime)],
  ["secrets", (name) => compose.get(name)],
]) {
  const wanted = names(block(workload, 2, group));
  if (wanted.length === 0) continue;
  lines.push(`  ${group}:`);
  for (const name of wanted) {
    const v = value(name);
    if (v === undefined)
      throw new Error(`docker-compose.yml has no dev value for ${group}.${name}`);
    lines.push(`    ${name}: ${v}`);
  }
}
console.log(lines.join("\n"));
