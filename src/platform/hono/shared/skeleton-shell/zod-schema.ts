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

/** Where the value comes from: a JSON body, or text the schema coerces (a path
 *  or query parameter, a header, a form field). */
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
  // A member a request takes and no answer carries: `answerShapes` leaves it
  // out of every answer's schema before one is rendered here.
  "writeOnly",
]);

const REF_PREFIX = "#/components/schemas/";

/** The const a `components.schemas` entry is declared as. */
export function schemaConst(name: string): string {
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
    throw new ShellSchemaError(`schema name ${JSON.stringify(name)} is not an identifier`);
  }
  return name;
}

/** The schemas a schema is built from, each with its place. */
const parts = (j: Json): unknown[] => [
  ...Object.values((j.properties ?? {}) as Json),
  ...["oneOf", "anyOf", "allOf"].flatMap((k) => (Array.isArray(j[k]) ? (j[k] as unknown[]) : [])),
  j.items,
  j.additionalProperties,
];

const isObject = (s: unknown): s is Json =>
  typeof s === "object" && s !== null && !Array.isArray(s);

/** `s` and every schema under it, not following a `$ref`. */
function* under(s: unknown): Generator<Json> {
  if (!isObject(s)) return;
  yield s;
  for (const p of parts(s)) yield* under(p);
}

/** The records `s` names, itself or in a part. */
const refsOf = (s: unknown): string[] =>
  [...under(s)].flatMap((j) =>
    typeof j.$ref === "string" && j.$ref.startsWith(REF_PREFIX)
      ? [j.$ref.slice(REF_PREFIX.length)]
      : [],
  );

/** The contract's records and its answers, as the shell declares them. */
export interface AnswerShapes {
  /** Every record to declare, by name. */
  readonly records: readonly (readonly [string, unknown])[];
  /** The schema of an answer, given the contract's. */
  readonly answer: (s: unknown) => unknown;
}

/** Splits the contract's records by direction.  A `writeOnly` member is one the
 *  caller sends and no answer carries.  So a record that holds one, itself or
 *  through a record it names, has an answer shape without it: under its own
 *  name when only answers use the record, and as `<Name>Answer` beside it when
 *  a request takes it too. */
export function answerShapes(
  schemas: Readonly<Record<string, unknown>>,
  requests: readonly unknown[],
  answers: readonly unknown[],
): AnswerShapes {
  const reach = (from: readonly unknown[]): Set<string> => {
    const seen = new Set<string>();
    const visit = (s: unknown): void => {
      for (const name of refsOf(s)) {
        if (seen.has(name)) continue;
        seen.add(name);
        visit(schemas[name]);
      }
    };
    from.forEach(visit);
    return seen;
  };
  const holds = (name: string): boolean =>
    [name, ...reach([schemas[name]])].some((n) =>
      [...under(schemas[n])].some((j) => j.writeOnly === true),
    );
  const sent = reach(requests);
  const answerNames = new Map<string, string>();
  for (const name of reach(answers)) {
    if (!holds(name)) continue;
    let as = name;
    if (sent.has(name)) {
      as = `${name}Answer`;
      while (as in schemas) as += "_";
    }
    answerNames.set(name, as);
  }
  const answer = (s: unknown): unknown => {
    if (!isObject(s)) return s;
    const out: Json = { ...s };
    if (typeof s.$ref === "string") {
      const as = answerNames.get(s.$ref.slice(REF_PREFIX.length));
      if (as !== undefined) out.$ref = `${REF_PREFIX}${as}`;
    }
    if (isObject(s.properties)) {
      const kept = Object.entries(s.properties).filter(
        ([, v]) => !(isObject(v) && v.writeOnly === true),
      );
      out.properties = Object.fromEntries(kept.map(([k, v]) => [k, answer(v)]));
      if (Array.isArray(s.required)) {
        const names = new Set(kept.map(([k]) => k));
        out.required = s.required.filter((k) => names.has(k as string));
      }
    }
    for (const k of ["oneOf", "anyOf", "allOf"]) {
      if (Array.isArray(s[k])) out[k] = (s[k] as unknown[]).map(answer);
    }
    for (const k of ["items", "additionalProperties"]) if (k in s) out[k] = answer(s[k]);
    return out;
  };
  const records = Object.entries(schemas).flatMap(([name, s]): [string, unknown][] => {
    const as = answerNames.get(name);
    if (as === undefined) return [[name, s]];
    return as === name
      ? [[name, answer(s)]]
      : [
          [name, s],
          [as, answer(s)],
        ];
  });
  return { records, answer };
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
  const nullable = types.includes("null") || (Array.isArray(j.enum) && j.enum.includes(null));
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
    // A nullable enum lists `null` among its values; `zodOf` admits it.
    const values = j.enum.filter((v) => v !== null);
    if (!values.every((v) => typeof v === "string")) {
      throw new ShellSchemaError(`${at}: a non-string enum`);
    }
    return `z.enum(${JSON.stringify(values)})`;
  }
  switch (type) {
    case "string":
      if (j.format === "binary") {
        if (source === "json") throw new ShellSchemaError(`${at}: a binary value in a JSON body`);
        return "z.instanceof(File)";
      }
      return stringOf(j);
    case "integer":
      return numberOf(`.int()${bounds(j)}`, source);
    case "number":
      return numberOf(bounds(j), source);
    case "boolean":
      return source === "text"
        ? `z.enum(["true", "false"]).transform((v) => v === "true")`
        : "z.boolean()";
    case "array": {
      const min = typeof j.minItems === "number" ? `.min(${j.minItems})` : "";
      const max = typeof j.maxItems === "number" ? `.max(${j.maxItems})` : "";
      const list = `z.array(${zodOf(j.items, source, `${at}.items`)})${min}${max}`;
      // Text repeats the name once per item, so one item arrives bare.
      return source === "text"
        ? `z.preprocess((v) => (v === undefined || Array.isArray(v) ? v : [v]), ${list})`
        : list;
    }
    case "object":
    case undefined:
      return objectOf(j, source, at);
    default:
      throw new ShellSchemaError(`${at}: type ${type}`);
  }
}

/** A number with `checks`.  Coerced from text, where an empty value is no 0. */
function numberOf(checks: string, source: SchemaSource): string {
  if (source === "json") return `z.number()${checks}`;
  return `z.preprocess((v) => (v === "" ? Number.NaN : v), z.coerce.number()${checks})`;
}

function stringOf(j: Json): string {
  let out = "z.string()";
  if (j.format === "date-time") out = "z.iso.datetime({ offset: true })";
  else if (j.format === "date") out = "z.iso.date()";
  if (typeof j.pattern === "string") out += `.regex(new RegExp(${JSON.stringify(j.pattern)}))`;
  if (typeof j.minLength === "number") out += `.min(${j.minLength})`;
  if (typeof j.maxLength === "number") out += `.max(${j.maxLength})`;
  // Two spellings of one id are one text.
  if (j.format === "uuid") out += ".toLowerCase()";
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
