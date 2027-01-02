// ---------------------------------------------------------------------------
// Frontend API module for the EXPLICIT ROUTES a page calls — one file at
// `src/api/routes.ts`: one `use<OperationId>` query hook per GET route a page
// reads by its handler name (`SalesApi.getOrderHistory(id: id)`), and one
// `useSend<OperationId>` mutation hook per write a `match await` sends that no
// aggregate module has a hook for.
//
// A schema the aggregate modules already export is imported from the module
// that defines it, never re-emitted, so a route's body and the aggregate hook's
// body cannot drift.  One that no module exports is declared here.
// ---------------------------------------------------------------------------

import { PAGE_WINDOW } from "../../ir/plan/grid-read.js";
import { PAGED_MAX_PAGE_SIZE } from "../../ir/stdlib/generics.js";
import type { PageApiSent, TypeIR } from "../../ir/types/loom-ir.js";
import { sizeOf } from "../../ir/util/codec.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { AUDIT_ENTRY_TYPE } from "../../util/audit-names.js";
import { lowerFirst, upperFirst } from "../../util/naming.js";
import { mapUnmarked, ref } from "../_imports/symbol.js";
import { refType, tsDefault, tsImportSlot, tsNamed } from "../_imports/ts.js";
import type { FrontendField } from "./aggregate-model.js";
import {
  draftWriteHook,
  dualTypeAliases,
  everyPage,
  unionMemberSchema,
  zodForResponse,
} from "./api-module.js";
import type { PropNames } from "./component-prop-type.js";
import {
  clientSlot,
  finalizeFrontendModule,
  queryHooks,
  S,
  schemaSlot,
  writeSlot,
} from "./ts-frontend-symbols.js";
import { schemaRef, zodForSent } from "./zod-schemas.js";

/** `Decimal` where a parameter's type names it. */
const DECIMAL_TYPE = refType(tsDefault("decimal.js", "Decimal"));

/** One route a page reads. */
export interface RouteRead {
  operationId: string;
  /** Absolute wire path, `API_BASE_PATH` included (`/api/orders/{id}/history`). */
  path: string;
  params: readonly { name: string; location: "path" | "query"; wire: string; type: TypeIR }[];
  returnType: TypeIR;
  /** A page binds the route's one answer (`use<OperationId>`). */
  once: boolean;
  /** A grid binds every row of the paged route (`use<OperationId>Rows`). */
  everyRow: boolean;
}

/** What a page holds for a slot of the URL that is no text: a `0` and a `false` are given as
 *  any other value.  A page's own parameter arrives as text, whatever its type. */
function heldAs(type: TypeIR): "number" | "bigint" | "boolean" | "Decimal" | undefined {
  const t = type.kind === "optional" ? type.inner : type;
  if (t.kind !== "primitive") return undefined;
  if (t.name === "money") return "Decimal";
  if (t.name === "bool") return "boolean";
  if (t.name === "long") return "bigint";
  return t.name === "int" || t.name === "decimal" ? "number" : undefined;
}

/** What one value of a list parameter is.  The query string repeats the
 *  parameter once per value, so an empty list sends none. */
function listElement(type: TypeIR): TypeIR | undefined {
  const t = type.kind === "optional" ? type.inner : type;
  return t.kind === "array" ? t.element : undefined;
}

/** The `[name, text]` pairs a query string is built of, for the parameters in
 *  `types`: a value left out sends no pair, a list one per element. */
function queryPairs(types: readonly TypeIR[]): string {
  return types.some(listElement)
    ? "flatMap(([k, v]) => (v == null ? [] : (Array.isArray(v) ? v : [v]).map((one) => [k, String(one)] as [string, string])))"
    : "flatMap(([k, v]) => (v == null ? [] : [[k, String(v)] as [string, string]]))";
}

const isGiven = (p: { name: string; type: TypeIR }): string =>
  heldAs(p.type) ? `${p.name} != null && ${p.name} !== ""` : `!!${p.name}`;

