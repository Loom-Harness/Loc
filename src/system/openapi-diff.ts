import { lines } from "../util/code-builder.js";

// ---------------------------------------------------------------------------
// Semantic diff of two OpenAPI documents of the same API.
//
// The reference wire contract is the OpenAPI 3.1 document the generated node
// backend serves (`contracts/openapi.json`).  Given the document before and
// after a model change, this classifies each change as breaking for an
// existing client or compatible.  Both documents come from the same emitter,
// so no cross-dialect normalisation is needed: an operation is its method and
// path, a component schema is its name, or what an operation refers to in its place.
//
// Pure and browser-safe: no `node:*`, no `Date`, no Langium.
//
// Compatibility model (a client is anything already built against the old
// document):
//   BREAKING   — an operation removed (a rename is a removal plus an
//                addition), a parameter removed, added as required, made
//                required, moved or retyped, a request body added as
//                required or swapped for another schema, a response body
//                swapped, the success status changed, a component schema
//                removed, a property removed, retyped, added as required or
//                made required, an operationId changed (a generated client
//                calls the operation by it).
//   COMPATIBLE — an operation, an optional parameter, a component schema or
//                an optional property added; a parameter or property relaxed
//                from required to optional.
//   COMPATIBLE — a component schema that only changed its name: nothing on the
//                wire says the name.  Which namesake of two contexts has the bare
//                one follows the order of `contexts:`, so two components may even
//                swap names.  A component is therefore followed through the
//                references of the operations, not by its name.
// The component schemas are shared by requests and responses, so a property
// change is classified for the stricter of the two directions; anything
// ambiguous is breaking.
// ---------------------------------------------------------------------------

/** The slice of an OpenAPI document the classifier reads. */
export interface OpenApiDocument {
  readonly paths?: Record<string, Record<string, unknown>>;
  readonly components?: {
    readonly schemas?: Record<string, unknown>;
    readonly parameters?: Record<string, unknown>;
  };
}

export type OpenApiChangeKind =
  | "operation-removed"
  | "operation-added"
  | "operation-renamed"
  | "parameter-removed"
  | "parameter-added-required"
  | "parameter-added-optional"
  | "parameter-made-required"
  | "parameter-made-optional"
  | "parameter-type-changed"
  | "request-body-added"
  | "request-body-removed"
  | "request-body-changed"
  | "request-body-made-required"
  | "request-body-made-optional"
  | "response-body-changed"
  | "success-status-changed"
  | "schema-removed"
  | "schema-added"
  | "schema-renamed"
  | "property-removed"
  | "property-added-required"
  | "property-added-optional"
  | "property-made-required"
  | "property-made-optional"
  | "property-type-changed"
  // Never produced by `diffOpenApi` (a document carries no rename intent):
  // `ddd diff` folds a declared rename's removed and added pair into one.
  | "property-renamed"
  | "entity-renamed";

/** One classified change between two OpenAPI documents. */
export interface OpenApiChange {
  readonly kind: OpenApiChangeKind;
  /** Whether a client built against the old document can break. */
  readonly breaking: boolean;
  /** `METHOD /path` for an operation-scoped change, the schema name otherwise. */
  readonly subject: string;
  /** The deployable whose document changed, when a system has several. */
  readonly deployable?: string;
  /** The parameter (`in:name`) or property, when the change is scoped to one. */
  readonly field?: string;
  /** One-line human-readable description. */
  readonly detail: string;
  readonly from?: string;
  readonly to?: string;
}

export interface OpenApiDiff {
  readonly changes: OpenApiChange[];
  /** True iff any change is breaking. */
  readonly breaking: boolean;
}

type Json = Record<string, unknown>;

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

/** Endpoints a backend serves for operations, not for clients. */
const INFRA_PATHS = new Set(["/health", "/ready", "/openapi.json", "/metrics"]);

