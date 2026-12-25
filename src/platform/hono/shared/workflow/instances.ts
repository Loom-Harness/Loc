// Workflow instances on the wire: response schemas, readers and read routes.

import { ref } from "../../../../generator/_imports/symbol.js";
import { tsNamed } from "../../../../generator/_imports/ts.js";
import {
  camelId,
  DOMAIN_NAMES,
  opWorkflowInstanceById,
  opWorkflowInstances,
  SCHEMA_NAMES,
} from "../../../../generator/_symbols/plan.js";
import { authModule, NODE_MODULES } from "../../../../generator/typescript/layout.js";
import { PAGE_PARAMS, pageEnvelope } from "../../../../generator/typescript/list-page.js";
import { recordedAnswer } from "../../../../generator/typescript/read-record.js";
import { renderModuleExpr } from "../../../../generator/typescript/render-module-expr.js";
import { T as TS } from "../../../../generator/typescript/ts-symbols.js";
import { tsNotFoundThrow } from "../../../../generator/typescript/wire-policy-ts.js";
import { instanceLadder, ladderPredicates } from "../../../../ir/plan/gate-ladder.js";
import { workflowInstanceRowScope } from "../../../../ir/plan/route-scope.js";
import { exprUsesCurrentUser, type WorkflowIR } from "../../../../ir/types/loom-ir.js";
import { reasonPhrase } from "../../../../ir/util/wire-policy.js";
import { snake } from "../../../../util/naming.js";
import { answerLines } from "../handler-answer.js";
import { responseKeyZod, zodForResponse } from "../routes-builder.js";
import { openWorkflowInstances, workflowStateType } from "../workflow-store-builder.js";
import { wfDbType } from "./shared.js";
import { tenantOfUser } from "./state.js";

/** The instance-response Zod DTO + its list carrier for an observable
 *  workflow (workflow-instance-visibility.md).  Walks `instanceWireShape` the
 *  same way `routes-builder.emitResponseDtoSchema` walks an aggregate's
 *  `wireShape` — id-source rows are the key, the rest go through the
 *  shared `zodForResponse`.  Exported: the scaffolded instance-read routes name the response schema. */
export function emitInstanceResponseSchemas(wf: WorkflowIR): string[] {
  const out: string[] = [];
  out.push(`export const ${SCHEMA_NAMES.instanceResponse(wf.name)} = z.object({`);
  for (const f of wf.instanceWireShape ?? []) {
    if (f.source === "id") {
      out.push(`  ${f.name}: ${responseKeyZod(f.type)},`);
    } else {
      out.push(`  ${f.name}: ${zodForResponse(f.type, f.optional)},`);
    }
  }
  out.push(`}).openapi("${SCHEMA_NAMES.instanceResponse(wf.name)}");`);
  out.push(
    `export const ${SCHEMA_NAMES.instanceListResponse(wf.name)} = z.array(${SCHEMA_NAMES.instanceResponse(wf.name)}).openapi("${SCHEMA_NAMES.instanceListResponse(wf.name)}");`,
  );
  return out;
}

/** `read<Wf>Instances` / `read<Wf>Instance` — the module-scope readers both
 *  instance routes and a body's instance read call: what the store
 *  (`host/workflows.store.ts`) lets the frame's principal read.  `paged` adds
 *  `read<Wf>InstancePage`, for a handler that answers the list `paged`. */
export function emitInstanceReaders(
  wf: WorkflowIR,
  usingMikro: boolean,
  tenantMember: string | undefined,
  paged: boolean,
): string[] {
  const db = wfDbType(usingMikro);
  const scoped = workflowInstanceRowScope(wf) !== undefined;
  // No principal, no read.
  const user = scoped ? [`  const user = ${TS.requireCurrentUser}();`] : [];
  const store = openWorkflowInstances(
    wf,
    "db",
    scoped ? `${TS.principalScope}(user, ${tenantOfUser(wf, "user", tenantMember)})` : "",
  );
  const type = workflowStateType(wf);
  return [
    `export async function ${instancesReaderName(wf)}(db: ${db}): Promise<${type}[]> {`,
    ...user,
    `  return ${store}.all();`,
    `}`,
    ``,
    ...(paged
      ? [
          `export async function ${instancePageReaderName(wf)}(db: ${db}, ${PAGE_PARAMS}) {`,
          ...user,
          `  const { rows, total } = await ${store}.page(page, pageSize);`,
          `  return ${pageEnvelope("rows")};`,
          `}`,
          ``,
        ]
      : []),
    `export async function ${instanceReaderName(wf)}(db: ${db}, id: string): Promise<${type} | undefined> {`,
    ...user,
    `  return ${store}.get(id);`,
    `}`,
  ];
}

/** `read<Wf>Instances` — the instance list reader. */
export function instancesReaderName(wf: { name: string }): string {
  return `read${DOMAIN_NAMES.ts.type(wf.name)}Instances`;
}

/** `read<Wf>InstancePage` — one page of the instances, by key. */
export function instancePageReaderName(wf: { name: string }): string {
  return `read${DOMAIN_NAMES.ts.type(wf.name)}InstancePage`;
}