/** The hook a route read binds: `use<OperationId>`. */
export function routeHookName(operationId: string): string {
  return `use${upperFirst(operationId)}`;
}

/** The hook that walks the pages of a paged route and holds every row. */
export function routeRowsHookName(operationId: string): string {
  return `${routeHookName(operationId)}Rows`;
}

/** One write a page's `match await` sends that no aggregate module has a hook
 *  for: a handler, a workflow start, an operation that answers a plain value. */
export interface RouteWrite {
  operationId: string;
  method: string;
  /** Absolute wire path, `API_BASE_PATH` included. */
  path: string;
  sent: PageApiSent;
  /** The query key of the row whose version guards the write, and the argument
   *  that names the row. */
  guard?: { tag: string; id: string };
}

/** The awaited write `op` goes out through `routes.ts`: an aggregate's module has
 *  a hook for its create, its destroy and its operations, which answer nothing
 *  or a tagged union there. */
export function sentThroughRoutes(op: {
  readonly kind: string;
  readonly sent?: PageApiSent;
}): boolean {
  if (!op.sent) return false;
  if (op.kind === "operation") return !!op.sent.answer && op.sent.answer.kind !== "union";
  return op.kind === "route";
}

/** The hook an awaited write binds: `useSend<OperationId>`. */
export function routeWriteHookName(operationId: string): string {
  return `useSend${upperFirst(operationId)}`;
}

/** What the module's schemas and request types name outside this file. */
export interface RoutesModuleScope {
  /** Schema name → the module (`./order`) that exports it. */
  readonly exports: ReadonlyMap<string, string>;
  /** The schemas that are themselves arrays. */
  readonly listSchemas?: ReadonlySet<string>;
  /** The zod expression of a schema no module exports, declared here. */
  readonly declare?: (schema: string, context: string | undefined) => string | undefined;
  /** The fields of the error record a union answers. */
  readonly errorRecord?: (
    name: string,
    context: string,
  ) => { readonly fields: readonly FrontendField[] } | undefined;
  /** The zod expression of a schema a request names and no module exports. */
  readonly declareRequest?: (schema: string, context: string | undefined) => string | undefined;
  /** Whether a request sends all an exported schema holds: a read's leaves a
   *  write-only member out. */
  readonly sentWhole?: (schema: string, context: string | undefined) => boolean;
  /** Whether what a form holds for a request field is not what it sends. */
  readonly formStateDiffers?: (t: TypeIR, context: string) => boolean;
  /** The TypeScript type of a request field, its imported names spelled by `names`. */
  readonly inputType?: (t: TypeIR, context: string, names: PropNames) => string;
}

/** The schema names a module body spells: a reference to the module that exports
 *  each, or a declaration ahead of the hooks. */
class SchemaNames implements PropNames {
  /** The names imported from each api module. */
  readonly imports = new Map<string, Set<string>>();
  readonly declared: string[] = [];
  private readonly placed = new Set<string>();

  constructor(private readonly scope: RoutesModuleScope) {}

  /** The wire type of a record a request field holds. */
  record(name: string): string {
    const type = `${name}Response`;
    const from = `./${lowerFirst(name)}`;
    // Ordered after the module's schemas.
    this.imports.set(from, (this.imports.get(from) ?? new Set()).add(`type ${type}`));
    return refType(tsNamed(from.replace("./", "~@api/"), type));
  }

  money(): string {
    return DECIMAL_TYPE;
  }

