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

import type { TypeIR } from "../../ir/types/loom-ir.js";
import { API_BASE_PATH } from "../../util/api-base.js";
import { AUDIT_ENTRY_TYPE } from "../../util/audit-names.js";
import { upperFirst } from "../../util/naming.js";
import { declareLocals } from "../_imports/ts.js";
import { zodForResponse } from "./api-module.js";

/** One route a page reads. */
export interface RouteRead {
  operationId: string;
  /** Absolute wire path, `API_BASE_PATH` included (`/api/orders/{id}/history`). */
  path: string;
  params: readonly { name: string; location: "path" | "query"; wire: string; type: TypeIR }[];
  returnType: TypeIR;
}

/** What a page holds for a slot of the URL that is no text: a `0` and a `false` are given as
 *  any other value.  A page's own parameter arrives as text, whatever its type. */
function heldAs(type: TypeIR): "number" | "boolean" | "Decimal" | undefined {
  const t = type.kind === "optional" ? type.inner : type;
  if (t.kind !== "primitive") return undefined;
  if (t.name === "money") return "Decimal";
  if (t.name === "bool") return "boolean";
  return ["int", "long", "decimal"].includes(t.name) ? "number" : undefined;
}

const isGiven = (p: { name: string; type: TypeIR }): string =>
  heldAs(p.type) ? `${p.name} != null && ${p.name} !== ""` : `!!${p.name}`;

/** The hook a route read binds: `use<OperationId>`. */
export function routeHookName(operationId: string): string {
  return `use${upperFirst(operationId)}`;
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
  let usesDecimal = false;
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
    const signature = r.params
      .map((p) => {
        const money = heldAs(p.type) === "Decimal";
        usesDecimal ||= money;
        if (p.location === "query")
          return `${p.name}?: string | number | boolean${money ? " | Decimal" : ""} | null`;
        return `${p.name}: string${heldAs(p.type) ? ` | ${heldAs(p.type)}` : ""} | undefined`;
      })
      .join(", ");
    const pathParams = r.params.filter((p) => p.location === "path");
    const queryParams = r.params.filter((p) => p.location === "query");
    const template = r.path.slice(API_BASE_PATH.length).replace(/\{([^}]+)\}/g, (_m, w: string) => {
      const p = pathParams.find((q) => q.wire === w);
      usesSeg = true;
      const value = p ? p.name : w;
      const held = p && heldAs(p.type);
      return `\${pathSegment(${held && held !== "number" ? `String(${value})` : value})}`;
    });
    const enabled = pathParams.length > 0 ? pathParams.map(isGiven).join(" && ") : "true";
    body.push(`export function ${routeHookName(r.operationId)}(${signature}) {`);
    body.push(`  return useQuery({`);
    body.push(
      `    queryKey: ["route", ${JSON.stringify(r.operationId)}, ${r.params.map((p) => p.name).join(", ")}],`,
    );
    body.push(`    enabled: ${enabled},`);
    body.push(`    queryFn: async () => {`);
    if (queryParams.length > 0) {
      body.push(
        `      const search = new URLSearchParams([${queryParams
          .map((p) => `[${JSON.stringify(p.wire)}, ${p.name}] as const`)
          .join(
            ", ",
          )}].flatMap(([k, v]) => (v == null ? [] : [[k, String(v)] as [string, string]]))).toString();`,
      );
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
  if (usesDecimal) lines.push(`import type Decimal from "decimal.js";`);
  for (const [from, names] of [...needed].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`import { ${[...names].sort().join(", ")} } from "${from}";`);
  }
  lines.push("", ...body);
  return declareLocals(lines.join("\n"), "src/api/routes.ts");
}