function isObj(v: unknown): v is Json {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A JSON rendering with sorted keys: equal iff structurally equal. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (!isObj(v)) return JSON.stringify(v) ?? "undefined";
  const keys = Object.keys(v)
    .filter((k) => v[k] !== undefined && !ANNOTATIONS.has(k))
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
}

/** Keywords that document a schema without constraining what it accepts. */
const ANNOTATIONS = new Set(["description", "summary", "title", "example", "examples"]);

/** A compact rendering of a schema for `from` / `to`. */
function render(s: unknown): string {
  if (!isObj(s)) return String(s);
  if (typeof s.$ref === "string") return s.$ref.replace(/^#\/components\/schemas\//, "");
  if (s.type === "array") return `array<${render(s.items)}>`;
  if (Array.isArray(s.enum)) return `enum(${s.enum.join("|")})`;
  const t = Array.isArray(s.type) ? s.type.join("|") : String(s.type ?? "any");
  return typeof s.format === "string" ? `${t}(${s.format})` : t;
}

function unionKeys(a: Json, b: Json): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
}

/** `/api/tasks/{taskId}` → `/api/tasks/{}`: a path-parameter rename is not a new route. */
function routeKey(path: string): string {
  return path.replace(/\{[^}]+\}/g, "{}");
}

interface Operation {
  readonly path: string;
  readonly op: Json;
}

function operations(doc: OpenApiDocument): Map<string, Operation> {
  const out = new Map<string, Operation>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    if (INFRA_PATHS.has(path) || !isObj(item)) continue;
    for (const method of METHODS) {
      const op = item[method];
      if (isObj(op)) out.set(`${method.toUpperCase()} ${routeKey(path)}`, { path, op });
    }
  }
  return out;
}

function deref(doc: OpenApiDocument, v: unknown): unknown {
  if (!isObj(v) || typeof v.$ref !== "string") return v;
  const m = /^#\/components\/parameters\/(.+)$/.exec(v.$ref);
  return m ? doc.components?.parameters?.[m[1] as string] : v;
}

interface Param {
  readonly required: boolean;
  readonly schema: unknown;
}