  /** `schema` with each exported name it spells as a reference.  A `request`'s
   *  own declarations are named apart from an answer's: a request may hold what
   *  no answer shows, and reads its inputs' text. */
  place(schema: string, context: string | undefined, operationId: string, request = false): string {
    let out = schema;
    for (const name of new Set(
      schema.match(new RegExp(`\\b(?:[A-Z]\\w*(?:Schema|Response)|${AUDIT_ENTRY_TYPE})\\b`, "g")),
    )) {
      const from = this.scope.exports.get(name);
      if (from && !(request && this.scope.sentWhole?.(name, context) === false)) {
        this.imports.set(from, (this.imports.get(from) ?? new Set()).add(name));
        const exported = ref(tsNamed(from.replace("./", "~@api/"), name));
        out = mapUnmarked(
          out.replaceAll(schemaRef(name.replace(/Schema$/, "")), exported),
          (text) => text.replace(new RegExp(`\\b${name}\\b`, "g"), exported),
        );
        continue;
      }
      const local = request ? `Sent${name}` : name;
      if (request)
        out = mapUnmarked(out.replaceAll(schemaRef(name.replace(/Schema$/, "")), local), (text) =>
          text.replace(new RegExp(`\\b${name}\\b`, "g"), local),
        );
      if (this.placed.has(local)) continue;
      const own = (request ? this.scope.declareRequest : this.scope.declare)?.(name, context);
      if (!own)
        throw new Error(`internal: no api module exports '${name}' for route '${operationId}'`);
      this.placed.add(local);
      const body = this.place(own, context, operationId, request);
      this.declared.push(`const ${local} = ${body};`);
    }
    return out;
  }
}

