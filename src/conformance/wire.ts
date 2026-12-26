// The wire-contract tier: every answer a probe receives is checked against the
// reference OpenAPI document the server is judged by.  The status must be one
// the operation declares, and a JSON body must match the declared schema (id
// formats, required fields, types).  This is what makes an integer id or a
// missing field a failure even when no probe asserts on it.
//
// A minimal JSON-Schema reader over the keywords the reference document uses:
// `$ref`, `type` (incl. arrays with `null`), `required`, `properties`,
// `additionalProperties: false`, `items`, `enum`, `const`, `oneOf` / `anyOf` /
// `allOf`, `writeOnly`, and the `uuid` / `date-time` formats.  One component
// serves requests and responses, so a `secret` member is `required` in it and
// `writeOnly`: an answer leaves it out, and one that holds it is wrong.

import type { OpenApiDoc } from "./probes.js";
import type { Exchange } from "./run.js";

type Json = Record<string, unknown>;

export interface WireViolation {
  readonly probe: string;
  readonly operation: string;
  readonly status: number;
  readonly message: string;
}

/** The operation `method path` names in the document, or `undefined`. */
function matchOperation(
  doc: OpenApiDoc,
  method: string,
  path: string,
): { template: string; op: Json } | undefined {
  const segs = path.split("?")[0]!.split("/");
  // The most literal template first: `/x/by_number/{n}` before `/x/{id}/y`.
  const literals = (t: string) => t.split("/").filter((p) => !p.startsWith("{")).length;
  const templates = Object.entries(doc.paths).sort(([a], [b]) => literals(b) - literals(a));
  for (const [template, item] of templates) {
    const t = template.split("/");
    if (t.length !== segs.length) continue;
    if (!t.every((part, i) => /^\{[^}]+\}$/.test(part) || part === segs[i])) continue;
    const op = item[method.toLowerCase()];
    if (op) return { template, op: op as Json };
  }
  return undefined;
}

/** Check one exchange; answers its violations. */
export function checkExchange(doc: OpenApiDoc, x: Exchange): WireViolation[] {
  const found = matchOperation(doc, x.method, x.path);
  const operation = `${x.method} ${found?.template ?? x.path}`;
  const v = (message: string): WireViolation => ({
    probe: x.probe,
    operation,
    status: x.status,
    message,
  });
  if (!found) return [v("the reference document declares no such operation")];
  const responses = (found.op.responses ?? {}) as Record<string, Json>;
  const declared =
    responses[String(x.status)] ?? responses[`${String(x.status)[0]}XX`] ?? responses.default;
  if (!declared) {
    return [
      v(`status ${x.status} is not declared (declared: ${Object.keys(responses).join(", ")})`),
    ];
  }
  const content = declared.content as Record<string, Json> | undefined;
  if (!content || x.body === "") return [];
  const ctype = (x.headers["content-type"] ?? "").split(";")[0]!.trim();
  // A refusal's media type is a convention (`application/problem+json`),
  // reported by the gate; its body is still checked against the declared
  // schema.
  const media =
    content[ctype] ??
    (ctype.endsWith("json")
      ? (content["application/json"] ?? (x.status >= 400 ? jsonMedia(content) : undefined))
      : undefined);
  if (!media) {
    return [
      v(
        `content-type ${ctype || "(none)"} is not declared (declared: ${Object.keys(content).join(", ")})`,
      ),
    ];
  }
  if (!media.schema) return [];
  let body: unknown;
  try {
    body = JSON.parse(x.body);
  } catch {
    return [v("the body is not JSON")];
  }
  return validate(doc, media.schema, body, "").map((m) => v(m));
}

/** The schema errors of `value`, each with its JSON pointer. */
export function validate(doc: OpenApiDoc, schema: unknown, value: unknown, at: string): string[] {
  const s = resolve(doc, schema);
  if (!s) return [];
  const out: string[] = [];
  if (Array.isArray(s.allOf)) for (const sub of s.allOf) out.push(...validate(doc, sub, value, at));
  for (const key of ["oneOf", "anyOf"] as const) {
    const alts = s[key];
    if (Array.isArray(alts) && alts.length > 0) {
      if (!alts.some((sub) => validate(doc, sub, value, at).length === 0)) {
        out.push(`${at || "/"}: matches none of the ${key} alternatives`);
      }
      return out;
    }
  }
  if ("const" in s && JSON.stringify(s.const) !== JSON.stringify(value)) {
    out.push(`${at || "/"}: expected ${JSON.stringify(s.const)}`);
  }
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    out.push(`${at || "/"}: ${JSON.stringify(value)} is not one of ${JSON.stringify(s.enum)}`);
  }
  const types =
    s.type === undefined
      ? undefined
      : Array.isArray(s.type)
        ? (s.type as string[])
        : [s.type as string];
  const nullable = s.nullable === true || types?.includes("null");
  if (value === null) {
    if (types && !nullable) out.push(`${at || "/"}: null is not allowed`);
    return out;
  }
  if (types && !types.some((t) => typeMatches(t, value))) {
    out.push(
      `${at || "/"}: expected ${types.join(" | ")}, got ${JSON.stringify(value).slice(0, 60)}`,
    );
    return out;
  }
  if (typeof value === "string") {
    if (
      s.format === "uuid" &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ) {
      out.push(`${at || "/"}: ${JSON.stringify(value)} is not a uuid`);
    }
    if (s.format === "date-time" && Number.isNaN(Date.parse(value))) {
      out.push(`${at || "/"}: ${JSON.stringify(value)} is not a date-time`);
    }
  }
  if (Array.isArray(value) && s.items) {
    for (const [i, item] of value.entries())
      out.push(...validate(doc, s.items, item, `${at}/${i}`));
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Json;
    const props = (s.properties ?? {}) as Record<string, unknown>;
    const sentOnly = (k: string) => resolve(doc, props[k])?.writeOnly === true;
    for (const r of (s.required ?? []) as string[]) {
      if (!(r in obj) && !sentOnly(r)) out.push(`${at}/${r}: required but absent`);
    }
    for (const [k, sub] of Object.entries(props)) {
      if (!(k in obj)) continue;
      if (sentOnly(k)) out.push(`${at}/${k}: write-only, but answered`);
      else out.push(...validate(doc, sub, obj[k], `${at}/${k}`));
    }
    if (s.additionalProperties === false) {
      for (const k of Object.keys(obj)) if (!(k in props)) out.push(`${at}/${k}: not declared`);
    }
  }
  return out;
}

function jsonMedia(content: Record<string, Json>): Json | undefined {
  const key = Object.keys(content).find((k) => k.endsWith("json"));
  return key ? content[key] : undefined;
}

function typeMatches(t: string, v: unknown): boolean {
  switch (t) {
    case "string":
      return typeof v === "string";
    case "integer":
      return typeof v === "number" && Number.isInteger(v);
    case "number":
      return typeof v === "number";
    case "boolean":
      return typeof v === "boolean";
    case "array":
      return Array.isArray(v);
    case "object":
      return typeof v === "object" && v !== null && !Array.isArray(v);
    case "null":
      return v === null;
    default:
      return true;
  }
}

function resolve(doc: OpenApiDoc, s: unknown): Json | undefined {
  let cur = s as Json | undefined;
  for (let i = 0; i < 20 && cur && typeof cur.$ref === "string"; i++) {
    cur = doc.components?.schemas?.[(cur.$ref as string).replace("#/components/schemas/", "")];
  }
  return cur;
}