/** Parameters keyed `in:name`; path parameters by position, so a rename is no change. */
function parameters(doc: OpenApiDocument, o: Operation): Map<string, Param> {
  const out = new Map<string, Param>();
  const pathNames = [...o.path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  for (const raw of Array.isArray(o.op.parameters) ? o.op.parameters : []) {
    const p = deref(doc, raw);
    if (!isObj(p) || typeof p.name !== "string" || typeof p.in !== "string") continue;
    const key = p.in === "path" ? `path:#${pathNames.indexOf(p.name) + 1}` : `${p.in}:${p.name}`;
    out.set(key, { required: p.in === "path" || p.required === true, schema: p.schema });
  }
  return out;
}

/** The JSON schema of a request or response `content`, whichever media type carries it. */
function bodySchema(content: unknown): unknown {
  if (!isObj(content)) return undefined;
  const media = content["application/json"] ?? Object.values(content)[0];
  return isObj(media) ? media.schema : undefined;
}

function successStatuses(op: Json): string[] {
  return Object.keys(isObj(op.responses) ? op.responses : {})
    .filter((s) => /^2/.test(s))
    .sort();
}

function successBody(op: Json): unknown {
  const responses = isObj(op.responses) ? op.responses : {};
  const status = successStatuses(op)[0];
  const r = status ? responses[status] : undefined;
  return isObj(r) ? bodySchema(r.content) : undefined;
}

const COMPONENT = "#/components/schemas/";
const componentOf = (v: unknown): string | undefined =>
  typeof v === "string" && v.startsWith(COMPONENT) ? v.slice(COMPONENT.length) : undefined;

/** The component schemas of two documents, matched by where they are used. */
class Components {
  readonly before: Json;
  readonly after: Json;
  /** Per component of the old document, those the new one names in its place. */
  private readonly inPlaceOf = new Map<string, Set<string>>();

  constructor(prev: OpenApiDocument, next: OpenApiDocument) {
    this.before = (prev.components?.schemas ?? {}) as Json;
    this.after = (next.components?.schemas ?? {}) as Json;
    const [a, b] = [operations(prev), operations(next)];
    for (const [key, { path, op }] of a) {
      const now = b.get(key);
      if (!now) continue;
      this.match([op.requestBody, successBody(op)], [now.op.requestBody, successBody(now.op)]);
      const params = parameters(next, now);
      for (const [name, p] of parameters(prev, { path, op }))
        this.match(p.schema, params.get(name)?.schema);
    }
  }

  private match(a: unknown, b: unknown): void {
    const [x, y] = [componentOf(a), componentOf(b)];
    if (x !== undefined && y !== undefined) {
      const known = this.inPlaceOf.get(x) ?? new Set();
      if (known.has(y)) return;
      this.inPlaceOf.set(x, known.add(y));
      this.match(this.before[x], this.after[y]);
    } else if (Array.isArray(a) && Array.isArray(b)) {
      a.forEach((v, i) => {
        this.match(v, b[i]);
      });
    } else if (isObj(a) && isObj(b)) {
      for (const k of Object.keys(a)) this.match(a[k], b[k]);
    }
  }

  /** Whether two schemas describe the same values.  A component both documents use
   *  under one name is the same one here: its own change is reported at it. */
  same(a: unknown, b: unknown, assumed: ReadonlySet<string> = new Set()): boolean {
    const [x, y] = [componentOf(a), componentOf(b)];
    if (x !== undefined && y !== undefined) {
      if (x === y) return true;
      const pair = `${x} ${y}`;
      if (assumed.has(pair)) return true;
      return this.same(this.before[x], this.after[y], new Set(assumed).add(pair));
    }
    if (Array.isArray(a) && Array.isArray(b))
      return a.length === b.length && a.every((v, i) => this.same(v, b[i], assumed));
    if (!isObj(a) || !isObj(b)) return stable(a) === stable(b);
    return unionKeys(a, b).every((k) => ANNOTATIONS.has(k) || this.same(a[k], b[k], assumed));
  }

  /** The new names of a component that is used under its old one nowhere, and
   *  that changed nothing else. */
  renamedTo(name: string): readonly string[] {
    const now = [...(this.inPlaceOf.get(name) ?? [])];
    const ref = (n: string): string => `${COMPONENT}${n}`;
    return now.length > 0 && now.every((n) => n !== name && this.same(ref(name), ref(n)))
      ? now
      : [];
  }
}

/** Classify every change from `prev` to `next`. */
export function diffOpenApi(prev: OpenApiDocument, next: OpenApiDocument): OpenApiDiff {
  const changes: OpenApiChange[] = [];
  const before = operations(prev);
  const after = operations(next);
  const schemas = new Components(prev, next);
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const a = before.get(key);
    const b = after.get(key);
    if (a && !b) {
      changes.push({
        kind: "operation-removed",
        breaking: true,
        subject: key,
        detail: `operation ${key} removed`,
      });
    } else if (!a && b) {
      changes.push({
        kind: "operation-added",
        breaking: false,
        subject: key,
        detail: `operation ${key} added`,
      });
    } else if (a && b) {
      diffOperation(prev, next, schemas, key, a, b, changes);
    }
  }
  diffSchemas(schemas, changes);
  return { changes, breaking: changes.some((c) => c.breaking) };
}