/** The zod schema of what a route answers. */
function answerSchema(t: TypeIR, scope: RoutesModuleScope): string {
  const paged = t.kind === "genericInstance" && t.ctor === "paged" ? t.arg : undefined;
  const answered = zodForResponse(paged ?? t, false);
  // A list-shaped projection's `<P>Response` is already the array, where
  // every other `<X>Response` names one row.
  let schema = paged ? `z.array(${answered})` : answered;
  for (const name of scope.listSchemas ?? []) schema = schema.replaceAll(`z.array(${name})`, name);
  // A paged read answers the page envelope the aggregate modules' paged finds do.
  return paged
    ? `z.object({ items: ${schema}, page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() })`
    : schema;
}
export function buildRoutesApiModule(
  reads: readonly RouteRead[],
  scope: RoutesModuleScope,
  options: { queryPackage?: string; writes?: readonly RouteWrite[] } = {},
): string {
  const queryPackage = options.queryPackage ?? "@tanstack/react-query";
  const body: string[] = [];
  const names = new SchemaNames(scope);
  const writes = options.writes ?? [];
  const hook = queryHooks(queryPackage);
  for (const r of reads) {
    const schema = names.place(answerSchema(r.returnType, scope), undefined, r.operationId);
    const signatureOf = (params: RouteRead["params"]): string =>
      params
        .map((p) => {
          const element = listElement(p.type);
          const held = heldAs(element ?? p.type);
          const type = held === "Decimal" ? DECIMAL_TYPE : held;
          if (element && p.location === "query")
            return `${p.name}?: readonly ${held ? `(string | ${type})` : "string"}[] | null`;
          const object = held === "Decimal" || held === "bigint" ? ` | ${type}` : "";
          if (p.location === "query")
            return `${p.name}?: string | number | boolean${object} | null`;
          return `${p.name}: string${held ? ` | ${type}` : ""} | undefined`;
        })
        .join(", ");
    const pathParams = r.params.filter((p) => p.location === "path");
    const queryParams = r.params.filter((p) => p.location === "query");
    const template = r.path.slice(API_BASE_PATH.length).replace(/\{([^}]+)\}/g, (_m, w: string) => {
      const p = pathParams.find((q) => q.wire === w);
      const value = p ? p.name : w;
      const held = p && heldAs(p.type);
      return `\${${S.pathSegment}(${held && held !== "number" ? `String(${value})` : value})}`;
    });
    const enabled = pathParams.length > 0 ? pathParams.map(isGiven).join(" && ") : "true";
    // A computed amount may have more digits than the parameter's type holds.
    const sent = (p: RouteRead["params"][number], value: string): string => {
      const element = listElement(p.type);
      const t = element ?? (p.type.kind === "optional" ? p.type.inner : p.type);
      if (t.kind !== "primitive" || t.name !== "money") return value;
      const { precision, scale } = sizeOf(t);
      const exact = (one: string): string => `${S.sentDecimal}(${one}, ${precision}, ${scale})`;
      return element ? `${value}?.map((one) => ${exact("one")})` : exact(value);
    };
    const searchOf = (value: (name: string) => string): string =>
      `new URLSearchParams([${queryParams
        .map((p) => `[${JSON.stringify(p.wire)}, ${sent(p, value(p.name))}] as const`)
        .join(", ")}].${queryPairs(queryParams.map((p) => p.type))}).toString()`;
    if (r.everyRow) {
      const own = r.params.filter((p) => !PAGE_WINDOW.includes(p.name));
      const window = (name: string): string =>
        name === "pageSize" ? String(PAGED_MAX_PAGE_SIZE) : name;
      body.push(
        `/** Every row the read finds, for a grid: it sorts and filters in the browser. */`,
        `export function ${routeRowsHookName(r.operationId)}(${signatureOf(own)}) {`,
        `  return ${hook.useQuery}({`,
        `    queryKey: [${["route", r.operationId, "rows"]
          .map((k) => JSON.stringify(k))
          .concat(own.map((p) => p.name))
          .join(", ")}],`,
        `    enabled: ${enabled},`,
        `    queryFn: async () => {`,
        `      const envelope = ${schema};`,
        `      const search = (page: number) => ${searchOf(window)};`,
        ...everyPage(
          `z.infer<typeof envelope>["items"]`,
          "envelope",
          `${template}?\${search(page)}`,
        ),
        `    },`,
        `  });`,
        `}`,
        "",
      );
    }
    if (!r.once) continue;
    body.push(`export function ${routeHookName(r.operationId)}(${signatureOf(r.params)}) {`);
    body.push(`  return ${hook.useQuery}({`);
    body.push(
      `    queryKey: ["route", ${JSON.stringify(r.operationId)}, ${r.params.map((p) => p.name).join(", ")}],`,
    );
    body.push(`    enabled: ${enabled},`);
    body.push(`    queryFn: async () => {`);
    if (queryParams.length > 0) {
      body.push(`      const search = ${searchOf((name) => name)};`);
      body.push(
        `      const response = await ${S.api}.get(\`${template}\${search ? \`?\${search}\` : ""}\`);`,
      );
    } else {
      body.push(`      const response = await ${S.api}.get(\`${template}\`);`);
    }
    body.push(`      return ${schema}.parse(response);`);
    body.push(`    },`);
    body.push(`  });`);
    body.push(`}`, "");
  }
  for (const w of writes) {
    if (w.sent.form) body.push(...requestSchema(w, scope, names), "");
    const lines = emitRouteWrite(w, scope, names);
    body.push(...lines, "");
  }
  const text = [...names.declared, ...body].join("\n");
  const slots = new Map([["../lib/schemas", schemaSlot("moneySchema")]]);
  for (const [from, used] of names.imports) {
    const sorted = [...used].sort();
    slots.set(
      from,
      tsImportSlot(from.replace("./", "~@api/"), {
        order: sorted.map((n) => n.replace("type ", "")),
        inlineType: true,
      }),
    );
  }
  const lines = [
    "// Auto-generated.  Do not edit by hand.",
    ...(/\bz\./.test(text) ? [`import { z } from "zod";`] : []),
    tsImportSlot(queryPackage),
    writeSlot(),
    tsImportSlot("decimal.js"),
    clientSlot(),
    ...[...slots].sort(([a], [b]) => a.localeCompare(b)).map(([, slot]) => slot),
  ];
  if (names.declared.length > 0) lines.push("", ...names.declared);
  lines.push("", ...body);
  return finalizeFrontendModule(lines.join("\n"), "src/api/routes.ts");
}

/** The request a form of `w` validates before sending: every field the route
 *  parses, those of its path and query included. */
