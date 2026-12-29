// A recorded answer never carries a `null` the contract rules out.  The wire
// goldens are what the node backend really answered, and the reference OpenAPI
// document is what a client is told to expect: a member that answers null has
// to be declared nullable there, or optional.

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateSystemFiles } from "../_helpers/generate.js";
import { platformSource } from "../fixtures/corpus/backends.js";

const TEST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS = path.join(TEST, "fixtures/corpus");
const GOLDENS = path.join(TEST, "behavioral/wire-golden");

type Schema = {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
};
type Entry = { method: string; path: string; status: number; body?: unknown };
type Doc = {
  paths: Record<
    string,
    Record<string, { responses: Record<string, { content?: Record<string, { schema: Schema }> }> }>
  >;
  components: { schemas: Record<string, Schema> };
};

/** Where `value` holds a null its schema rules out. */
function deniedNulls(value: unknown, s: Schema | undefined, doc: Doc, at: string): string[] {
  if (!s) return [];
  if (s.$ref) {
    if (value === null) return [at];
    return deniedNulls(value, doc.components.schemas[s.$ref.split("/").pop()!], doc, at);
  }
  const arms = s.oneOf ?? s.anyOf;
  if (arms) {
    // A tagged arm is picked by its `type`; otherwise any arm that fits will do.
    const tag = (value as { type?: unknown } | null)?.type;
    const tagged = arms.filter((a) => a.properties?.type?.enum?.includes(tag));
    const tried = (tagged.length > 0 ? tagged : arms).map((a) => deniedNulls(value, a, doc, at));
    return tried.sort((a, b) => a.length - b.length)[0] ?? [];
  }
  if (s.allOf) return s.allOf.flatMap((a) => deniedNulls(value, a, doc, at));
  if (value === null) return s.type === undefined || [s.type].flat().includes("null") ? [] : [at];
  if (Array.isArray(value)) return value.flatMap((v) => deniedNulls(v, s.items, doc, `${at}[]`));
  if (typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    v === null && !s.required?.includes(k)
      ? []
      : deniedNulls(v, s.properties?.[k], doc, `${at}.${k}`),
  );
}

describe("wire goldens against the contract", () => {
  it("no recorded answer holds a null its schema rules out", async () => {
    const denied = new Set<string>();
    let answers = 0;
    for (const file of fs.readdirSync(GOLDENS).filter((f) => f.endsWith(".json"))) {
      const name = file.slice(0, -5);
      const ddd = path.join(CORPUS, `${name}.ddd`);
      if (!fs.existsSync(ddd)) continue;
      const golden = JSON.parse(fs.readFileSync(path.join(GOLDENS, file), "utf8")) as {
        entries: Entry[];
      };
      const files = await generateSystemFiles(
        fs.readFileSync(ddd, "utf8").replaceAll("__PLATFORM__", platformSource("node")),
      );
      const docs = [...files]
        .filter(([p]) => p.endsWith(".openapi.json"))
        .map(([, text]) => JSON.parse(text) as Doc);
      for (const e of golden.entries) {
        if (e.status >= 300 || e.body === undefined) continue;
        const parts = e.path.split("?")[0]!.split("/");
        const fits = (p: string): boolean => {
          const t = p.split("/");
          return (
            t.length === parts.length && t.every((x, i) => x.startsWith("{") || x === parts[i])
          );
        };
        for (const doc of docs) {
          const hit = Object.keys(doc.paths)
            .filter((p) => fits(p) && doc.paths[p]![e.method.toLowerCase()])
            .sort((a, b) => a.split("{").length - b.split("{").length)[0];
          if (!hit) continue;
          const res = doc.paths[hit]![e.method.toLowerCase()]!.responses[String(e.status)];
          const schema = res?.content?.["application/json"]?.schema;
          if (!schema) continue;
          answers++;
          for (const d of deniedNulls(e.body, schema, doc, "$"))
            denied.add(`${name}: ${e.method} ${hit} ${d}`);
          break;
        }
      }
    }
    expect(answers).toBeGreaterThan(1000);
    expect([...denied].sort()).toEqual([]);
  }, 1_500_000);
});