function diffOperation(
  prev: OpenApiDocument,
  next: OpenApiDocument,
  schemas: Components,
  subject: string,
  a: Operation,
  b: Operation,
  out: OpenApiChange[],
): void {
  const from = a.op.operationId;
  const to = b.op.operationId;
  if (typeof from === "string" && typeof to === "string" && from !== to) {
    out.push({
      kind: "operation-renamed",
      breaking: true,
      subject,
      detail: `operationId of ${subject} changed from ${from} to ${to}`,
      from,
      to,
    });
  }
  const pa = parameters(prev, a);
  const pb = parameters(next, b);
  for (const field of [...new Set([...pa.keys(), ...pb.keys()])].sort()) {
    const x = pa.get(field);
    const y = pb.get(field);
    if (x && !y) {
      out.push({
        kind: "parameter-removed",
        breaking: true,
        subject,
        field,
        detail: `parameter ${field} removed from ${subject}`,
      });
      continue;
    }
    if (!x && y) {
      out.push({
        kind: y.required ? "parameter-added-required" : "parameter-added-optional",
        breaking: y.required,
        subject,
        field,
        detail: `${y.required ? "required" : "optional"} parameter ${field} added to ${subject}`,
        to: render(y.schema),
      });
      continue;
    }
    if (!x || !y) continue;
    if (!schemas.same(x.schema, y.schema)) {
      out.push({
        kind: "parameter-type-changed",
        breaking: true,
        subject,
        field,
        detail: `parameter ${field} on ${subject} changed type`,
        from: render(x.schema),
        to: render(y.schema),
      });
    }
    if (x.required !== y.required) {
      out.push({
        kind: y.required ? "parameter-made-required" : "parameter-made-optional",
        breaking: y.required,
        subject,
        field,
        detail: `parameter ${field} on ${subject} ${y.required ? "tightened to required" : "relaxed to optional"}`,
      });
    }
  }

  const ra = isObj(a.op.requestBody) ? a.op.requestBody : undefined;
  const rb = isObj(b.op.requestBody) ? b.op.requestBody : undefined;
  if (ra && !rb) {
    out.push({
      kind: "request-body-removed",
      breaking: true,
      subject,
      detail: `request body removed from ${subject}`,
      from: render(bodySchema(ra.content)),
    });
  } else if (!ra && rb) {
    out.push({
      kind: "request-body-added",
      breaking: rb.required === true,
      subject,
      detail: `${rb.required === true ? "required" : "optional"} request body added to ${subject}`,
      to: render(bodySchema(rb.content)),
    });
  } else if (ra && rb) {
    const sa = bodySchema(ra.content);
    const sb = bodySchema(rb.content);
    if (!schemas.same(sa, sb)) {
      out.push({
        kind: "request-body-changed",
        breaking: true,
        subject,
        detail: `request body of ${subject} changed schema`,
        from: render(sa),
        to: render(sb),
      });
    }
    if ((ra.required === true) !== (rb.required === true)) {
      out.push({
        kind: rb.required === true ? "request-body-made-required" : "request-body-made-optional",
        breaking: rb.required === true,
        subject,
        detail: `request body of ${subject} ${rb.required === true ? "tightened to required" : "relaxed to optional"}`,
      });
    }
  }

  const statusA = successStatuses(a.op).join(",");
  const statusB = successStatuses(b.op).join(",");
  if (statusA !== statusB) {
    out.push({
      kind: "success-status-changed",
      breaking: true,
      subject,
      detail: `success status of ${subject} changed`,
      from: statusA,
      to: statusB,
    });
  }
  const bodyA = successBody(a.op);
  const bodyB = successBody(b.op);
  if (!schemas.same(bodyA, bodyB)) {
    out.push({
      kind: "response-body-changed",
      breaking: true,
      subject,
      detail: `response body of ${subject} changed schema`,
      from: render(bodyA),
      to: render(bodyB),
    });
  }
}