function requestSchema(w: RouteWrite, scope: RoutesModuleScope, names: SchemaNames): string[] {
  const { params, context } = w.sent;
  const base = upperFirst(w.operationId);
  const fields = params.map((p) => {
    const schema = names.place(zodForSent(p.type), context, w.operationId, true);
    return `  ${p.name}: ${schema},`;
  });
  return [
    `export const ${base}Request = z.object({`,
    ...fields,
    `});`,
    `export type ${base}Request = z.infer<typeof ${base}Request>;`,
    ...(params.some((p) => scope.formStateDiffers?.(p.type, context)) ? dualTypeAliases(base) : []),
  ];
}

/** `useSend<Id>()`: sends one write and answers what the route answers, an id
 *  as the id itself.  A handler may change any record, so every loaded query is
 *  read again. */
function emitRouteWrite(w: RouteWrite, scope: RoutesModuleScope, names: SchemaNames): string[] {
  const { sent } = w;
  const at = (name: string): string => `input.${name}`;
  const inputs = sent.params.map((p) => {
    const optional = p.type.kind === "optional";
    const type = scope.inputType?.(p.type, sent.context, names) ?? "unknown";
    return `${p.name}${optional ? "?" : ""}: ${type}`;
  });
  const template = w.path
    .slice(API_BASE_PATH.length)
    .replace(/\{([^}]+)\}/g, (_m, wire: string) => {
      const p = sent.params.find((q) => q.location === "path" && q.wire === wire);
      return `\${${S.pathSegment}(${at(p?.name ?? wire)})}`;
    });
  const query = sent.params.filter((p) => p.location === "query");
  const fields = sent.params.filter((p) => p.location === "body");
  const body: string[] = [];
  if (query.length > 0) {
    body.push(
      `const search = new URLSearchParams([${query
        .map((p) => `[${JSON.stringify(p.wire)}, ${at(p.name)}] as const`)
        .join(", ")}].${queryPairs(query.map((p) => p.type))}).toString();`,
    );
  }
  const url = `\`${template}${query.length > 0 ? `\${search ? \`?\${search}\` : ""}` : ""}\``;
  const request =
    fields.length > 0
      ? `{ ${fields.map((p) => `${JSON.stringify(p.wire)}: ${at(p.name)}`).join(", ")} }`
      : "{}";
  const method = w.method.toUpperCase();
  const call =
    method === "POST"
      ? `${S.api}.post(${url}, ${request}, headers)`
      : method === "DELETE" && fields.length === 0
        ? `${S.api}.delete(${url}, headers)`
        : `${S.api}.send(${JSON.stringify(method)}, ${url}, ${request}, headers)`;
  if (sent.answer === undefined) body.push(`await ${call};`);
  else {
    const spelled = sent.idObject
      ? "z.object({ id: z.string() })"
      : sent.answer.kind === "union"
        ? `z.discriminatedUnion("type", [${sent.answer.variants
            .map((v) => unionMemberSchema(v, (n) => scope.errorRecord?.(n, sent.context)))
            .join(", ")}])`
        : answerSchema(sent.answer, scope);
    const schema = names.place(spelled, sent.context, w.operationId);
    body.push(`const response = await ${call};`);
    body.push(`return ${schema}.parse(response)${sent.idObject ? ".id" : ""};`);
  }
  return draftWriteHook(
    routeWriteHookName(w.operationId),
    "_to",
    // A form sends the empty record its schema parses; an action sends nothing.
    inputs.length > 0
      ? `input: { ${inputs.join("; ")} }`
      : `_input: void${sent.form ? " | Record<string, never>" : ""}`,
    body,
    w.guard ? `(_to, input) => [${JSON.stringify(w.guard.tag)}, ${at(w.guard.id)}]` : undefined,
  );
}

/** True when a write goes out by a method the kit client has no call for. */
export function needsSend(w: RouteWrite): boolean {
  const method = w.method.toUpperCase();
  if (method === "POST") return false;
  return method !== "DELETE" || w.sent.params.some((p) => p.location === "body");
}
