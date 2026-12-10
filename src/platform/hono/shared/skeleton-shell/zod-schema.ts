// The zod source of one JSON Schema of the reference OpenAPI document, for
// skeleton form C's request validation and response shaping.
//
// The shell reads the contract, not the model: every type it declares is a
// `components.schemas` entry or an operation's parameter, rendered here.  The
// keyword set is closed.  A keyword this renderer does not know refuses the
// whole shell (`ShellSchemaError`) rather than rendering a looser type, so a
// contract that grows a keyword fails form C loudly instead of accepting
// requests the reference backend refuses.

type Json = Record<string, unknown>;

/** Why a contract schema has no zod rendering. */
export class ShellSchemaError extends Error {}

/** Where the value comes from: a JSON body, or a query/path string the schema
 *  coerces. */
export type SchemaSource = "json" | "text";

/** The keywords a schema may carry.  Annotation-only keywords render nothing. */
const KEYWORDS = new Set([
  "$ref",
  "type",
  "format",
  "enum",
  "pattern",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "oneOf",
  "anyOf",
  "allOf",
  "discriminator",
  "default",
  "description",
  "title",
  "example",
]);

const REF_PREFIX = "#/components/schemas/";

/** The const a `components.schemas` entry is declared as. */
export function schemaConst(name: string): string {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
    throw new ShellSchemaError(`schema name ${JSON.stringify(name)} is not an identifier`);
  }
  return name;
}

/** The zod expression of schema `s`; `at` names it in an error. */
export function zodOf(s: unknown, source: SchemaSource, at: string): string {
  if (s === undefined || s === null || (typeof s === "object" && Object.keys(s).length === 0)) {
    return "z.unknown()";
  }
  if (typeof s !== "object" || Array.isArray(s)) {
    throw new ShellSchemaError(`${at}: a schema must be an object`);
  }
  const j = s as Json;
  for (const k of Object.keys(j)) {
    if (!KEYWORDS.has(k)) throw new ShellSchemaError(`${at}: unsupported keyword ${k}`);
  }
  const types = typeof j.type === "string" ? [j.type] : Array.isArray(j.type) ? j.type : [];
  const nullable = types.includes("null");
  const base = types.filter((t) => t !== "null");
  if (base.length > 1) throw new ShellSchemaError(`${at}: a type union ${base.join("|")}`);
  let out = core(j, base[0] as string | undefined, source, at);
  if (nullable) out += ".nullable()";
  if (j.default !== undefined) out += `.default(${JSON.stringify(j.default)})`;
  return out;
}

function core(j: Json, type: string | undefined, source: SchemaSource, at: string): string {
  if (typeof j.$ref === "string") {
    if (!j.$ref.startsWith(REF_PREFIX)) throw new ShellSchemaError(`${at}: $ref ${j.$ref}`);
    return `z.lazy(() => ${schemaConst(j.$ref.slice(REF_PREFIX.length))})`;
  }
  if (Array.isArray(j.allOf)) {
    const parts = j.allOf.map((p, i) => zodOf(p, source, `${at}.allOf[${i}]`));
    return parts.reduce((a, b) => `z.intersection(${a}, ${b})`);
  }
  const alts = Array.isArray(j.oneOf) ? j.oneOf : Array.isArray(j.anyOf) ? j.anyOf : undefined;
  if (alts) {
    const parts = alts.map((p, i) => zodOf(p, source, `${at}.oneOf[${i}]`));
    return parts.length === 1 ? parts[0]! : `z.union([${parts.join(", ")}])`;
  }
  if (Array.isArray(j.enum)) {
    if (!j.enum.every((v) => typeof v === "string")) {
      throw new ShellSchemaError(`${at}: a non-string enum`);
    }
    return `z.enum(${JSON.stringify(j.enum)})`;
  }
  switch (type) {
    case "string":
      return stringOf(j);
    case "integer":
      return `${source === "text" ? "z.coerce.number()" : "z.number()"}.int()${bounds(j)}`;
    case "number":
      return `${source === "text" ? "z.coerce.number()" : "z.number()"}${bounds(j)}`;
    case "boolean":
      return source === "text"
        ? `z.enum(["true", "false"]).transform((v) => v === "true")`
        : "z.boolean()";
    case "array": {
      if (source === "text") throw new ShellSchemaError(`${at}: a list-valued query parameter`);
      const min = typeof j.minItems === "number" ? `.min(${j.minItems})` : "";
      const max = typeof j.maxItems === "number" ? `.max(${j.maxItems})` : "";
      return `z.array(${zodOf(j.items, source, `${at}.items`)})${min}${max}`;
    }
    case "object":
    case undefined:
      return objectOf(j, source, at);
    default:
      throw new ShellSchemaError(`${at}: type ${type}`);
  }
}

function stringOf(j: Json): string {
  let out = "z.string()";
  if (j.format === "date-time") out = "z.iso.datetime({ offset: true })";
  else if (j.format === "date") out = "z.iso.date()";
  if (typeof j.pattern === "string") out += `.regex(new RegExp(${JSON.stringify(j.pattern)}))`;
  if (typeof j.minLength === "number") out += `.min(${j.minLength})`;
  if (typeof j.maxLength === "number") out += `.max(${j.maxLength})`;
  return out;
}

function bounds(j: Json): string {
  const min = typeof j.minimum === "number" ? `.min(${j.minimum})` : "";
  const max = typeof j.maximum === "number" ? `.max(${j.maximum})` : "";
  return min + max;
}

function objectOf(j: Json, source: SchemaSource, at: string): string {
  const props = (j.properties ?? undefined) as Record<string, unknown> | undefined;
  const ap = j.additionalProperties;
  const extra = ap === undefined || ap === false ? undefined : ap === true ? {} : ap;
  if (!props) {
    if (extra !== undefined) return `z.record(z.string(), ${zodOf(extra, source, `${at}.*`)})`;
    return j.type === "object" ? "z.object({})" : "z.unknown()";
  }
  const required = new Set(Array.isArray(j.required) ? (j.required as string[]) : []);
  const fields = Object.entries(props).map(([k, v]) => {
    const z = zodOf(v, source, `${at}.${k}`);
    const optional = !required.has(k) && (v as Json).default === undefined;
    return `${JSON.stringify(k)}: ${z}${optional ? ".optional()" : ""}`;
  });
  const obj = `z.object({ ${fields.join(", ")} })`;
  return extra !== undefined ? `${obj}.catchall(${zodOf(extra, source, `${at}.*`)})` : obj;
}