function diffSchemas(schemas: Components, out: OpenApiChange[]): void {
  const { before: sa, after: sb } = schemas;
  const renamed = new Map(Object.keys(sa).map((name) => [name, schemas.renamedTo(name)]));
  const newNames = new Set([...renamed.values()].flat());
  for (const name of unionKeys(sa, sb)) {
    const to = renamed.get(name) ?? [];
    for (const n of to)
      out.push({
        kind: "schema-renamed",
        breaking: false,
        subject: name,
        detail: `schema ${name} is now named ${n}, and is otherwise the same`,
        from: name,
        to: n,
      });
    // What has the name now, if anything, is another component.
    const a = to.length > 0 ? undefined : sa[name];
    const b = newNames.has(name) && a === undefined ? undefined : sb[name];
    if (a !== undefined && b === undefined) {
      out.push({
        kind: "schema-removed",
        breaking: true,
        subject: name,
        detail: `schema ${name} removed`,
      });
      continue;
    }
    if (a === undefined && b !== undefined) {
      out.push({
        kind: "schema-added",
        breaking: false,
        subject: name,
        detail: `schema ${name} added`,
      });
      continue;
    }
    if (!isObj(a) || !isObj(b)) continue;
    diffSchema(schemas, name, a, b, out);
  }
}

function diffSchema(
  schemas: Components,
  subject: string,
  a: Json,
  b: Json,
  out: OpenApiChange[],
): void {
  const pa = isObj(a.properties) ? a.properties : undefined;
  const pb = isObj(b.properties) ? b.properties : undefined;
  if (!pa || !pb) {
    // Not an object schema on both sides (an enum, a union, an alias):
    // any structural change is a type change.
    if (!schemas.same(a, b)) {
      out.push({
        kind: "property-type-changed",
        breaking: true,
        subject,
        detail: `schema ${subject} changed`,
        from: render(a),
        to: render(b),
      });
    }
    return;
  }
  const reqA = new Set(Array.isArray(a.required) ? (a.required as string[]) : []);
  const reqB = new Set(Array.isArray(b.required) ? (b.required as string[]) : []);
  for (const field of unionKeys(pa, pb)) {
    const x = pa[field];
    const y = pb[field];
    if (x !== undefined && y === undefined) {
      out.push({
        kind: "property-removed",
        breaking: true,
        subject,
        field,
        detail: `property '${field}' removed from ${subject}`,
        from: render(x),
      });
      continue;
    }
    if (x === undefined && y !== undefined) {
      const req = reqB.has(field);
      out.push({
        kind: req ? "property-added-required" : "property-added-optional",
        breaking: req,
        subject,
        field,
        detail: `${req ? "required" : "optional"} property '${field}' added to ${subject}`,
        to: render(y),
      });
      continue;
    }
    if (!schemas.same(x, y)) {
      out.push({
        kind: "property-type-changed",
        breaking: true,
        subject,
        field,
        detail: `property '${field}' on ${subject} changed type`,
        from: render(x),
        to: render(y),
      });
    }
    if (!reqA.has(field) && reqB.has(field)) {
      out.push({
        kind: "property-made-required",
        breaking: true,
        subject,
        field,
        detail: `property '${field}' on ${subject} tightened from optional to required`,
      });
    } else if (reqA.has(field) && !reqB.has(field)) {
      out.push({
        kind: "property-made-optional",
        breaking: false,
        subject,
        field,
        detail: `property '${field}' on ${subject} relaxed from required to optional`,
      });
    }
  }
}

/** One-screen summary of a diff. */
export function renderOpenApiDiff(diff: OpenApiDiff): string {
  if (diff.changes.length === 0) return "No changes to the OpenAPI contract.\n";
  const breaking = diff.changes.filter((c) => c.breaking);
  const safe = diff.changes.filter((c) => !c.breaking);
  const bullet = (c: OpenApiChange) =>
    `  - ${c.detail}${c.from !== undefined || c.to !== undefined ? ` (${c.from ?? "—"} → ${c.to ?? "—"})` : ""}`;
  return lines(
    diff.breaking
      ? `BREAKING OpenAPI contract changes (${breaking.length}):`
      : `OpenAPI contract changes (${diff.changes.length}, none breaking):`,
    breaking.length > 0 ? "Breaking:" : undefined,
    ...breaking.map(bullet),
    safe.length > 0 ? "Compatible:" : undefined,
    ...safe.map(bullet),
    "",
  );
}