/** `read<Wf>Instance` — the by-correlation-id instance reader. */
export function instanceReaderName(wf: { name: string }): string {
  return `read${DOMAIN_NAMES.ts.type(wf.name)}Instance`;
}

/** The two read-only instance routes for an observable workflow:
 *    GET /<snake>/instances        → list every running instance
 *    GET /<snake>/instances/{id}   → one instance by correlation id (404 if absent)
 *  The route paths + operationIds are identical across state-based and
 *  event-sourced workflows (they come from `opWorkflowInstances` /
 *  `opWorkflowInstanceById`, so cross-backend OpenAPI parity holds); the
 *  read itself is the readers' above.  The route prefix nests under the
 *  already-mounted `/workflows` router, so `/<snake>/instances` does not collide
 *  with the bare-path POST command. */
export function emitInstanceRoutes(
  wf: WorkflowIR,
  /** The declared statuses of the two reads (`read-route-status.ts`). */
  statuses: { readonly list: readonly number[]; readonly byId: readonly number[] },
  /** Which of the two reads the deployable serves (`servesDerivedRoute`). */
  routes: { readonly list: boolean; readonly byId: boolean },
  /** The serialized form of an instance the reader answered. */
  wire: (row: string) => string,
): string[] {
  const T = DOMAIN_NAMES.ts.type(wf.name);
  // The instance-READ gate (`workflow X requires <expr>`).  Both routes below
  // evaluate it before touching the store, and the router's existing `onError`
  // already maps `ForbiddenError` to the resolved Forbidden rung — the same arm
  // the COMMAND route's body gate uses.
  const gate = ladderPredicates(instanceLadder(wf))[0];
  const gateLines = (pad: string): string[] => {
    if (!gate) return [];
    const gl: string[] = [];
    if (exprUsesCurrentUser(gate)) {
      gl.push(
        `${pad}const currentUser = (__c as unknown as { get(k: "currentUser"): import("${authModule("user-types")}").User }).get("currentUser");`,
      );
    }
    gl.push(
      `${pad}if (!(${renderModuleExpr(gate)})) throw new ${TS.ForbiddenError}(${JSON.stringify(
        `Forbidden: workflow ${wf.name} instances`,
      )});`,
    );
    return gl;
  };
  const problemLine = (status: number): string =>
    `      ${status}: { description: ${JSON.stringify(reasonPhrase(status))}, content: { "application/problem+json": { schema: ${TS.ProblemDetails} } } },`;
  const slug = snake(wf.name);
  const kit = (name: string): string => ref(tsNamed(NODE_MODULES.wire, name));
  const answers = (value: string): string[] =>
    answerLines(recordedAnswer(value, wf.name, "request"), 200);
  const all: string[] = [];
  let out: string[] = [];
  // List.
  out.push(`${TS.serve}(app,`);
  out.push(`  createRoute({`);
  out.push(`    method: "get",`);
  out.push(`    path: "/${slug}/instances",`);
  out.push(`    tags: ["workflows"],`);
  out.push(`    operationId: "${camelId(opWorkflowInstances(wf.name))}",`);
  out.push(`    responses: {`);
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.instanceListResponse(wf.name)} } } },`,
  );
  out.push(...statuses.list.map(problemLine));
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  out.push(...gateLines("    "));
  out.push(`    const rows = await ${instancesReaderName(wf)}(db);`);
  out.push(...answers(`${kit("wireList")}(rows.map((__e) => ${wire("__e")}))`));
  out.push(`  },`);
  out.push(`);`);
  if (routes.list) all.push(...out);
  out = [];
  // By correlation id.
  out.push(`${TS.serve}(app,`);
  out.push(`  createRoute({`);
  out.push(`    method: "get",`);
  out.push(`    path: "/${slug}/instances/{id}",`);
  out.push(`    tags: ["workflows"],`);
  out.push(`    operationId: "${camelId(opWorkflowInstanceById(wf.name))}",`);
  // The correlation id is a guid — a uuid-format string — so the parity
  // gate's path-param dimension agrees with .NET / Java / Python / Phoenix.
  out.push(`    request: { params: z.object({ id: ${TS.UuidString} }) },`);
  out.push(`    responses: {`);
  out.push(
    `      200: { description: "OK", content: { "application/json": { schema: ${SCHEMA_NAMES.instanceResponse(wf.name)} } } },`,
  );
  out.push(...statuses.byId.map(problemLine));
  out.push(`    },`);
  out.push(`  }),`);
  out.push(`  async (__c) => {`);
  out.push(`    const { id } = __c.req.valid("param");`);
  // Gate BEFORE the lookup: a denied caller must not be able to tell an
  // existing correlation id from an absent one.
  out.push(...gateLines("    "));
  out.push(`    const row = await ${instanceReaderName(wf)}(db, id);`);
  // RS-27: an instance read is addressed by id, so its 404 carries the same
  // sentence the aggregate getById route does.
  out.push(`    if (!row) ${tsNotFoundThrow(T, "id")}`);
  out.push(...answers(wire("row")));
  out.push(`  },`);
  out.push(`);`);
  if (routes.byId) all.push(...out);
  return all;
}
