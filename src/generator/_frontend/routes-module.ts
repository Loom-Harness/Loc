// ---------------------------------------------------------------------------
// Frontend API module for the EXPLICIT ROUTES a page reads — one file at
// `src/api/routes.ts`, one `use<OperationId>` hook per GET route a page calls
// by its handler name (`SalesApi.getOrderHistory(id: id)`).
//
// The response schema is the one the aggregate modules already export: a hook
// parses with `zodForResponse(returnType)`, and every schema name it spells is
// imported from the module that defines it, never re-emitted, so a route's
// body and the aggregate hook's body cannot drift.
// ---------------------------------------------------------------------------

import { PAGE_WINDOW } from "../../ir/plan/grid-read.js";
import { PAGED_MAX_PAGE_SIZE } from "../../ir/stdlib/generics.js";
import type { TypeIR } from "../../ir/types/loom-ir.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { AUDIT_ENTRY_TYPE } from "../../util/audit-names.js";
import { upperFirst } from "../../util/naming.js";
import { declareLocals } from "../_imports/ts.js";
import { everyPage, zodForResponse } from "./api-module.js";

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

/** The hook a route read binds: `use<OperationId>`. */
export function routeHookName(operationId: string): string {
  return `use${upperFirst(operationId)}`;
}

/** The hook that walks the pages of a paged route and holds every row. */
export function routeRowsHookName(operationId: string): string {
  return `${routeHookName(operationId)}Rows`;
}

/** A parameter a page holds as something other than text: a number, a yes/no, or
 *  a `money` amount, which it holds as a `Decimal`. */
function holdsNoText(type: TypeIR): boolean {
  const inner = type.kind === "optional" ? type.inner : type;
  return (
    inner.kind === "primitive" && ["int", "long", "decimal", "money", "bool"].includes(inner.name)
  );
}

/** A `money` parameter, optional or not. */
function isMoney(type: TypeIR): boolean {
  const inner = type.kind === "optional" ? type.inner : type;
  return inner.kind === "primitive" && inner.name === "money";
}

/** `exports` maps each schema name to the module (`./order`) that exports it;
 *  `listSchemas` names the ones that are themselves arrays. */
export function buildRoutesApiModule(
  reads: readonly RouteRead[],
  exports: ReadonlyMap<string, string>,
  options: { queryPackage?: string; listSchemas?: ReadonlySet<string> } = {},
): string {
  const queryPackage = options.queryPackage ?? "@tanstack/react-query";
  const body: string[] = [];
  const needed = new Map<string, Set<string>>();
  let usesSeg = false;
  for (const r of reads) {
    const paged =
      r.returnType.kind === "genericInstance" && r.returnType.ctor === "paged"
        ? r.returnType.arg
        : undefined;
    const answered = zodForResponse(paged ?? r.returnType, false);
    // A list-shaped projection's `<P>Response` is already the array, where
    // every other `<X>Response` names one row.
    let answeredSchema = paged ? `z.array(${answered})` : answered;
    for (const name of options.listSchemas ?? []) {
      answeredSchema = answeredSchema.replaceAll(`z.array(${name})`, name);
    }
    // A paged read answers the page envelope the aggregate modules' paged finds do.
    const schema = paged
      ? `z.object({ items: ${answeredSchema}, page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), totalPages: z.number().int() })`
      : answeredSchema;
    for (const name of schema.match(
      new RegExp(`\\b(?:[A-Z]\\w*(?:Schema|Response)|${AUDIT_ENTRY_TYPE})\\b`, "g"),
    ) ?? []) {
      const from = exports.get(name);
      if (!from)
        throw new Error(`internal: no api module exports '${name}' for route '${r.operationId}'`);
      needed.set(from, (needed.get(from) ?? new Set()).add(name));
    }
    const signatureOf = (params: RouteRead["params"]): string =>
      params
        .map((p) =>
          p.location === "path"
            ? `${p.name}: ${holdsNoText(p.type) ? "{ toString(): string } | null" : "string"} | undefined`
            : `${p.name}?: string | number | boolean${isMoney(p.type) ? " | { toString(): string }" : ""} | null`,
        )
        .join(", ");
    const pathParams = r.params.filter((p) => p.location === "path");
    const queryParams = r.params.filter((p) => p.location === "query");
    const template = r.path.slice(API_BASE_PATH.length).replace(/\{([^}]+)\}/g, (_m, w: string) => {
      const p = pathParams.find((q) => q.wire === w);
      usesSeg = true;
      const value = p ? p.name : w;
      return `\${pathSegment(${p && holdsNoText(p.type) ? `String(${value})` : value})}`;
    });
    const enabled =
      pathParams.length > 0
        ? // `0` and `false` are values to ask for.
          pathParams
            .map((p) => (holdsNoText(p.type) ? `${p.name} != null` : `!!${p.name}`))
            .join(" && ")
        : "true";
    const searchOf = (value: (name: string) => string): string =>
      `new URLSearchParams([${queryParams
        .map((p) => `[${JSON.stringify(p.wire)}, ${value(p.name)}] as const`)
        .join(
          ", ",
        )}].flatMap(([k, v]) => (v == null ? [] : [[k, String(v)] as [string, string]]))).toString()`;
    if (r.everyRow) {
      const own = r.params.filter((p) => !PAGE_WINDOW.includes(p.name));
      const window = (name: string): string =>
        name === "pageSize" ? String(PAGED_MAX_PAGE_SIZE) : name;
      body.push(
        `/** Every row the read finds, for a grid: it sorts and filters in the browser. */`,
        `export function ${routeRowsHookName(r.operationId)}(${signatureOf(own)}) {`,
        `  return useQuery({`,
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
    body.push(`  return useQuery({`);
    body.push(
      `    queryKey: ["route", ${JSON.stringify(r.operationId)}, ${r.params.map((p) => p.name).join(", ")}],`,
    );
    body.push(`    enabled: ${enabled},`);
    body.push(`    queryFn: async () => {`);
    if (queryParams.length > 0) {
      body.push(`      const search = ${searchOf((name) => name)};`);
      body.push(
        `      const response = await api.get(\`${template}\${search ? \`?\${search}\` : ""}\`);`,
      );
    } else {
      body.push(`      const response = await api.get(\`${template}\`);`);
    }
    body.push(`      return ${schema}.parse(response);`);
    body.push(`    },`);
    body.push(`  });`);
    body.push(`}`, "");
  }
  const lines = [
    "// Auto-generated.  Do not edit by hand.",
    `import { z } from "zod";`,
    `import { useQuery } from "${queryPackage}";`,
  ];
  lines.push(
    usesSeg ? `import { api, pathSegment } from "./client";` : `import { api } from "./client";`,
  );
  if (body.some((line) => /\bmoneySchema\b/.test(line))) {
    lines.push(`import { moneySchema } from "../lib/schemas";`);
  }
  for (const [from, names] of [...needed].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`import { ${[...names].sort().join(", ")} } from "${from}";`);
  }
  lines.push("", ...body);
  return declareLocals(lines.join("\n"), "src/api/routes.ts");
}
